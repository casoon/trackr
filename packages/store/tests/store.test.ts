import SQLite from "better-sqlite3";
import { Kysely, PostgresDialect, SqliteDialect, sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createStore,
  type Database,
  type Flavor,
  type TrackrStore,
} from "../src/index.js";
import { migrate } from "../src/migrate.js";
import { siteRulePreset } from "../src/rules.js";
import { GSC_THRESHOLDS, type GscDay } from "../src/search-console.js";

// The same fixture goes into every dialect; the results must match each other and
// the expectations below. Postgres runs when TRACKR_TEST_PG holds a connection string
// to a database the test may wipe (e.g. postgres://localhost/trackr_dev).
const PG_URL = process.env.TRACKR_TEST_PG;

const SITE = "site-1";
const OTHER = "site-2";
const DAY1 = Date.parse("2026-11-01T10:00:00Z");
const DAY2 = Date.parse("2026-11-02T10:00:00Z");
const RANGE = { from: DAY1 - 1, to: DAY2 + 3_600_000 };
const NOW = DAY2 + 60_000;

async function seed(store: TrackrStore, db: Kysely<Database>) {
  await db
    .insertInto("sites")
    .values([
      { id: SITE, name: "Site", domain: "example.com" },
      { id: OTHER, name: "Other", domain: "other.example" },
    ])
    .execute();
  await db
    .insertInto("site_domains")
    .values({ site_id: SITE, domain: "example.org" })
    .execute();
  await db
    .insertInto("links")
    .values({ code: "abc", site_id: SITE, url: "https://example.com/x" })
    .execute();

  // Advertising costs: the newsletter campaign (entered in other case), one without a
  // visit, and one in another currency
  await store.setCosts(SITE, [
    {
      day: "2026-11-01",
      source: "Newsletter",
      medium: "EMAIL",
      campaign: "Nov",
      currency: "eur",
      cost: 4,
    },
    {
      day: "2026-11-02",
      source: "newsletter",
      medium: "email",
      campaign: "nov",
      currency: "EUR",
      cost: 6,
    },
    {
      day: "2026-11-02",
      source: "ads",
      medium: "cpc",
      campaign: "spring",
      currency: "EUR",
      cost: 20,
    },
    {
      day: "2026-11-02",
      source: "ads",
      medium: "cpc",
      campaign: "spring",
      currency: "USD",
      cost: 7,
    },
  ]);

  const pv = (
    url: string,
    ts: number,
    props: Record<string, unknown> = {},
    referrer?: string,
    session_id?: string,
    host?: string,
  ) =>
    store.insertEvent({
      site_id: SITE,
      type: "pageview",
      url,
      ts,
      props,
      referrer,
      session_id,
      host,
    });

  // Visit A (ts DAY1): / → /pricing, from a search engine, campaign, Germany, desktop
  await pv(
    "/",
    DAY1,
    {
      country: "DE",
      device: { type: "desktop", browser: "Firefox", os: "Linux" },
      utm: { source: "newsletter", medium: "email", campaign: "nov" },
      scroll_depth: 80,
    },
    "google.com",
    "aaaaaaaaaaaaaaaa",
    "www.example.com",
  );
  await pv(
    "/pricing",
    DAY1,
    { country: "DE", scroll_depth: 40 },
    "google.com",
    "aaaaaaaaaaaaaaaa",
    "insights.example.com",
  );
  // Visible seconds per page, reported when the page is hidden
  const engagement = (
    url: string,
    ts: number,
    seconds: number,
    session_id: string,
  ) =>
    store.insertEvent({
      site_id: SITE,
      type: "engagement",
      url,
      ts,
      props: { seconds },
      session_id,
    });
  await engagement("/", DAY1 + 5000, 30, "aaaaaaaaaaaaaaaa");
  await engagement("/pricing", DAY1 + 9000, 12, "aaaaaaaaaaaaaaaa");
  // Visit B (DAY1 + 1 s): one page, mobile, no session ID (counts as its own visitor)
  await pv("/", DAY1 + 1000, {
    country: "AT",
    device: { type: "mobile", browser: "Safari", os: "iOS" },
  });
  // Visit C (DAY2): one page, live (within five minutes of NOW); the same visitor came
  // back after two hours, which starts a second session
  await pv(
    "/blog",
    DAY2 - 2 * 3_600_000,
    { device: { type: "desktop", browser: "Chrome", os: "macOS" } },
    undefined,
    "cccccccccccccccc",
  );
  await engagement(
    "/blog",
    DAY2 - 2 * 3_600_000 + 20_000,
    15,
    "cccccccccccccccc",
  );
  await pv(
    "/blog",
    DAY2 + 30_000,
    { device: { type: "desktop", browser: "Chrome", os: "macOS" } },
    undefined,
    "cccccccccccccccc",
  );
  // Custom event and a link click
  await store.insertEvent({
    site_id: SITE,
    type: "event",
    name: "signup",
    url: "/pricing",
    ts: DAY1 + 2000,
    session_id: "aaaaaaaaaaaaaaaa",
  });
  await store.insertEvent({
    site_id: SITE,
    type: "event",
    name: "link_click",
    url: "https://example.com/x",
    ts: DAY2,
    props: { link_code: "abc" },
  });
  // Other site and out-of-range events must not show up
  await store.insertEvent({
    site_id: OTHER,
    type: "pageview",
    url: "/",
    ts: DAY1,
  });
  await pv("/old", DAY1 - 86_400_000);

  const ecom = (event: Parameters<TrackrStore["insertEcommerceEvent"]>[0]) =>
    store.insertEcommerceEvent(event);
  await ecom({
    site_id: SITE,
    event_type: "product_view",
    product_id: "p1",
    product_name: "Mug",
    product_category: "Kitchen",
    product_price: 12.5,
    ts: DAY1,
  });
  await ecom({
    site_id: SITE,
    event_type: "product_view",
    product_id: "p2",
    product_name: "Cap",
    product_category: "Wear",
    product_price: 20,
    ts: DAY1,
  });
  await ecom({
    site_id: SITE,
    event_type: "add_to_cart",
    product_id: "p1",
    order_id: "o1",
    ts: DAY1 + 1,
  });
  await ecom({
    site_id: SITE,
    event_type: "add_to_cart",
    product_id: "p2",
    order_id: "o2",
    ts: DAY1 + 2,
  });
  await ecom({
    site_id: SITE,
    event_type: "checkout",
    order_id: "o1",
    ts: DAY1 + 3,
  });
  await ecom({
    site_id: SITE,
    event_type: "purchase",
    product_id: "p1",
    product_category: "Kitchen",
    order_id: "o1",
    revenue: 25,
    coupon: "NOV10",
    discount: 5,
    // The order came from visit A (newsletter campaign)
    source: await store.sessionSource(SITE, "aaaaaaaaaaaaaaaa", DAY1 + 3),
    ts: DAY2,
  });
}

