import { type Kysely, type RawBuilder, sql } from "kysely";
import { type Flavor, helpers } from "./dialect.js";
import type { Database, EcommerceEventsTable } from "./schema.js";

// Aggregate rows: drivers return counts as number (SQLite) or string (Postgres bigint),
// so every value goes through Number() before it leaves the store.
// biome-ignore lint/suspicious/noExplicitAny: aggregate rows, converted with Number() below
type Row = Record<string, any>;

export interface Site {
  id: string;
  name: string;
  /** Primary domain */
  domain: string;
  /** `domain` followed by the further domains in `site_domains` */
  domains: string[];
  retention_days: number;
  created_at: string;
}

export interface NewEvent {
  site_id: string;
  type: "pageview" | "event";
  name?: string | null;
  url: string;
  referrer?: string | null;
  props?: Record<string, unknown>;
  /** Unix milliseconds */
  ts: number;
  session_id?: string | null;
}

export type NewEcommerceEvent = {
  site_id: string;
  event_type: EcommerceEventsTable["event_type"];
  ts: number;
  props?: Record<string, unknown>;
} & Partial<
  Pick<
    EcommerceEventsTable,
    | "product_id"
    | "product_name"
    | "product_category"
    | "product_price"
    | "quantity"
    | "currency"
    | "cart_value"
    | "order_id"
    | "revenue"
  >
>;

export interface Range {
  from: number;
  to: number;
}

/** Everything the API reads from and writes to the database. */
export interface TrackrStore {
  getSite(siteId: string): Promise<Site | null>;
  insertEvent(event: NewEvent): Promise<void>;
  insertEcommerceEvent(event: NewEcommerceEvent): Promise<void>;
  /**
   * The secret salt of a site for a UTC day (`YYYY-MM-DD`), created on first use.
   * Creating one deletes the salts of all days before it. Fits `HandlerConfig.salt`.
   */
  salt(siteId: string, day: string): Promise<string>;
  getLink(
    code: string,
    siteId: string,
  ): Promise<{ site_id: string; url: string } | null>;
  listLinks(
    siteId: string,
  ): Promise<
    { code: string; url: string; created_at: string; clicks: number }[]
  >;
  stats(siteId: string, range: Range, now?: number): Promise<Stats>;
  behavior(siteId: string, range: Range): Promise<Behavior>;
  ecommerce(siteId: string, range: Range): Promise<Ecommerce>;
  /** Releases the connection; call once the request is done. */
  close(): Promise<void>;
}

export type Stats = Awaited<ReturnType<typeof readStats>>;
export type Behavior = Awaited<ReturnType<typeof readBehavior>>;
export type Ecommerce = Awaited<ReturnType<typeof readEcommerce>>;

