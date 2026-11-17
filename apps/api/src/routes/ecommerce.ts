import { Hono } from "hono";
import { type Bindings, getSiteById } from "../db";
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

// biome-ignore lint/suspicious/noExplicitAny: aggregate rows, converted with Number() below
type Row = Record<string, any>;

const ecommerce = new Hono<{ Bindings: Bindings }>();

// Track e-commerce event
ecommerce.post("/track", async (c) => {
  try {
    const db = c.env.DB;
    const event = await c.req.json<EcommerceEvent>();
    const { siteId, ...eventData } = event;

    if (!siteId) {
      return c.json({ error: "Missing siteId" }, 400);
    }

    if (!isDemoSite(c.env, siteId)) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    const site = await getSiteById(db, siteId);
    if (!site) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    await db
      .prepare(
        `INSERT INTO ecommerce_events (
          site_id, event_type, product_id, product_name, product_category,
          product_price, quantity, currency, cart_value, order_id, revenue, props, ts
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        siteId,
        eventData.event_type,
        eventData.product_id || null,
        eventData.product_name || null,
        eventData.product_category || null,
        eventData.product_price || null,
        eventData.quantity || 1,
        eventData.currency || "EUR",
        eventData.cart_value || null,
        eventData.order_id || null,
        eventData.revenue || null,
        JSON.stringify(eventData.props || {}),
        eventData.ts,
      )
      .run();

    return c.json({ ok: true });
  } catch (error) {
    console.error("E-commerce track error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// Get e-commerce analytics
ecommerce.get("/:siteId", async (c) => {
  try {
    const db = c.env.DB;
    const siteId = c.req.param("siteId");
    if (!isDemoSite(c.env, siteId)) {
      return c.json({ error: "Not found" }, 404);
    }
    const from = Number.parseInt(c.req.query("from") || "0", 10);
    const to = Number.parseInt(c.req.query("to") || String(Date.now()), 10);

    const site = await getSiteById(db, siteId);
    if (!site) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    // All read queries in one round trip
    const range = "site_id = ?1 AND ts >= ?2 AND ts <= ?3";
    const [
      overviewRes,
      topProductsRes,
      revenueRes,
      categoriesRes,
      abandonedRes,
    ] = await db.batch<Row>([
      // Overview metrics
      db
        .prepare(`
        SELECT
          COUNT(DISTINCT CASE WHEN event_type = 'product_view' THEN product_id END) as products_viewed,
          COUNT(CASE WHEN event_type = 'product_view' THEN 1 END) as total_views,
          COUNT(CASE WHEN event_type = 'add_to_cart' THEN 1 END) as add_to_carts,
          COUNT(CASE WHEN event_type = 'checkout' THEN 1 END) as checkouts,
          COUNT(DISTINCT CASE WHEN event_type = 'purchase' THEN order_id END) as orders,
          SUM(CASE WHEN event_type = 'purchase' THEN revenue ELSE 0 END) as total_revenue,
          AVG(CASE WHEN event_type = 'purchase' THEN revenue END) as avg_order_value
        FROM ecommerce_events
        WHERE ${range}
      `)
        .bind(siteId, from, to),
      // Top products by revenue
      db
        .prepare(`
        SELECT
          product_id,
          product_name,
          product_category,
          COUNT(CASE WHEN event_type = 'product_view' THEN 1 END) as views,
          COUNT(CASE WHEN event_type = 'add_to_cart' THEN 1 END) as add_to_carts,
          COUNT(CASE WHEN event_type = 'purchase' THEN 1 END) as purchases,
          SUM(CASE WHEN event_type = 'purchase' THEN revenue ELSE 0 END) as revenue,
          AVG(product_price) as avg_price
        FROM ecommerce_events
        WHERE ${range}
          AND product_id IS NOT NULL
        GROUP BY product_id, product_name, product_category
        ORDER BY revenue DESC
        LIMIT 20
      `)
        .bind(siteId, from, to),
      // Revenue over time
      db
        .prepare(`
        SELECT
          strftime('%Y-%m-%d', ts / 1000, 'unixepoch') as date,
          COUNT(DISTINCT order_id) as orders,
          SUM(revenue) as revenue
        FROM ecommerce_events
        WHERE ${range}
          AND event_type = 'purchase'
        GROUP BY date
        ORDER BY date ASC
      `)
        .bind(siteId, from, to),
      // Category performance
      db
        .prepare(`
        SELECT
          product_category,
          COUNT(CASE WHEN event_type = 'product_view' THEN 1 END) as views,
          COUNT(CASE WHEN event_type = 'purchase' THEN 1 END) as purchases,
          SUM(CASE WHEN event_type = 'purchase' THEN revenue ELSE 0 END) as revenue
        FROM ecommerce_events
        WHERE ${range}
          AND product_category IS NOT NULL
        GROUP BY product_category
        ORDER BY revenue DESC
        LIMIT 10
      `)
        .bind(siteId, from, to),
      // Abandoned carts
      db
        .prepare(`
        SELECT COUNT(*) as abandoned_count
        FROM (
          SELECT order_id
          FROM ecommerce_events
          WHERE ${range}
            AND event_type = 'add_to_cart'
          EXCEPT
          SELECT order_id
          FROM ecommerce_events
          WHERE ${range}
            AND event_type = 'purchase'
        ) as abandoned
      `)
        .bind(siteId, from, to),
    ]);
    const overview = overviewRes.results[0];
    const topProducts = topProductsRes.results;
    const revenueTimeseries = revenueRes.results;
    const categories = categoriesRes.results;
    const abandonedCarts = abandonedRes.results[0];

    // Funnel conversion rates
    const funnelData = {
      product_views: Number(overview.total_views) || 0,
      add_to_carts: Number(overview.add_to_carts) || 0,
      checkouts: Number(overview.checkouts) || 0,
      purchases: Number(overview.orders) || 0,
      view_to_cart:
        overview.total_views > 0
          ? (
              (Number(overview.add_to_carts) / Number(overview.total_views)) *
              100
            ).toFixed(1)
          : 0,
      cart_to_checkout:
        overview.add_to_carts > 0
          ? (
              (Number(overview.checkouts) / Number(overview.add_to_carts)) *
              100
            ).toFixed(1)
          : 0,
      checkout_to_purchase:
        overview.checkouts > 0
          ? (
              (Number(overview.orders) / Number(overview.checkouts)) *
              100
            ).toFixed(1)
          : 0,
    };

    return c.json(
      {
        overview: {
          products_viewed: Number(overview.products_viewed) || 0,
          total_views: Number(overview.total_views) || 0,
          add_to_carts: Number(overview.add_to_carts) || 0,
          checkouts: Number(overview.checkouts) || 0,
          orders: Number(overview.orders) || 0,
          total_revenue: Number(overview.total_revenue) || 0,
          avg_order_value:
            Number(Number(overview.avg_order_value).toFixed(2)) || 0,
          abandoned_carts: Number(abandonedCarts.abandoned_count) || 0,
        },
        funnel: funnelData,
        top_products: topProducts.map((p) => ({
          product_id: p.product_id,
          product_name: p.product_name,
          category: p.product_category,
          views: Number(p.views),
          add_to_carts: Number(p.add_to_carts),
          purchases: Number(p.purchases),
          revenue: Number(p.revenue) || 0,
          avg_price: Number(p.avg_price) || 0,
          conversion_rate:
            p.views > 0
              ? ((Number(p.purchases) / Number(p.views)) * 100).toFixed(1)
              : 0,
        })),
        revenue_timeseries: revenueTimeseries.map((r) => ({
          date: r.date,
          orders: Number(r.orders),
          revenue: Number(r.revenue) || 0,
        })),
        categories: categories.map((c) => ({
          category: c.product_category,
          views: Number(c.views),
          purchases: Number(c.purchases),
          revenue: Number(c.revenue) || 0,
        })),
      },
      {
        headers: {
          "Cache-Control": "public, max-age=300", // 5 min cache
        },
      },
    );
  } catch (error) {
    console.error("E-commerce analytics error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default ecommerce;