interface Setup {
  flavor: Flavor;
  db: Kysely<Database>;
  store: TrackrStore;
}

async function sqliteSetup(): Promise<Setup> {
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new SQLite(":memory:") }),
  });
  await migrate(db, "sqlite");
  return { flavor: "sqlite", db, store: createStore(db, "sqlite") };
}

async function postgresSetup(url: string): Promise<Setup> {
  const db = new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: url, max: 4 }),
    }),
  });
  await sql`DROP VIEW IF EXISTS site_funnel_steps`.execute(db);
  await sql`DROP TABLE IF EXISTS dashboard_daily, dashboard_days, site_gsc_config, gsc_site_daily, gsc_query_daily, gsc_page_daily, business_archive, business_daily, funnel_daily, site_rules, daily_bots, login_failures, sessions, user_sites, users, ecommerce_events, links, events, daily_stats, daily_ecommerce, campaign_costs, site_secrets, site_domains, sites, salts, trackr_migrations`.execute(
    db,
  );
  await migrate(db, "postgres");
  return { flavor: "postgres", db, store: createStore(db, "postgres") };
}

type Results = Awaited<ReturnType<typeof readAll>>;

async function readAll(store: TrackrStore) {
  return {
    site: await store
      .getSite(SITE)
      .then((site) => site && { ...site, created_at: site.created_at.length }),
    missingSite: await store.getSite("nope"),
    link: await store.getLink("abc"),
    missingLink: await store.getLink("nope"),
    links: (await store.listLinks(SITE)).map(({ created_at, ...rest }) => ({
      ...rest,
      hasCreatedAt: created_at.length > 0,
    })),
    stats: await store.stats(SITE, RANGE, NOW),
    behavior: await store.behavior(SITE, RANGE),
    ecommerce: await store.ecommerce(SITE, RANGE, NOW),
  };
}

const setups: Array<[Flavor, () => Promise<Setup>]> = [["sqlite", sqliteSetup]];
if (PG_URL) setups.push(["postgres", () => postgresSetup(PG_URL)]);

const results = new Map<Flavor, Results>();
const dailyRows = new Map<Flavor, unknown[]>();