export function createStore(db: Kysely<Database>, flavor: Flavor): TrackrStore {
  return {
    async close() {
      await db.destroy();
    },

    async getSite(siteId) {
      const site = await db
        .selectFrom("sites")
        .select(["id", "name", "domain", "retention_days", "created_at"])
        .where("id", "=", siteId)
        .executeTakeFirst();
      if (!site) return null;
      const more = await db
        .selectFrom("site_domains")
        .select("domain")
        .where("site_id", "=", siteId)
        .orderBy("domain")
        .execute();
      return {
        ...site,
        retention_days: Number(site.retention_days),
        domains: [site.domain, ...more.map((r) => r.domain)],
      };
    },

    async insertEvent(event) {
      await db
        .insertInto("events")
        .values({
          site_id: event.site_id,
          type: event.type,
          name: event.name || null,
          url: event.url,
          referrer: event.referrer || null,
          props: JSON.stringify(event.props || {}),
          ts: event.ts,
          session_id: event.session_id || null,
        })
        .execute();
    },

    async insertEcommerceEvent(e) {
      await db
        .insertInto("ecommerce_events")
        .values({
          site_id: e.site_id,
          event_type: e.event_type,
          product_id: e.product_id || null,
          product_name: e.product_name || null,
          product_category: e.product_category || null,
          product_price: e.product_price || null,
          quantity: e.quantity || 1,
          currency: e.currency || "EUR",
          cart_value: e.cart_value || null,
          order_id: e.order_id || null,
          revenue: e.revenue || null,
          props: JSON.stringify(e.props || {}),
          ts: e.ts,
        })
        .execute();
    },

    async salt(siteId, day) {
      const created = await db
        .insertInto("salts")
        .values({ site_id: siteId, day, salt: randomHex(32) })
        .onConflict((oc) => oc.columns(["site_id", "day"]).doNothing())
        .executeTakeFirst();
      if (Number(created.numInsertedOrUpdatedRows ?? 0) > 0) {
        await db.deleteFrom("salts").where("day", "<", day).execute();
      }
      const row = await db
        .selectFrom("salts")
        .select("salt")
        .where("site_id", "=", siteId)
        .where("day", "=", day)
        .executeTakeFirstOrThrow();
      return row.salt;
    },

    async getLink(code, siteId) {
      const link = await db
        .selectFrom("links")
        .select(["site_id", "url"])
        .where("code", "=", code)
        .where("site_id", "=", siteId)
        .executeTakeFirst();
      return link ?? null;
    },

    async listLinks(siteId) {
      const h = helpers(flavor);
      const { rows } = await sql<Row>`
        SELECT l.code, l.url, l.created_at, COUNT(e.id) as clicks
        FROM links l
        LEFT JOIN events e ON ${h.jsonText("e.props", "link_code")} = l.code
        WHERE l.site_id = ${siteId}
        GROUP BY l.code, l.url, l.created_at
        ORDER BY l.created_at DESC
      `.execute(db);
      return rows.map((r) => ({
        code: r.code,
        url: r.url,
        created_at: r.created_at,
        clicks: Number(r.clicks),
      }));
    },

    stats: (siteId, range, now = Date.now()) =>
      readStats(db, flavor, siteId, range, now),
    behavior: (siteId, range) => readBehavior(db, flavor, siteId, range),
    ecommerce: (siteId, range) => readEcommerce(db, flavor, siteId, range),
  };
}

function inRange(siteId: string, { from, to }: Range): RawBuilder<unknown> {
  return sql`site_id = ${siteId} AND ts >= ${from} AND ts <= ${to}`;
}

async function all(
  db: Kysely<Database>,
  query: RawBuilder<Row>,
): Promise<Row[]> {
  return (await query.execute(db)).rows;
}

