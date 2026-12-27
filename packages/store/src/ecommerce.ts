import { channelGroup } from "@casoon/trackr/server";
import { type Kysely, type RawBuilder, sql } from "kysely";
import { attachCosts, readCosts } from "./costs.js";
import {
  DAY_MS,
  dayOf,
  rawStart,
  readRawSources,
  SESSION_GAP_MS,
  splitSource,
} from "./daily.js";
import { type Flavor, helpers, type SqlHelpers } from "./dialect.js";
import type { Database } from "./schema.js";

// E-commerce totals (daily_ecommerce) and the raw query that counts the same way: the
// nightly rollup stores exactly the rows `ecommerceRows` gives for a day, and reads take
// days past the site's retention from daily_ecommerce and the rest from raw events.
// Only sums and counts are stored; rates and averages are computed when read.
//
//   orders      distinct order_id of purchase events (an event without one counts alone)
//   purchases   purchase events (line items)
//   revenue     sum of `revenue` of purchase events, gross (before refunds)
//   carts       distinct order_id of add_to_cart events
//   cart_orders distinct orders whose order_id was added to a cart before;
//               abandoned carts = carts - cart_orders
//   source      the visit's source at ingest (see sessionSource); '' when none matched

// biome-ignore lint/suspicious/noExplicitAny: aggregate rows, converted with Number()
type Row = Record<string, any>;

const TAB = "\t";
const DIMENSIONS = [
  "total",
  "source",
  "coupon",
  "product",
  "category",
] as const;
type EcommerceDimension = (typeof DIMENSIONS)[number];

const METRICS = [
  "product_views",
  "add_to_carts",
  "checkouts",
  "orders",
  "purchases",
  "units",
  "revenue",
  "discount",
  "carts",
  "cart_orders",
  "price_sum",
  "price_count",
] as const;
type Sums = Record<(typeof METRICS)[number], number>;

interface EcommerceRow extends Sums {
  day: string;
  dimension: EcommerceDimension;
  value: string;
  currency: string;
}

function dimensionValue(dimension: EcommerceDimension): {
  value: RawBuilder<unknown>;
  where: RawBuilder<unknown>;
} {
  const tab = sql.lit(TAB);
  switch (dimension) {
    case "total":
      return { value: sql`''`, where: sql`1 = 1` };
    case "source":
      return { value: sql`COALESCE(e.source, '')`, where: sql`1 = 1` };
    case "coupon":
      return { value: sql`e.coupon`, where: sql`e.coupon IS NOT NULL` };
    case "product":
      return {
        value: sql`e.product_id || ${tab} || COALESCE(e.product_name, '') || ${tab} || COALESCE(e.product_category, '')`,
        where: sql`e.product_id IS NOT NULL`,
      };
    case "category":
      return {
        value: sql`e.product_category`,
        where: sql`e.product_category IS NOT NULL`,
      };
  }
}

/** Rows per UTC day, value and currency of one dimension, as stored in daily_ecommerce. */
function ecommerceRows(
  h: SqlHelpers,
  siteId: string,
  dimension: EcommerceDimension,
  window: RawBuilder<unknown>,
): RawBuilder<Row> {
  const { value, where } = dimensionValue(dimension);
  const purchase = sql`e.event_type = 'purchase'`;
  const cartOrders =
    dimension === "total"
      ? sql`COUNT(DISTINCT CASE WHEN ${purchase} AND e.from_cart = 1 THEN e.order_id END)`
      : sql`0`;
  return sql<Row>`
    SELECT ${h.day("e.ts")} AS day, ${sql.lit(dimension)} AS dimension, ${value} AS value,
      COALESCE(e.currency, '') AS currency,
      SUM(CASE WHEN e.event_type = 'product_view' THEN 1 ELSE 0 END) AS product_views,
      SUM(CASE WHEN e.event_type = 'add_to_cart' THEN 1 ELSE 0 END) AS add_to_carts,
      SUM(CASE WHEN e.event_type = 'checkout' THEN 1 ELSE 0 END) AS checkouts,
      COUNT(DISTINCT CASE WHEN ${purchase} THEN COALESCE(e.order_id, 'e' || CAST(e.id AS TEXT)) END) AS orders,
      SUM(CASE WHEN ${purchase} THEN 1 ELSE 0 END) AS purchases,
      SUM(CASE WHEN ${purchase} THEN COALESCE(e.quantity, 1) ELSE 0 END) AS units,
      COALESCE(SUM(CASE WHEN ${purchase} THEN e.revenue END), 0) AS revenue,
      COALESCE(SUM(CASE WHEN ${purchase} THEN e.discount END), 0) AS discount,
      COUNT(DISTINCT CASE WHEN e.event_type = 'add_to_cart' THEN e.order_id END) AS carts,
      ${cartOrders} AS cart_orders,
      COALESCE(SUM(e.product_price), 0) AS price_sum,
      COUNT(e.product_price) AS price_count
    FROM ecommerce_events e
    WHERE e.site_id = ${siteId} AND ${window} AND ${where}
    GROUP BY 1, 3, 4`;
}