describe.each(setups)("store on %s", (flavor, create) => {
  let setup: Setup;
  let r: Results;

  beforeAll(async () => {
    setup = await create();
    await seed(setup.store, setup.db);
    r = await readAll(setup.store);
    results.set(flavor, r);
  });

  afterAll(async () => {
    await setup?.db.destroy();
  });

  it("reads sites and links", () => {
    // created_at is ISO 8601 with milliseconds (24 characters) in both dialects
    expect(r.site).toEqual({
      id: SITE,
      name: "Site",
      domain: "example.com",
      domains: ["example.com", "example.org"],
      retention_days: 60,
      secret_hashes: [],
      created_at: 24,
    });
    expect(r.missingSite).toBeNull();
    expect(r.link).toEqual({ site_id: SITE, url: "https://example.com/x" });
    expect(r.missingLink).toBeNull();
    expect(r.links).toEqual([
      {
        code: "abc",
        url: "https://example.com/x",
        clicks: 1,
        hasCreatedAt: true,
      },
    ]);
  });

  it("aggregates the overview", () => {
    // Sessions: A (2 pages, an event, 42 s), B (1 page), C (1 page, 15 s), C again after
    // two hours (1 page) → A and C engaged, B and C's second visit bounce
    expect(r.stats.overview).toEqual({
      visitors: 3,
      sessions: 4,
      pageviews: 5,
      events: 2,
      engagement_rate: 50,
      bounce_rate: 50,
      avg_duration: 14,
      live: 1,
      imported_days: 0,
      gpc_views: 0,
    });
    expect(r.stats.timeseries).toEqual([
      { date: "2026-11-01", visitors: 2, pageviews: 3, source: "trackr" },
      { date: "2026-11-02", visitors: 1, pageviews: 2, source: "trackr" },
    ]);
  });

  it("breaks pageviews down", () => {
    expect(r.stats.top_pages[0]).toEqual({
      url: "/",
      visitors: 2,
      pageviews: 2,
      avg_duration: 15,
    });
    // Channel of each session from its first pageview: A came with utm_medium=email
    expect(r.stats.channels).toEqual([
      { channel: "Direct", sessions: 3, engaged_sessions: 1, visitors: 2 },
      { channel: "Email", sessions: 1, engaged_sessions: 1, visitors: 1 },
    ]);
    expect(r.stats.events).toEqual([
      { name: "link_click", count: 1, visitors: 1 },
      { name: "signup", count: 1, visitors: 1 },
    ]);
    expect(r.stats.countries).toEqual(
      expect.arrayContaining([
        { country: "DE", visitors: 1 },
        { country: "AT", visitors: 1 },
      ]),
    );
    expect(r.stats.devices).toEqual([
      { device: "desktop", visitors: 2 },
      { device: "mobile", visitors: 1 },
      { device: "unknown", visitors: 1 },
    ]);
    expect(r.stats.sources).toEqual(
      expect.arrayContaining([
        { source: "google.com", visitors: 1 },
        { source: "direct", visitors: 2 },
      ]),
    );
    expect(r.stats.utm_campaigns).toEqual([
      {
        source: "newsletter",
        medium: "email",
        campaign: "nov",
        visitors: 1,
        pageviews: 1,
      },
    ]);
  });

  it("reads behaviour", () => {
    expect(r.behavior.page_flow).toEqual([
      { from: "/", to: "/pricing", count: 1 },
    ]);
    // Per session: A and B enter on /, both visits of C on /blog
    expect(r.behavior.entry_pages).toEqual([
      { url: "/", entries: 2, entry_rate: 50 },
      { url: "/blog", entries: 2, entry_rate: 50 },
    ]);
    expect(r.behavior.exit_pages).toEqual([
      { url: "/blog", exits: 2, exit_rate: 50 },
      { url: "/", exits: 1, exit_rate: 25 },
      { url: "/pricing", exits: 1, exit_rate: 25 },
    ]);
    expect(r.behavior.custom_events).toEqual([
      { name: "link_click", count: 1, unique: 1 },
      { name: "signup", count: 1, unique: 1 },
    ]);
    // Seconds per session: (42 + 0 + 15 + 0) / 4
    expect(r.behavior.engagement).toEqual({
      avg_scroll_depth: 60,
      avg_engagement_time: 14,
      deep_scrolls: 1,
    });
  });

  it("reads e-commerce", () => {
    expect(r.ecommerce.overview).toEqual({
      products_viewed: 2,
      total_views: 2,
      add_to_carts: 2,
      checkouts: 1,
      orders: 1,
      units: 1,
      total_revenue: 25,
      discount: 5,
      avg_order_value: 25,
      abandoned_carts: 1,
    });
    expect(r.ecommerce.currency).toBe("EUR");
    // Orders over the sessions of the same source: visit A (campaign) bought, B and C's
    // two sessions are direct
    expect(r.ecommerce.channels).toEqual([
      {
        channel: "Email",
        sessions: 1,
        orders: 1,
        revenue: 25,
        conversion_rate: 100,
      },
      {
        channel: "Direct",
        sessions: 3,
        orders: 0,
        revenue: 0,
        conversion_rate: 0,
      },
    ]);
    expect(r.ecommerce.campaigns).toEqual([
      {
        source: "newsletter",
        medium: "email",
        campaign: "nov",
        sessions: 1,
        orders: 1,
        revenue: 25,
        conversion_rate: 100,
        cost: 10,
        roas: 2.5,
        cost_per_order: 10,
      },
      {
        source: "ads",
        medium: "cpc",
        campaign: "spring",
        sessions: 0,
        orders: 0,
        revenue: 0,
        conversion_rate: null,
        cost: 20,
        roas: 0,
        cost_per_order: null,
      },
    ]);
    expect(r.ecommerce.costs).toEqual({
      currency: "EUR",
      total: 30,
      roas: 0.83,
      other_currencies: [{ currency: "USD", cost: 7 }],
    });
    expect(r.ecommerce.coupons).toEqual([
      {
        code: "NOV10",
        orders: 1,
        revenue: 25,
        discount: 5,
        avg_order_value: 25,
      },
    ]);
    expect(r.ecommerce.funnel).toMatchObject({
      view_to_cart: "100.0",
      cart_to_checkout: "50.0",
      checkout_to_purchase: "100.0",
    });
    expect(r.ecommerce.revenue_timeseries).toEqual([
      { date: "2026-11-02", orders: 1, revenue: 25 },
    ]);
    // Rows group by id, name and category; the purchase row has no name, so it is its own row.
    expect(r.ecommerce.top_products[0]).toMatchObject({
      product_id: "p1",
      revenue: 25,
      purchases: 1,
    });
  });

  it("keeps the same numbers in daily totals after raw events expire", async () => {
    expect(r.stats.hosts).toEqual([
      { host: "insights.example.com", visitors: 1, pageviews: 1 },
      { host: "www.example.com", visitors: 1, pageviews: 1 },
    ]);
    expect(r.stats.detailed_sources).toEqual([
      { source: "Direct", sessions: 3, engaged_sessions: 1 },
      { source: "Other", sessions: 1, engaged_sessions: 1 },
    ]);
    expect(r.stats.landing_pages).toEqual([
      { host: null, url: "/blog", sessions: 2 },
      { host: null, url: "/", sessions: 1 },
      { host: "www.example.com", url: "/", sessions: 1 },
    ]);
    expect(r.stats.host_transitions).toEqual([
      {
        from_host: "www.example.com",
        to_host: "insights.example.com",
        transitions: 1,
      },
    ]);
    const { store, db } = setup;
    const live0 = { ...r.stats, overview: { ...r.stats.overview, live: 0 } };
    const bot = {
      siteId: SITE,
      day: "2026-11-01",
      host: "www.example.com",
      category: "ai_crawler" as const,
      name: "GPTBot",
    };
    await Promise.all([store.countBot(bot), store.countBot(bot)]);
    const quality = await store.quality(SITE, RANGE, NOW);
    expect(quality.overview).toMatchObject({
      sessions: 4,
      pageviews: 5,
      non_engaged_sessions: 2,
      single_page_zero_seconds: 2,
      bot_hits: 2,
    });

    // 61 days after DAY1: DAY1 comes from daily totals, DAY2 still from raw events
    const mixed = DAY1 + 61 * 86_400_000;
    expect(await store.maintain(mixed)).toBe(8);
    expect(await store.stats(SITE, RANGE, mixed)).toEqual(live0);
    expect(await store.ecommerce(SITE, RANGE, mixed)).toEqual(r.ecommerce);

    // 100 days later: DAY1 and DAY2 are past the 60-day retention
    const later = DAY2 + 100 * 86_400_000;
    expect(await store.maintain(later)).toBe(4);
    expect(await db.selectFrom("events").select("id").execute()).toHaveLength(
      0,
    );

    expect(await store.stats(SITE, RANGE, later)).toEqual(live0);
    const archivedQuality = await store.quality(SITE, RANGE, later);
    expect(archivedQuality.overview).toEqual(quality.overview);
    expect(archivedQuality.timeseries).toEqual(quality.timeseries);
    expect(archivedQuality.breakdown).toHaveLength(quality.breakdown.length);
    expect(archivedQuality.breakdown).toEqual(
      expect.arrayContaining(quality.breakdown),
    );
    expect(archivedQuality.bots).toEqual(quality.bots);
    expect(
      await db.selectFrom("ecommerce_events").select("id").execute(),
    ).toHaveLength(0);
    expect(await store.ecommerce(SITE, RANGE, later)).toEqual(r.ecommerce);

    const rows = await db
      .selectFrom("daily_stats")
      .selectAll()
      .orderBy(["site_id", "day", "dimension", "value"])
      .execute();
    expect(rows.find((x) => x.dimension === "event")).toMatchObject({
      day: "2026-11-01",
      value: "signup",
      visitors: 1,
      events: 1,
    });
    expect(rows.filter((x) => x.dimension === "host_page")).toMatchObject([
      { value: "insights.example.com\t/pricing", pageviews: 1 },
      { value: "www.example.com\t/", pageviews: 1 },
    ]);
    // Yesterday (relative to `later`) is rolled up for both sites, with zeros
    expect(
      rows.filter((x) => x.day === "2027-02-09" && x.dimension === "total"),
    ).toHaveLength(2);
    // Sorted here: Postgres orders text by locale, SQLite bytewise
    dailyRows.set(
      flavor,
      rows
        .map((x) =>
          JSON.stringify(
            x.dimension === "quality"
              ? { ...x, value: JSON.stringify(JSON.parse(x.value)) }
              : x,
          ),
        )
        .sort()
        .map((x) => JSON.parse(x)),
    );
  });

  it("adds imported GA4 days only where trackr has no data", async () => {
    const { store, db } = setup;
    const later = DAY2 + 100 * 86_400_000;
    const ga4Day = (day: string, pageviews: number) => [
      {
        day,
        dimension: "total",
        value: "",
        visitors: 10,
        sessions: 12,
        pageviews,
        bounces: 3,
        events: 2,
        duration_sum: 600,
        duration_count: 12,
      },
      { day, dimension: "page", value: "/", visitors: 10, pageviews },
      {
        day,
        dimension: "channel",
        value: "Organic Search",
        visitors: 10,
        sessions: 12,
        bounces: 3,
      },
    ];
    const rows = [...ga4Day("2026-10-30", 20), ...ga4Day("2026-11-01", 99)];
    const range = { from: Date.parse("2026-10-29T00:00:00Z"), to: RANGE.to };
    const before = await store.stats(SITE, range, later);

    // trackr has data on 10-31 (/old) and 11-01: skipped; a second run replaces the first
    await store.importDaily(SITE, "ga4", "2026-10-29", "2026-11-01", rows);
    expect(
      await store.importDaily(SITE, "ga4", "2026-10-29", "2026-11-01", rows),
    ).toEqual({
      imported: ["2026-10-30"],
      skipped: ["2026-10-31", "2026-11-01"],
    });
    expect(
      await db
        .selectFrom("daily_stats")
        .select("day")
        .where("source", "=", "ga4")
        .distinct()
        .execute(),
    ).toEqual([{ day: "2026-10-30" }]);

    const s = await store.stats(SITE, range, later);
    expect(s.overview).toMatchObject({
      visitors: before.overview.visitors + 10,
      sessions: before.overview.sessions + 12,
      pageviews: before.overview.pageviews + 20,
      imported_days: 1,
      gpc_views: 0,
    });
    expect(s.timeseries.map((d) => [d.date, d.source])).toEqual([
      ["2026-10-30", "ga4"],
      ["2026-10-31", "trackr"],
      ["2026-11-01", "trackr"],
      ["2026-11-02", "trackr"],
    ]);
    expect(s.channels).toContainEqual({
      channel: "Organic Search",
      sessions: 12,
      engaged_sessions: 9,
      visitors: 10,
    });
    expect(s.top_pages[0]).toMatchObject({ url: "/", pageviews: 22 });
    expect(before.overview.imported_days).toBe(0);
  });
});

