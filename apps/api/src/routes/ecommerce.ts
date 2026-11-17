import { Hono } from "hono";
import { type Bindings, storeFor } from "../db";
import { isDemoSite } from "../demo";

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

const ecommerce = new Hono<{ Bindings: Bindings }>();

// Track e-commerce event
ecommerce.post("/track", async (c) => {
  try {
    const store = storeFor(c.env);
    const { siteId, ...eventData } = await c.req.json<EcommerceEvent>();

    if (!siteId) {
      return c.json({ error: "Missing siteId" }, 400);
    }

    if (!isDemoSite(c.env, siteId)) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    const site = await store.getSite(siteId);
    if (!site) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    await store.insertEcommerceEvent({ site_id: siteId, ...eventData });

    return c.json({ ok: true });
  } catch (error) {
    console.error("E-commerce track error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// Get e-commerce analytics
ecommerce.get("/:siteId", async (c) => {
  try {
    const store = storeFor(c.env);
    const siteId = c.req.param("siteId");
    if (!isDemoSite(c.env, siteId)) {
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
        "Cache-Control": "public, max-age=300", // 5 min cache
      },
    });
  } catch (error) {
    console.error("E-commerce analytics error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default ecommerce;
