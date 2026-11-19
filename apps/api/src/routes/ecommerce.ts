import { hostAllowed, requestHost, secretMatches } from "@casoon/trackr/server";
import type { Site } from "@casoon/trackr-store";
import { type Context, Hono } from "hono";
import { mayRead } from "../auth";
import type { AppEnv } from "../db";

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
  props?: Record<string, unknown>;
  ts: number;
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

// Track e-commerce event
ecommerce.post("/track", async (c) => {
  try {
    const body = await c.req.json<EcommerceEvent>().catch(() => null);
    const { siteId, ...eventData } = body ?? ({} as EcommerceEvent);
    if (
      typeof siteId !== "string" ||
      !EVENT_TYPES.has(eventData.event_type) ||
      !Number.isFinite(eventData.ts)
    ) {
      return c.json({ error: "siteId, event_type and ts required" }, 400);
    }

    const site = await ingestSite(c, siteId);
    if (!site) {
      return c.json({ error: "Unknown site or origin not allowed" }, 403);
    }

    await c.var.store.insertEcommerceEvent({ site_id: site.id, ...eventData });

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

    return c.json(await store.ecommerce(siteId, { from, to }), {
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