describe.runIf(PG_URL)("dialects", () => {
  it("return the same results", () => {
    const a = results.get("sqlite");
    const b = results.get("postgres");
    expect(a).toBeDefined();
    // Order of ties can differ between engines; compare after sorting where order is not defined.
    const norm = (x: Results) =>
      JSON.parse(
        JSON.stringify(x, (_k, v) =>
          Array.isArray(v)
            ? [...v].sort((p, q) =>
                JSON.stringify(p).localeCompare(JSON.stringify(q)),
              )
            : v,
        ),
      );
    expect(norm(b as Results)).toEqual(norm(a as Results));
  });

  it("roll up to the same daily totals", () => {
    expect(dailyRows.get("postgres")).toEqual(dailyRows.get("sqlite"));
  });
});

describe.each(setups)("changed retention on %s", (_flavor, create) => {
  const later = DAY2 + 40 * 86_400_000;
  const range = { from: RANGE.from, to: later };
  let setup: Setup;

  beforeAll(async () => {
    setup = await create();
    await seed(setup.store, setup.db);
  });

  afterAll(async () => {
    await setup?.db.destroy();
  });

  const reports = async (store: TrackrStore) => ({
    stats: await store.stats(SITE, range, later),
    ecommerce: await store.ecommerce(SITE, range, later),
    business: await store.business(SITE, range, later),
    funnels: await store.funnels(SITE, range, later),
    quality: await store.quality(SITE, range, later),
    dashboard: (await store.dashboardFacts(SITE, range, {}, later, true)).rows,
  });

  it("keeps reading the daily totals of days deleted under a shorter one", async () => {
    const { store } = setup;
    const firstDay = Math.floor(DAY1 / 86_400_000) * 86_400_000;
    await store.updateSite(SITE, { retention_days: 30 });
    expect(await store.maintain(later)).toBeGreaterThan(0);
    await store.insertEvent({
      site_id: SITE,
      type: "pageview",
      url: "/new",
      ts: later - 1000,
      session_id: "new",
      host: "example.com",
    });
    const before = await reports(store);
    expect(before.stats.overview.pageviews).toBeGreaterThan(1);
    expect(before.ecommerce.overview.orders).toBeGreaterThan(0);
    expect(before.dashboard.length).toBeGreaterThan(0);

    await store.updateSite(SITE, { retention_days: 90 });
    // The seed's last day is the last one without raw events
    expect(await store.rawStart(SITE, later)).toBe(firstDay + 2 * 86_400_000);
    expect(await reports(store)).toEqual(before);

    // The next nightly run keeps the totals as well
    expect(await store.maintain(later)).toBe(0);
    expect(await reports(store)).toEqual(before);
  });

  it("starts at the retention when nothing was deleted later", async () => {
    const today = Math.floor(later / 86_400_000) * 86_400_000;
    expect(await setup.store.rawStart(OTHER, later)).toBe(
      today - 60 * 86_400_000,
    );
  });
});