async function readStats(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  range: Range,
  now: number,
) {
  const h = helpers(flavor);
  const where = inRange(siteId, range);
  const engagement = h.jsonInteger("props", "engagement_seconds");
  const fiveMinutesAgo = now - 5 * 60 * 1000;

  const [
    overviewRows,
    bounceRows,
    timeseries,
    topPages,
    countries,
    devices,
    browsers,
    os,
    sources,
    utm,
    liveRows,
  ] = await Promise.all([
    all(
      db,
      sql`
        SELECT
          COUNT(DISTINCT CASE WHEN type = 'pageview' THEN ts || url END) as visitors,
          COUNT(*) as pageviews,
          COUNT(DISTINCT url) as unique_pages,
          ROUND(AVG(${engagement})) as avg_duration
        FROM events
        WHERE ${where}`,
    ),
    all(
      db,
      sql`
        WITH sessions AS (
          SELECT ts, url, COUNT(*) as page_count
          FROM events
          WHERE ${where} AND type = 'pageview'
          GROUP BY ts, url
        )
        SELECT
          COALESCE(COUNT(CASE WHEN page_count = 1 THEN 1 END) * 1.0 / NULLIF(COUNT(*), 0) * 100, 0) as bounce_rate
        FROM sessions`,
    ),
    all(
      db,
      sql`
        SELECT
          ${h.day("ts")} as date,
          COUNT(DISTINCT CASE WHEN type = 'pageview' THEN ts || url END) as visitors,
          COUNT(*) as pageviews
        FROM events
        WHERE ${where}
        GROUP BY 1
        ORDER BY 1 ASC`,
    ),
    all(
      db,
      sql`
        SELECT
          url,
          COUNT(DISTINCT ts) as visitors,
          COUNT(*) as pageviews,
          ROUND(AVG(${engagement})) as avg_duration
        FROM events
        WHERE ${where} AND type = 'pageview'
        GROUP BY url
        ORDER BY visitors DESC
        LIMIT 10`,
    ),
    all(
      db,
      sql`
        SELECT ${h.jsonText("props", "country")} as country, COUNT(DISTINCT ts) as visitors
        FROM events
        WHERE ${where} AND ${h.jsonText("props", "country")} IS NOT NULL
        GROUP BY 1
        ORDER BY visitors DESC
        LIMIT 10`,
    ),
    all(
      db,
      sql`
        SELECT COALESCE(${h.jsonText("props", "device", "type")}, 'unknown') as device, COUNT(DISTINCT ts) as visitors
        FROM events
        WHERE ${where} AND type = 'pageview'
        GROUP BY 1
        ORDER BY visitors DESC`,
    ),
    all(
      db,
      sql`
        SELECT COALESCE(${h.jsonText("props", "device", "browser")}, 'Other') as browser, COUNT(DISTINCT ts) as visitors
        FROM events
        WHERE ${where} AND type = 'pageview'
        GROUP BY 1
        ORDER BY visitors DESC`,
    ),
    all(
      db,
      sql`
        SELECT COALESCE(${h.jsonText("props", "device", "os")}, 'Other') as os, COUNT(DISTINCT ts) as visitors
        FROM events
        WHERE ${where} AND type = 'pageview'
        GROUP BY 1
        ORDER BY visitors DESC`,
    ),
    all(
      db,
      sql`
        SELECT COALESCE(referrer, 'direct') as source, COUNT(DISTINCT ts) as visitors
        FROM events
        WHERE ${where} AND type = 'pageview'
        GROUP BY 1
        ORDER BY visitors DESC
        LIMIT 10`,
    ),
    all(
      db,
      sql`
        SELECT
          ${h.jsonText("props", "utm", "source")} as source,
          ${h.jsonText("props", "utm", "medium")} as medium,
          ${h.jsonText("props", "utm", "campaign")} as campaign,
          COUNT(DISTINCT ts) as visitors,
          COUNT(*) as pageviews
        FROM events
        WHERE ${where} AND ${h.jsonText("props", "utm", "source")} IS NOT NULL
        GROUP BY 1, 2, 3
        ORDER BY visitors DESC
        LIMIT 10`,
    ),
    all(
      db,
      sql`
        SELECT COUNT(DISTINCT ts || url) as count
        FROM events
        WHERE site_id = ${siteId} AND ts >= ${fiveMinutesAgo} AND type = 'pageview'`,
    ),
  ]);

  const overview = overviewRows[0];
  return {
    overview: {
      visitors: Number(overview.visitors) || 0,
      pageviews: Number(overview.pageviews) || 0,
      bounce_rate: Number(Number(bounceRows[0]?.bounce_rate).toFixed(1)) || 0,
      avg_duration: Number(overview.avg_duration) || 0,
      live: Number(liveRows[0].count) || 0,
    },
    timeseries: timeseries.map((row) => ({
      date: String(row.date),
      visitors: Number(row.visitors),
      pageviews: Number(row.pageviews),
    })),
    top_pages: topPages.map((row) => ({
      url: String(row.url),
      visitors: Number(row.visitors),
      pageviews: Number(row.pageviews),
      avg_duration: Number(row.avg_duration) || 0,
    })),
    countries: countries.map((row) => ({
      country: String(row.country),
      visitors: Number(row.visitors),
    })),
    devices: devices.map((row) => ({
      device: String(row.device),
      visitors: Number(row.visitors),
    })),
    browsers: browsers.map((row) => ({
      browser: String(row.browser),
      visitors: Number(row.visitors),
    })),
    os: os.map((row) => ({
      os: String(row.os),
      visitors: Number(row.visitors),
    })),
    sources: sources.map((row) => ({
      source: String(row.source),
      visitors: Number(row.visitors),
    })),
    utm_campaigns: utm.map((row) => ({
      source: row.source as string | null,
      medium: row.medium as string | null,
      campaign: row.campaign as string | null,
      visitors: Number(row.visitors),
      pageviews: Number(row.pageviews),
    })),
  };
}

