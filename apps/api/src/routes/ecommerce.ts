import {
  createSessionId,
  getClientIp,
  hostAllowed,
  requestHost,
  sanitizeProps,
  secretMatches,
  type ValidationError,
  validateEvent,
} from "@casoon/trackr/server";
import type { Site } from "@casoon/trackr-store";
import { type Context, Hono } from "hono";
import { mayRead } from "../auth";
import { type AppEnv, gpcMode } from "../db";
import { comparisonRange } from "./comparison";

interface EcommerceEvent {
  siteId: string;
  event_type: "product_view" | "add_to_cart" | "checkout" | "purchase";
  product_id?: string;
  product_name?: string;
  product_category?: string;
  product_price?: number;
  quantity?: number;
  currency?: string;
  cart_value?: number;
  order_id?: string;
  revenue?: number;
  /** Campaign or promotion code; not a personal one-time code */
  coupon?: string;
  discount?: number;
  /** UTM parameters the shop kept itself; take precedence over the visit's source */
  utm?: { source?: string; medium?: string; campaign?: string };
  /** The visitor, from a server with the secret (as in forwarding mode) */
  client?: { ip?: string; ua?: string; gpc?: string };
  props?: Record<string, string | number | boolean>;
  ts: number;
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, max)
    : undefined;
}

const MAX_AMOUNT = 1_000_000_000;
const MAX_QUANTITY = 1_000_000;

/**
 * The values the totals are built from. Shops often send amounts as strings ("59.90")
 * and IDs as numbers, so both are taken; anything else wrong is an error, not a guess.
 */
function shopFields(event: EcommerceEvent) {
  const errors: ValidationError[] = validateEvent({
    type: "event",
    url: "/",
    ts: event.ts,
    props: event.props ?? undefined,
  });
  const missing = (value: unknown) =>
    value === undefined || value === null || value === "";
  const number = (
    field: "product_price" | "cart_value" | "revenue" | "discount" | "quantity",
    max = MAX_AMOUNT,
  ) => {
    const value: unknown = event[field];
    if (missing(value)) return undefined;
    const n =
      typeof value === "number" || (typeof value === "string" && value.trim())
        ? Number(value)
        : Number.NaN;
    if (n >= 0 && n <= max) return n;
    errors.push({ field, message: `Number from 0 to ${max}` });
  };
  const id = (field: "product_id" | "order_id") => {
    const value: unknown = event[field];
    if (missing(value)) return undefined;
    const s = typeof value === "number" ? String(value) : value;
    if (typeof s === "string" && s.length <= 255) return s;
    errors.push({ field, message: "String, max 255 characters" });
  };
  const quantity = number("quantity", MAX_QUANTITY);
  if (quantity !== undefined && !Number.isInteger(quantity)) {
    errors.push({ field: "quantity", message: "Whole number" });
  }
  const currency = missing(event.currency)
    ? undefined
    : String(event.currency).trim().toUpperCase();
  if (currency !== undefined && !/^[A-Z]{3}$/.test(currency)) {
    errors.push({ field: "currency", message: "ISO 4217 code like EUR" });
  }
  const fields = {
    product_id: id("product_id"),
    product_name: text(event.product_name, 255),
    product_category: text(event.product_category, 255),
    product_price: number("product_price"),
    quantity,
    currency,
    cart_value: number("cart_value"),
    order_id: id("order_id"),
    revenue: number("revenue"),
    coupon: text(event.coupon, 64),
    // Zero and negative discounts are ignored
    discount: Number(event.discount) > 0 ? number("discount") : undefined,
    props: event.props ? sanitizeProps(event.props) : undefined,
  };
  return { errors, fields };
}

const EVENT_TYPES = new Set([
  "product_view",
  "add_to_cart",
  "checkout",
  "purchase",
]);

const ecommerce = new Hono<AppEnv>();

/**
 * The site an e-commerce event may be stored for, as in `/collect`: sent from one of the
 * site's domains, or by a server with `Authorization: Bearer <secret>`.
 */