describe.each(setups)("currency case on %s", (_flavor, create) => {
  it("adds orders stored as eur to EUR", async () => {
    const { store, db } = await create();
    try {
      await store.createSite({ id: SITE, name: "Site", domain: "example.com" });
      for (const currency of ["eur", "EUR"]) {
        await store.insertEcommerceEvent({
          site_id: SITE,
          event_type: "purchase",
          order_id: currency,
          revenue: 10,
          currency,
          ts: DAY1,
        });
      }
      const live = await store.ecommerce(SITE, RANGE, NOW);
      expect(live.currency).toBe("EUR");
      expect(live.overview).toMatchObject({ orders: 2, total_revenue: 20 });

      const later = DAY1 + 61 * 86_400_000;
      await store.maintain(later);
      const archived = await store.ecommerce(SITE, RANGE, later);
      expect(archived.overview).toMatchObject({ orders: 2, total_revenue: 20 });
    } finally {
      await db.destroy();
    }
  });
});

describe.each(setups)("site rules and funnels on %s", (_flavor, create) => {
  it("collects classified events and archives ordered, versioned funnels", async () => {
    const { store, db } = await create();
    try {
      await store.createSite({
        id: SITE,
        name: "Site",
        domain: "example.com",
        retention_days: 2,
      });
      const preset = siteRulePreset("local-shop-booking");
      if (!preset) throw new Error("Missing preset");
      await store.setSiteRules(SITE, preset);

      const booking = (
        ts: number,
        url: string,
        name?: string,
        session_id = "book",
      ) =>
        store.insertEvent({
          site_id: SITE,
          type: name ? "event" : "pageview",
          name,
          url,
          ts,
          session_id,
          host: "book.example.com",
        });
      await booking(DAY1 + 3000, "/termine/", "booking_confirm");
      await booking(DAY1, "/termine/?token=removed");
      await booking(DAY1 + 2000, "/termine/", "booking_slot_select");
      await booking(DAY1 + 4000, "/termine/", "booking_confirm");
      await booking(DAY1, "/termine/", undefined, "wrong-order");
      await booking(DAY1 + 1000, "/termine/", "booking_confirm", "wrong-order");
      await booking(
        DAY1 + 2000,
        "/termine/",
        "booking_slot_select",
        "wrong-order",
      );
      await booking(DAY1, "/termine/", undefined, "timeout");
      await booking(
        DAY1 + 1800001,
        "/termine/",
        "booking_slot_select",
        "timeout",
      );

      for (const [index, event_type] of (
        ["product_view", "add_to_cart", "checkout", "purchase"] as const
      ).entries()) {
        await store.insertEcommerceEvent({
          site_id: SITE,
          session_id: "shopper",
          ts: DAY2 + 1000 * index,
          event_type,
        });
      }
      await store.insertEcommerceEvent({
        site_id: SITE,
        ts: DAY2 + 9000,
        event_type: "purchase",
        count_only: true,
      });
      const read = await store.business(SITE, RANGE, NOW);
      expect(read.overview).toEqual({ interest_score: 100, key_events: 4 });
      expect(read.content_groups).toContainEqual({
        name: "Appointments",
        pageviews: 3,
        key_events: 3,
        interest_score: 100,
      });
      expect(read.key_events).toContainEqual({
        name: "purchase",
        count: 1,
        label: "Purchase",
        category: "commerce",
      });
      const raw = await store.funnels(SITE, RANGE, NOW);
      expect(
        raw.map((funnel) => funnel.steps.map((step) => step.sessions)),
      ).toEqual([
        [3, 2, 1],
        [1, 1, 1, 1],
      ]);
      const filters = { host: "book.example.com", group: "Appointments" };
      const scoped = await store.dashboardFacts(
        SITE,
        RANGE,
        filters,
        NOW,
        true,
      );
      const scopedFunnel = scoped.rows.filter(({ kind }) => kind === "funnel");
      expect(scopedFunnel.map(({ sessions }) => sessions).sort()).toEqual([
        1, 2, 3,
      ]);

      const later = DAY2 + 10 * 86_400_000;
      await store.maintain(later);
      expect(await db.selectFrom("events").select("id").execute()).toEqual([]);
      expect(
        await db.selectFrom("ecommerce_events").select("id").execute(),
      ).toEqual([]);
      expect(await store.funnels(SITE, RANGE, later)).toEqual(raw);
      expect(await store.business(SITE, RANGE, later)).toEqual(read);
      const archived = await store.dashboardFacts(
        SITE,
        RANGE,
        filters,
        later,
        true,
      );
      expect(archived.rows).toEqual(expect.arrayContaining(scoped.rows));
      expect(archived.rows).toHaveLength(scoped.rows.length);
      await store.maintain(later + 86_400_000);
      expect(await store.funnels(SITE, RANGE, later + 86_400_000)).toEqual(raw);

      await store.setSiteRules(SITE, {
        ...preset,
        funnels: preset.funnels.map((funnel) => ({
          ...funnel,
          steps: funnel.steps.map((step, index) =>
            index === 1 ? { ...step, match: ["other_event"] } : step,
          ),
        })),
      });
      expect(
        (await store.funnels(SITE, RANGE, later))[0].steps.map(
          (step) => step.sessions,
        ),
      ).toEqual([0, 0, 0]);
    } finally {
      await db.destroy();
    }
  });
});

