import { Hono } from "hono";
import { type Bindings, getSiteById, insertEvent } from "../db";
import { validateDomain } from "@trackr/shared";
import type { EventWithSite } from "@trackr/shared";
import { validateIngestBody } from "../validation";
import { isDemoSite } from "../demo";

const collect = new Hono<{ Bindings: Bindings }>();

function detectDevice(ua: string): string {
  if (/tablet|ipad/i.test(ua)) return "tablet";
  if (/mobile|android|iphone/i.test(ua)) return "mobile";
  return "desktop";
}

function detectBrowser(ua: string): string {
  if (/firefox/i.test(ua)) return "Firefox";
  if (/edg/i.test(ua)) return "Edge";
  if (/chrome/i.test(ua)) return "Chrome";
  if (/safari/i.test(ua)) return "Safari";
  return "Other";
}

function detectOs(ua: string): string {
  if (/android/i.test(ua)) return "Android";
  if (/iphone|ipad|ipod/i.test(ua)) return "iOS";
  if (/windows/i.test(ua)) return "Windows";
  if (/cros/i.test(ua)) return "ChromeOS";
  if (/mac os x/i.test(ua)) return "macOS";
  if (/linux/i.test(ua)) return "Linux";
  return "Other";
}

collect.post("/", async (c) => {
  try {
    const db = c.env.DB;
    const body = await c.req.json<unknown>();

    const errors = validateIngestBody(body);
    if (errors.length > 0) {
      return c.json({ error: "Validation failed", details: errors }, 400);
    }

    const event = body as {
      siteId: string;
      type: "pageview" | "event";
      name?: string;
      url: string;
      referrer?: string;
      utm?: Record<string, string>;
      props?: Record<string, string | number | boolean>;
      ts: number;
    };

    const { siteId, ...eventData } = event;

    if (!isDemoSite(c.env, siteId)) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    const site = await getSiteById(db, siteId);
    if (!site) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    if (!validateDomain(event.url, site.domain)) {
      return c.json({ error: "Domain not allowed for this site" }, 403);
    }

    const ua = c.req.header("user-agent") || "";
    const country = c.req.header("CF-IPCountry") || null;

    const props = {
      ...eventData.props,
      ...(eventData.utm && { utm: eventData.utm }),
      device: {
        type: detectDevice(ua),
        browser: detectBrowser(ua),
        os: detectOs(ua),
      },
      ...(country && { country }),
    };

    const eventWithSite: EventWithSite = {
      site_id: siteId,
      type: eventData.type,
      name: eventData.name,
      url: eventData.url,
      referrer: eventData.referrer,
      props,
      ts: eventData.ts,
    };

    await insertEvent(db, eventWithSite);

    return c.json({ ok: true });
  } catch (error) {
    console.error("Collect error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default collect;