async function readBehavior(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  range: Range,
) {
  const h = helpers(flavor);
  const where = inRange(siteId, range);
  const scroll = h.jsonNumber("props", "scroll_depth");

  const [
    entryPages,
    exitPages,
    pageFlow,
    customEvents,
    engagementRows,
    bounceRates,
  ] = await Promise.all([
    all(
      db,
      sql`
      WITH first_pageviews AS (
        SELECT url, ts
        FROM (
          SELECT url, ts, ROW_NUMBER() OVER (PARTITION BY ts ORDER BY created_at, id) as rn
          FROM events
          WHERE ${where} AND type = 'pageview'
        ) ranked
        WHERE rn = 1
      )
      SELECT url, COUNT(*) as entries, COUNT(*) * 100.0 / SUM(COUNT(*)) OVER () as entry_rate
      FROM first_pageviews
      GROUP BY url
      ORDER BY entries DESC
      LIMIT 10`,
    ),
    all(
      db,
      sql`
      WITH last_pageviews AS (
        SELECT url, ts
        FROM (
          SELECT url, ts, ROW_NUMBER() OVER (PARTITION BY ts ORDER BY created_at DESC, id DESC) as rn
          FROM events
          WHERE ${where} AND type = 'pageview'
        ) ranked
        WHERE rn = 1
      )
      SELECT url, COUNT(*) as exits, COUNT(*) * 100.0 / SUM(COUNT(*)) OVER () as exit_rate
      FROM last_pageviews
      GROUP BY url
      ORDER BY exits DESC
      LIMIT 10`,
    ),
    all(
      db,
      sql`
      WITH page_sequences AS (
        SELECT url as from_page, LEAD(url) OVER (PARTITION BY ts ORDER BY created_at, id) as to_page
        FROM events
        WHERE ${where} AND type = 'pageview'
      )
      SELECT from_page, to_page, COUNT(*) as flow_count
      FROM page_sequences
      WHERE to_page IS NOT NULL
      GROUP BY from_page, to_page
      ORDER BY flow_count DESC
      LIMIT 20`,
    ),
    all(
      db,
      sql`
      SELECT name as event_name, COUNT(*) as event_count, COUNT(DISTINCT ts) as unique_triggers
      FROM events
      WHERE ${where} AND type = 'custom' AND name IS NOT NULL
      GROUP BY name
      ORDER BY event_count DESC
      LIMIT 10`,
    ),
    all(
      db,
      sql`
      SELECT
        ROUND(AVG(${scroll})) as avg_scroll_depth,
        ROUND(AVG(${h.jsonNumber("props", "engagement_time")})) as avg_engagement_time,
        COUNT(DISTINCT CASE WHEN ${scroll} >= 75 THEN ts END) as deep_scrolls
      FROM events
      WHERE ${where} AND type = 'pageview'`,
    ),
    all(
      db,
      sql`
      WITH session_pages AS (
        SELECT url, ts, COUNT(*) OVER (PARTITION BY ts) as page_count
        FROM events
        WHERE ${where} AND type = 'pageview'
      )
      SELECT
        url,
        COUNT(*) as total_sessions,
        COUNT(CASE WHEN page_count = 1 THEN 1 END) as bounced_sessions,
        ROUND(COUNT(CASE WHEN page_count = 1 THEN 1 END) * 100.0 / COUNT(*), 1) as bounce_rate
      FROM session_pages
      GROUP BY url
      HAVING COUNT(*) >= 10
      ORDER BY bounce_rate DESC
      LIMIT 10`,
    ),
  ]);

  const engagement = engagementRows[0];
  return {
    entry_pages: entryPages.map((row) => ({
      url: String(row.url),
      entries: Number(row.entries),
      entry_rate: Number(Number(row.entry_rate).toFixed(1)) || 0,
    })),
    exit_pages: exitPages.map((row) => ({
      url: String(row.url),
      exits: Number(row.exits),
      exit_rate: Number(Number(row.exit_rate).toFixed(1)) || 0,
    })),
    page_flow: pageFlow.map((row) => ({
      from: String(row.from_page),
      to: String(row.to_page),
      count: Number(row.flow_count),
    })),
    custom_events: customEvents.map((row) => ({
      name: String(row.event_name),
      count: Number(row.event_count),
      unique: Number(row.unique_triggers),
    })),
    engagement: {
      avg_scroll_depth: Number(engagement?.avg_scroll_depth) || 0,
      avg_engagement_time: Number(engagement?.avg_engagement_time) || 0,
      deep_scrolls: Number(engagement?.deep_scrolls) || 0,
    },
    bounce_rates: bounceRates.map((row) => ({
      url: String(row.url),
      total_sessions: Number(row.total_sessions),
      bounced_sessions: Number(row.bounced_sessions),
      bounce_rate: Number(row.bounce_rate),
    })),
  };
}