describe.each(setups)("search console on %s", (_flavor, create) => {
  it("publishes and replaces complete days with a lease and rolls back failed writes", async () => {
    const { store, db } = await create();
    try {
      await store.createSite({ id: SITE, name: "Site", domain: "example.com" });
      const property_url = "sc-domain:example.com";
      const day = "2026-11-01";
      const config = {
        site_id: SITE,
        property_url,
        start_day: day,
        credentials_enc: "test-encrypted",
        enabled: 1,
      };
      expect(await store.saveGscConfig(config)).toBe(true);
      expect(await store.saveGscConfig(config)).toBe(false);
      const claimed = await store.claimGsc(SITE, NOW);
      if (!claimed) throw new Error("Initial sync claim failed");
      expect(await store.claimGsc(SITE, NOW)).toBeUndefined();

      const row = { clicks: 5, impressions: 100, position_sum: 800 };
      const data: GscDay = {
        day,
        total: row,
        queries: [
          {
            ...row,
            query: "brand query",
            country: "deu",
            device: "MOBILE",
            query_type: "brand",
          },
        ],
        pages: [{ ...row, page: "https://example.com/", host: "example.com" }],
      };
      expect(await store.publishGscDay(claimed, data)).toBe(true);
      expect(
        await store.publishGscDay(claimed, {
          ...data,
          queries: [{ ...data.queries[0], query: "new query" }],
        }),
      ).toBe(true);
      const getReport = () =>
        store.seo(SITE, property_url, {
          from: day,
          to: day,
          limit: 20,
          thresholds: GSC_THRESHOLDS,
        });
      const first = await getReport();
      expect(first.overview).toEqual({
        clicks: 5,
        impressions: 100,
        ctr: 5,
        position: 8,
      });
      expect(first.top_queries.map((query) => query.query)).toEqual([
        "new query",
      ]);
      expect(first.quick_wins).toHaveLength(1);
      await expect(
        store.publishGscDay(claimed, {
          ...data,
          total: { ...row, clicks: 50 },
          pages: [{ ...data.pages[0], position_sum: Number.NaN }],
        }),
      ).rejects.toThrow();
      expect(await getReport()).toEqual(first);
      expect((await store.gscPublicConfig(SITE))?.last_synced_day).toBe(day);

      expect(
        await store.saveGscConfig({ ...config, enabled: 0 }, claimed.version),
      ).toBe(true);
      expect(await store.publishGscDay(claimed, data)).toBe(false);
      expect(await getReport()).toEqual(first);
      await store.deleteSite(SITE);
      expect(await store.gscPublicConfig(SITE)).toBeUndefined();
      expect((await getReport()).top_queries).toEqual([]);
    } finally {
      await db.destroy();
    }
  });
});