function toRows(rows: Row[]): EcommerceRow[] {
  return rows.map((r) => {
    const row = {
      day: String(r.day),
      dimension: r.dimension,
      value: String(r.value),
      // Events stored before the API normalised it can hold "eur"
      currency: String(r.currency).toUpperCase(),
    } as EcommerceRow;
    for (const m of METRICS) row[m] = Number(r[m]) || 0;
    return row;
  });
}

/** Recomputes the daily_ecommerce rows of one site and UTC day from raw events. Idempotent. */
export async function rollupEcommerce(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  day: string,
): Promise<void> {
  const h = helpers(flavor);
  const d0 = Date.parse(`${day}T00:00:00Z`);
  const window = sql`e.ts >= ${d0} AND e.ts < ${d0 + DAY_MS}`;
  const columns = sql.join(
    ["day", "dimension", "value", "currency", ...METRICS].map((c) =>
      sql.ref(c),
    ),
  );
  const write = async (tx: Kysely<Database>) => {
    await tx
      .deleteFrom("daily_ecommerce")
      .where("site_id", "=", siteId)
      .where("day", "=", day)
      .execute();
    for (const dimension of DIMENSIONS) {
      await sql`
        INSERT INTO daily_ecommerce (site_id, ${columns})
        SELECT ${siteId}, ${columns} FROM (${ecommerceRows(h, siteId, dimension, window)}) r`.execute(
        tx,
      );
    }
  };
  if (flavor === "postgres") await db.transaction().execute(write);
  else await write(db);
}

/**
 * Nightly part for e-commerce: rolls up yesterday for every site, then rolls up and
 * deletes the raw e-commerce events older than the site's `retention_days`.
 * Returns the number of deleted events.
 */
export async function maintainEcommerce(
  db: Kysely<Database>,
  flavor: Flavor,
  now: number,
): Promise<number> {
  const h = helpers(flavor);
  const today0 = now - (now % DAY_MS);
  const sites = await db
    .selectFrom("sites")
    .select(["id", "retention_days"])
    .orderBy("id")
    .execute();
  let deleted = 0;
  for (const site of sites) {
    await rollupEcommerce(db, flavor, site.id, dayOf(today0 - DAY_MS));
    const cutoff = today0 - Number(site.retention_days) * DAY_MS;
    const days = await sql<{ day: string }>`
      SELECT DISTINCT ${h.day("ts")} AS day FROM ecommerce_events
      WHERE site_id = ${site.id} AND ts < ${cutoff}`.execute(db);
    for (const { day } of days.rows) {
      await rollupEcommerce(db, flavor, site.id, day);
    }
    const result = await db
      .deleteFrom("ecommerce_events")
      .where("site_id", "=", site.id)
      .where("ts", "<", cutoff)
      .executeTakeFirst();
    deleted += Number(result.numDeletedRows);
  }
  return deleted;
}

/**
 * Source of the visit an e-commerce event belongs to: the first pageview (referrer and
 * UTM) of the visitor's latest session up to `ts`, with the sessions split as in
 * daily_stats. Null when the session ID has no pageview.
 */
export async function sessionSource(
  db: Kysely<Database>,
  siteId: string,
  sessionId: string,
  ts: number,
): Promise<string | null> {
  const events = await db
    .selectFrom("events")
    .select(["ts", "type", "referrer", "props"])
    .where("site_id", "=", siteId)
    .where("session_id", "=", sessionId)
    .where("ts", "<=", ts)
    .orderBy("ts")
    .orderBy("id")
    .execute();
  let landing: (typeof events)[number] | null = null;
  let sessionHasPageview = false;
  let last = Number.NEGATIVE_INFINITY;
  for (const event of events) {
    const t = Number(event.ts);
    if (t - last > SESSION_GAP_MS) sessionHasPageview = false;
    last = t;
    if (event.type === "pageview" && !sessionHasPageview) {
      sessionHasPageview = true;
      landing = event;
    }
  }
  if (!landing) return null;
  const props: { utm?: Record<string, unknown> } =
    typeof landing.props === "string"
      ? JSON.parse(landing.props)
      : (landing.props ?? {});
  const utm = (key: string) =>
    typeof props.utm?.[key] === "string" ? props.utm[key] : "";
  return [
    landing.referrer ?? "",
    utm("source"),
    utm("medium"),
    utm("campaign"),
  ].join(TAB);
}