async function ingestSite(
  c: Context<AppEnv>,
  siteId: string,
): Promise<Site | null> {
  const site = await c.var.store.getSite(siteId);
  if (!site) return null;
  const authorization = c.req.header("Authorization");
  if (authorization !== undefined) {
    const secret = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
    return secret && (await secretMatches(secret, site.secret_hashes))
      ? site
      : null;
  }
  const host = requestHost(c.req.raw);
  return host && hostAllowed(host, site.domains) ? site : null;
}

/**
 * Source of the order (referrer and UTM, tab-separated as daily_stats 'source'): the
 * shop's own UTM parameters, otherwise the visit with the same daily session hash as
 * the pageviews.
 */
async function visitSource(
  c: Context<AppEnv>,
  siteId: string,
  ts: number,
  utm: EcommerceEvent["utm"],
  sessionId: string | null,
): Promise<string | null> {
  const source = text(utm?.source, 200);
  if (source) {
    const shop = sanitizeProps({
      source,
      medium: text(utm?.medium, 200) ?? "",
      campaign: text(utm?.campaign, 200) ?? "",
    });
    return ["", shop.source, shop.medium, shop.campaign].join("\t");
  }
  return sessionId ? c.var.store.sessionSource(siteId, sessionId, ts) : null;
}

// Track e-commerce event
ecommerce.post("/track", async (c) => {
  try {
    const body = await c.req.json<EcommerceEvent>().catch(() => null);
    const eventData = body ?? ({} as EcommerceEvent);
    const { siteId, utm, client } = eventData;
    if (
      typeof siteId !== "string" ||
      !EVENT_TYPES.has(eventData.event_type) ||
      !Number.isFinite(eventData.ts)
    ) {
      return c.json({ error: "siteId, event_type and ts required" }, 400);
    }
    const { errors, fields } = shopFields(eventData);
    if (errors.length > 0) {
      return c.json({ error: "Invalid event", details: errors }, 400);
    }

    const site = await ingestSite(c, siteId);
    if (!site) {
      return c.json({ error: "Unknown site or origin not allowed" }, 403);
    }

    const forwarded = c.req.header("Authorization") !== undefined;
    const gpc = forwarded
      ? client?.gpc === "1"
      : c.req.header("Sec-GPC")?.trim() === "1";
    const mode = gpcMode(c.env);
    if (gpc && mode === "drop") return c.json({ ok: true });
    // With Global Privacy Control only the sums are kept: no order ID and no source
    const counted = gpc && mode === "count";
    const ua = forwarded ? text(client?.ua, 1024) : c.req.header("User-Agent");
    const day = new Date().toISOString().slice(0, 10);
    const sessionId =
      !counted && ua
        ? await createSessionId({
            ip:
              (forwarded ? text(client?.ip, 64) : getClientIp(c.req.raw)) ?? "",
            ua,
            salt: await c.var.store.salt(site.id, day),
            siteId: site.id,
            anonymizeIp: true,
          })
        : null;
    await c.var.store.insertEcommerceEvent({
      ...fields,
      event_type: eventData.event_type,
      ts: eventData.ts,
      site_id: site.id,
      ...(counted && { order_id: undefined }),
      session_id: sessionId,
      count_only: counted,
      source: counted
        ? null
        : await visitSource(c, site.id, eventData.ts, utm, sessionId),
    });

    return c.json({ ok: true });
  } catch (error) {
    console.error("E-commerce track error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// Get e-commerce analytics
ecommerce.get("/:siteId", async (c) => {
  try {
    const store = c.var.store;
    const siteId = c.req.param("siteId");
    if (!mayRead(c, siteId)) {
      return c.json({ error: "Not found" }, 404);
    }
    const from = Number.parseInt(c.req.query("from") || "0", 10);
    const to = Number.parseInt(c.req.query("to") || String(Date.now()), 10);

    const site = await store.getSite(siteId);
    if (!site) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    const range = { from, to };
    const previous = comparisonRange(range, c.req.query("compare"));
    const result = await store.ecommerce(siteId, range);
    const comparison = previous && {
      ...previous,
      ...(await store.ecommerce(siteId, previous)),
    };
    return c.json(comparison ? { ...result, comparison } : result, {
      headers: {
        "Cache-Control": "private, max-age=300", // 5 min cache
      },
    });
  } catch (error) {
    console.error("E-commerce analytics error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default ecommerce;