describe.each(setups)("sessions and salts on %s", (_flavor, create) => {
  let setup: Setup;

  beforeAll(async () => {
    setup = await create();
    await setup.db
      .insertInto("sites")
      .values({ id: SITE, name: "Site", domain: "example.com" })
      .execute();
  });

  afterAll(async () => {
    await setup?.db.destroy();
  });

  it("keeps one salt per site and day and deletes earlier days", async () => {
    const { store, db } = setup;
    const a = await store.salt(SITE, "2026-11-16");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await store.salt(SITE, "2026-11-16")).toBe(a);
    const other = await store.salt("", "2026-11-16");
    expect(other).not.toBe(a);

    const next = await store.salt(SITE, "2026-11-17");
    expect(next).not.toBe(a);
    const days = await db
      .selectFrom("salts")
      .select(["site_id", "day"])
      .orderBy("site_id")
      .execute();
    expect(days).toEqual([{ site_id: SITE, day: "2026-11-17" }]);
  });

  it("stores the session ID with the event", async () => {
    const { store, db } = setup;
    await store.insertEvent({
      site_id: SITE,
      type: "pageview",
      url: "/",
      ts: DAY1,
      session_id: "0123456789abcdef",
    });
    const row = await db
      .selectFrom("events")
      .select("session_id")
      .executeTakeFirstOrThrow();
    expect(row.session_id).toBe("0123456789abcdef");
  });
});

describe.each(setups)("accounts on %s", (_flavor, create) => {
  let setup: Setup;

  beforeAll(async () => {
    setup = await create();
    const { db } = setup;
    await db
      .insertInto("sites")
      .values([
        { id: SITE, name: "B site", domain: "example.com" },
        { id: OTHER, name: "A site", domain: "other.example" },
      ])
      .execute();
    await db
      .insertInto("users")
      .values({
        id: "u1",
        email: "viewer@example.com",
        password_hash: "x",
        role: "viewer",
        created_at: new Date(0).toISOString(),
      })
      .execute();
    await db
      .insertInto("user_sites")
      .values({ user_id: "u1", site_id: SITE })
      .execute();
  });

  afterAll(async () => {
    await setup?.db.destroy();
  });

  it("lists sites by name, all or the given ones", async () => {
    const { store } = setup;
    expect((await store.listSites()).map((s) => s.id)).toEqual([OTHER, SITE]);
    expect(await store.listSites([SITE])).toEqual([
      { id: SITE, name: "B site", domain: "example.com" },
    ]);
    expect(await store.listSites([])).toEqual([]);
  });

  it("finds a user by email in any case", async () => {
    const { store } = setup;
    expect(await store.getUserByEmail(" Viewer@Example.com ")).toEqual({
      id: "u1",
      email: "viewer@example.com",
      role: "viewer",
      password_hash: "x",
    });
    expect(await store.getUserByEmail("nobody@example.com")).toBeNull();
  });

  it("returns the user of an unexpired session and deletes sessions", async () => {
    const { store, db } = setup;
    const now = Date.now();
    await store.createSession({
      id_hash: "old",
      user_id: "u1",
      expires_at: now - 1,
    });
    await store.createSession({
      id_hash: "live",
      user_id: "u1",
      expires_at: now + 60_000,
    });
    expect(await store.getSessionUser("live", now)).toEqual({
      id: "u1",
      email: "viewer@example.com",
      role: "viewer",
      expires_at: now + 60_000,
      site_ids: [SITE],
    });
    expect(await store.getSessionUser("live", now + 60_000)).toBeNull();
    // Creating a session removed the expired one
    const rows = await db.selectFrom("sessions").select("id_hash").execute();
    expect(rows).toEqual([{ id_hash: "live" }]);

    await store.renewSession("live", now + 120_000);
    expect(await store.getSessionUser("live", now + 60_000)).toMatchObject({
      expires_at: now + 120_000,
    });

    await store.deleteSession("live");
    expect(await store.getSessionUser("live", now)).toBeNull();
  });

  it("ends every session of an account", async () => {
    const { store } = setup;
    const expires_at = Date.now() + 60_000;
    await store.createSession({ id_hash: "a", user_id: "u1", expires_at });
    await store.createSession({ id_hash: "b", user_id: "u1", expires_at });
    await store.deleteUserSessions("u1");
    expect(await store.getSessionUser("a")).toBeNull();
    expect(await store.getSessionUser("b")).toBeNull();
  });

  it("counts failed sign-ins per key and forgets them", async () => {
    const { store } = setup;
    const now = Date.now();
    await store.recordLoginFailure(["email:x", "ip:y"], now - 2 * 86_400_000);
    await store.recordLoginFailure(["email:x", "ip:y"], now - 60_000);
    await store.recordLoginFailure(["email:x"], now);
    expect(
      await store.countLoginFailures(
        ["email:x", "ip:y", "ip:z"],
        now - 120_000,
      ),
    ).toEqual([2, 1, 0]);
    // Rows older than a day went with the last write
    expect(await store.countLoginFailures(["email:x"], 0)).toEqual([2]);

    await store.clearLoginFailures("email:x");
    expect(await store.countLoginFailures(["email:x", "ip:y"], 0)).toEqual([
      0, 1,
    ]);
  });
});