function percent(part: number, whole: number): string | 0 {
  return whole > 0 ? ((part / whole) * 100).toFixed(1) : 0;
}

async function readEcommerce(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  range: Range,
) {
  const h = helpers(flavor);
  const where = inRange(siteId, range);
  const [overviewRows, topProducts, revenueSeries, categories, abandonedRows] =
    await Promise.all([
      all(
        db,
        sql`
      SELECT
        COUNT(DISTINCT CASE WHEN event_type = 'product_view' THEN product_id END) as products_viewed,
        COUNT(CASE WHEN event_type = 'product_view' THEN 1 END) as total_views,
        COUNT(CASE WHEN event_type = 'add_to_cart' THEN 1 END) as add_to_carts,
        COUNT(CASE WHEN event_type = 'checkout' THEN 1 END) as checkouts,
        COUNT(DISTINCT CASE WHEN event_type = 'purchase' THEN order_id END) as orders,
        SUM(CASE WHEN event_type = 'purchase' THEN revenue ELSE 0 END) as total_revenue,
        AVG(CASE WHEN event_type = 'purchase' THEN revenue END) as avg_order_value
      FROM ecommerce_events
      WHERE ${where}`,
      ),
      all(
        db,
        sql`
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
      WHERE ${where} AND product_id IS NOT NULL
      GROUP BY product_id, product_name, product_category
      ORDER BY revenue DESC
      LIMIT 20`,
      ),
      all(
        db,
        sql`
      SELECT ${h.day("ts")} as date, COUNT(DISTINCT order_id) as orders, SUM(revenue) as revenue
      FROM ecommerce_events
      WHERE ${where} AND event_type = 'purchase'
      GROUP BY 1
      ORDER BY 1 ASC`,
      ),
      all(
        db,
        sql`
      SELECT
        product_category,
        COUNT(CASE WHEN event_type = 'product_view' THEN 1 END) as views,
        COUNT(CASE WHEN event_type = 'purchase' THEN 1 END) as purchases,
        SUM(CASE WHEN event_type = 'purchase' THEN revenue ELSE 0 END) as revenue
      FROM ecommerce_events
      WHERE ${where} AND product_category IS NOT NULL
      GROUP BY product_category
      ORDER BY revenue DESC
      LIMIT 10`,
      ),
      all(
        db,
        sql`
      SELECT COUNT(*) as abandoned_count
      FROM (
        SELECT order_id FROM ecommerce_events WHERE ${where} AND event_type = 'add_to_cart'
        EXCEPT
        SELECT order_id FROM ecommerce_events WHERE ${where} AND event_type = 'purchase'
      ) abandoned`,
      ),
    ]);

  const o = overviewRows[0];
  const views = Number(o.total_views) || 0;
  const carts = Number(o.add_to_carts) || 0;
  const checkouts = Number(o.checkouts) || 0;
  const orders = Number(o.orders) || 0;

  return {
    overview: {
      products_viewed: Number(o.products_viewed) || 0,
      total_views: views,
      add_to_carts: carts,
      checkouts,
      orders,
      total_revenue: Number(o.total_revenue) || 0,
      avg_order_value: Number(Number(o.avg_order_value).toFixed(2)) || 0,
      abandoned_carts: Number(abandonedRows[0].abandoned_count) || 0,
    },
    funnel: {
      product_views: views,
      add_to_carts: carts,
      checkouts,
      purchases: orders,
      view_to_cart: percent(carts, views),
      cart_to_checkout: percent(checkouts, carts),
      checkout_to_purchase: percent(orders, checkouts),
    },
    top_products: topProducts.map((p) => ({
      product_id: p.product_id as string,
      product_name: p.product_name as string | null,
      category: p.product_category as string | null,
      views: Number(p.views),
      add_to_carts: Number(p.add_to_carts),
      purchases: Number(p.purchases),
      revenue: Number(p.revenue) || 0,
      avg_price: Number(p.avg_price) || 0,
      conversion_rate: percent(Number(p.purchases), Number(p.views)),
    })),
    revenue_timeseries: revenueSeries.map((r) => ({
      date: String(r.date),
      orders: Number(r.orders),
      revenue: Number(r.revenue) || 0,
    })),
    categories: categories.map((c) => ({
      category: String(c.product_category),
      views: Number(c.views),
      purchases: Number(c.purchases),
      revenue: Number(c.revenue) || 0,
    })),
  };
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