export interface EcommerceRange {
  from: number;
  to: number;
}

/** E-commerce figures of a range; revenue in the currency with the most revenue. */
export async function readEcommerce(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  range: EcommerceRange,
  now: number,
) {
  const h = helpers(flavor);
  const site = await db
    .selectFrom("sites")
    .select("domain")
    .where("id", "=", siteId)
    .executeTakeFirst();
  const domains = await db
    .selectFrom("site_domains")
    .select("domain")
    .where("site_id", "=", siteId)
    .execute();
  const ownHosts = [site?.domain, ...domains.map((d) => d.domain)].filter(
    (d): d is string => Boolean(d),
  );
  const cutoff = await rawStart(db, siteId, now);

  // Days without raw events from daily totals, the rest from raw events
  const rows: EcommerceRow[] = [];
  const sessions = new Map<string, number>();
  const addSessions = (value: string, n: number) =>
    sessions.set(value, (sessions.get(value) ?? 0) + n);
  if (range.from < cutoff) {
    const fromDay = dayOf(range.from);
    const toDay = dayOf(Math.min(range.to, cutoff - 1));
    const daily = await db
      .selectFrom("daily_ecommerce")
      .selectAll()
      .where("site_id", "=", siteId)
      .where("day", ">=", fromDay)
      .where("day", "<=", toDay)
      .execute();
    rows.push(...toRows(daily));
    const sources = await db
      .selectFrom("daily_stats")
      .select(["value", "sessions"])
      .where("site_id", "=", siteId)
      .where("source", "=", "trackr")
      .where("dimension", "=", "source")
      .where("day", ">=", fromDay)
      .where("day", "<=", toDay)
      .execute();
    for (const s of sources) addSessions(s.value, Number(s.sessions));
  }
  if (range.to >= cutoff) {
    const from = Math.max(range.from, cutoff);
    const window = sql`e.ts >= ${from} AND e.ts <= ${range.to}`;
    const raw = await Promise.all(
      DIMENSIONS.map((d) => ecommerceRows(h, siteId, d, window).execute(db)),
    );
    for (const r of raw) rows.push(...toRows(r.rows));
    for (const s of await readRawSources(db, flavor, siteId, from, range.to)) {
      addSessions(s.value, s.sessions);
    }
  }

  // The reporting currency: most revenue, then most orders
  const byCurrency = new Map<string, { orders: number; revenue: number }>();
  for (const r of rows) {
    if (r.dimension !== "total") continue;
    const c = byCurrency.get(r.currency) ?? { orders: 0, revenue: 0 };
    c.orders += r.orders;
    c.revenue += r.revenue;
    byCurrency.set(r.currency, c);
  }
  const currencies = [...byCurrency]
    .filter(([, c]) => c.orders > 0)
    .map(([currency, c]) => ({ currency, ...c }))
    .sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);
  const currency = currencies[0]?.currency || "EUR";

  // Sums per dimension value: counts over every currency, money in `currency` only
  const empty = () =>
    Object.fromEntries(METRICS.map((m) => [m, 0])) as unknown as Sums;
  const sums = (dimension: EcommerceDimension) => {
    const map = new Map<string, { all: Sums; cur: Sums }>();
    for (const r of rows) {
      if (r.dimension !== dimension) continue;
      const k = r.value;
      const entry = map.get(k) ?? { all: empty(), cur: empty() };
      for (const m of METRICS) {
        entry.all[m] += r[m];
        if (r.currency === currency) entry.cur[m] += r[m];
      }
      map.set(k, entry);
    }
    return map;
  };
  const money = (n: number) => Math.round(n * 100) / 100;
  const aov = (s: Sums) => (s.orders > 0 ? money(s.revenue / s.orders) : 0);
  const rate = (orders: number, n: number) =>
    n > 0 ? Number(((orders / n) * 100).toFixed(2)) : null;

  const total = sums("total").get("") ?? { all: empty(), cur: empty() };
  const days = new Map<string, { orders: number; revenue: number }>();
  for (const r of rows) {
    if (r.dimension !== "total" || r.currency !== currency) continue;
    const d = days.get(r.day) ?? { orders: 0, revenue: 0 };
    d.orders += r.orders;
    d.revenue += r.revenue;
    days.set(r.day, d);
  }
  const products = [...sums("product")].map(([value, s]) => {
    const [product_id, name, category] = value.split(TAB);
    return { product_id, name: name || null, category: category || null, s };
  });

  const views = total.all.product_views;
  const carts = total.all.add_to_carts;
  const checkouts = total.all.checkouts;
  const orders = total.all.orders;

  // Channels and campaigns: orders over the sessions of the same source
  const channelOf = (value: string) =>
    value === "" ? "Unattributed" : channelGroup(splitSource(value), ownHosts);
  const campaignOf = (value: string) => {
    const { source, medium, campaign } = splitSource(value);
    return source ? [source, medium ?? "", campaign ?? ""].join(TAB) : null;
  };
  const sourceSums = sums("source");
  const grouped = (keyOf: (value: string) => string | null) => {
    const map = new Map<
      string,
      { sessions: number; orders: number; revenue: number }
    >();
    const entry = (k: string) => {
      const e = map.get(k) ?? { sessions: 0, orders: 0, revenue: 0 };
      map.set(k, e);
      return e;
    };
    for (const [value, n] of sessions) {
      const k = keyOf(value);
      if (k !== null) entry(k).sessions += n;
    }
    for (const [value, s] of sourceSums) {
      const k = keyOf(value);
      if (k === null) continue;
      const e = entry(k);
      e.orders += s.all.orders;
      e.revenue += s.cur.revenue;
    }
    return [...map]
      .filter(([, e]) => e.sessions > 0 || e.orders > 0)
      .map(([key, e]) => ({
        key,
        sessions: e.sessions,
        orders: e.orders,
        revenue: money(e.revenue),
        conversion_rate: rate(e.orders, e.sessions),
      }))
      .sort((a, b) => b.revenue - a.revenue || b.sessions - a.sessions);
  };

  return {
    currency,
    overview: {
      products_viewed: new Set(
        products
          .filter((p) => p.s.all.product_views > 0)
          .map((p) => p.product_id),
      ).size,
      total_views: views,
      add_to_carts: carts,
      checkouts,
      orders,
      units: total.all.units,
      total_revenue: money(total.cur.revenue),
      discount: money(total.cur.discount),
      avg_order_value: aov(total.cur),
      abandoned_carts: Math.max(0, total.all.carts - total.all.cart_orders),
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
    channels: grouped(channelOf).map(({ key, ...e }) => ({
      channel: key,
      ...e,
    })),
    ...attachCosts(
      grouped(campaignOf).map(({ key, ...e }) => {
        const [source, medium, campaign] = key.split(TAB);
        return {
          source,
          medium: medium || null,
          campaign: campaign || null,
          ...e,
        };
      }),
      await readCosts(db, siteId, range),
      currency,
    ),
    coupons: [...sums("coupon")]
      .map(([code, s]) => ({
        code,
        orders: s.all.orders,
        revenue: money(s.cur.revenue),
        discount: money(s.cur.discount),
        avg_order_value: aov(s.cur),
      }))
      .sort((a, b) => b.orders - a.orders || b.revenue - a.revenue),
    top_products: products
      .map(({ product_id, name, category, s }) => ({
        product_id,
        product_name: name,
        category,
        views: s.all.product_views,
        add_to_carts: s.all.add_to_carts,
        purchases: s.all.purchases,
        units: s.all.units,
        revenue: money(s.cur.revenue),
        avg_price:
          s.all.price_count > 0
            ? money(s.all.price_sum / s.all.price_count)
            : 0,
        conversion_rate: percent(s.all.purchases, s.all.product_views),
      }))
      .sort((a, b) => b.revenue - a.revenue || b.purchases - a.purchases)
      .slice(0, 20),
    revenue_timeseries: [...days]
      .filter(([, d]) => d.orders > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, d]) => ({
        date,
        orders: d.orders,
        revenue: money(d.revenue),
      })),
    categories: [...sums("category")]
      .map(([category, s]) => ({
        category,
        views: s.all.product_views,
        purchases: s.all.purchases,
        revenue: money(s.cur.revenue),
      }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10),
    currencies: currencies.map((c) => ({ ...c, revenue: money(c.revenue) })),
  };
}

function percent(part: number, whole: number): string | 0 {
  return whole > 0 ? ((part / whole) * 100).toFixed(1) : 0;
}