describe.each(setups)("admin on %s", (_flavor, create) => {
  let setup: Setup;

  beforeAll(async () => {
    setup = await create();
  });

  afterAll(async () => {
    await setup?.db.destroy();
  });

  it("manages sites, domains and secrets", async () => {
    const { store } = setup;
    await store.createSite({ id: "s1", name: "One", domain: "one.example" });
    await store.updateSite("s1", { name: "Uno", retention_days: 30 });
    await store.addDomain("s1", "uno.example");
    await store.addDomain("s1", "uno.example");
    await store.addSecret("s1", "a".repeat(64));
    let site = await store.getSite("s1");
    expect(site).toMatchObject({
      name: "Uno",
      retention_days: 30,
      domains: ["one.example", "uno.example"],
      secret_hashes: ["a".repeat(64)],
    });
    expect(await store.listSecrets("s1")).toEqual([
      { secret_hash: "a".repeat(64), created_at: expect.any(String) },
    ]);

    await store.removeDomain("s1", "uno.example");
    await store.removeSecret("s1", "a".repeat(64));
    site = await store.getSite("s1");
    expect(site?.domains).toEqual(["one.example"]);
    expect(site?.secret_hashes).toEqual([]);
  });

  it("manages links with codes unique across sites", async () => {
    const { store } = setup;
    await store.createSite({
      id: "s3",
      name: "Three",
      domain: "three.example",
    });
    await store.createLink({
      code: "go",
      site_id: "s3",
      url: "https://a.example/",
    });
    await expect(
      store.createLink({
        code: "go",
        site_id: "s3",
        url: "https://b.example/",
      }),
    ).rejects.toThrow();
    expect(await store.getLink("go")).toEqual({
      site_id: "s3",
      url: "https://a.example/",
    });
    expect(await store.listLinks("s3")).toEqual([
      expect.objectContaining({ code: "go", clicks: 0 }),
    ]);

    await store.deleteLink("other-site", "go");
    expect(await store.getLink("go")).not.toBeNull();
    await store.deleteLink("s3", "go");
    expect(await store.getLink("go")).toBeNull();
  });

  it("manages users, their sites and sessions", async () => {
    const { store, db } = setup;
    await store.createSite({ id: "s2", name: "Two", domain: "two.example" });
    await store.createUser({
      id: "u2",
      email: "Two@Example.com",
      role: "viewer",
      password_hash: "old",
    });
    await store.updateUser("u2", { site_ids: ["s2"] });
    await store.createSession({
      id_hash: "s",
      user_id: "u2",
      expires_at: Date.now() + 60_000,
    });
    expect(await store.listUsers()).toEqual([
      {
        id: "u2",
        email: "two@example.com",
        role: "viewer",
        site_ids: ["s2"],
        created_at: expect.any(String),
      },
    ]);

    // A new password ends the sessions
    await store.updateUser("u2", { password_hash: "new", role: "admin" });
    expect(await store.getSessionUser("s")).toBeNull();
    expect(await store.getUserByEmail("two@example.com")).toMatchObject({
      role: "admin",
      password_hash: "new",
    });

    // Deleting the site removes the assignment, deleting the user the account
    await store.deleteSite("s2");
    expect((await store.listUsers())[0].site_ids).toEqual([]);
    await store.deleteUser("u2");
    expect(await store.listUsers()).toEqual([]);
    expect(await db.selectFrom("user_sites").selectAll().execute()).toEqual([]);
  });
});
