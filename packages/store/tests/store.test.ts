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

  const pv = (
    url: string,
    ts: number,
    props: Record<string, unknown> = {},
    referrer?: string,
  ) =>
    store.insertEvent({
      site_id: SITE,
      type: "pageview",
      url,
      ts,
      props,
      referrer,
    });

  // Visit A (ts DAY1): / → /pricing, from a search engine, campaign, Germany, desktop
  await pv(
    "/",
    DAY1,
    {
      country: "DE",
      device: { type: "desktop", browser: "Firefox", os: "Linux" },
      utm: { source: "newsletter", medium: "email", campaign: "nov" },
      engagement_seconds: 30,
      scroll_depth: 80,
    },
    "google.com",
  );
  await pv(
    "/pricing",
    DAY1,
    { country: "DE", engagement_seconds: 11.7, scroll_depth: 40 },
    "google.com",
  );
  // Visit B (DAY1 + 1 s): one page, mobile
  await pv("/", DAY1 + 1000, {
    country: "AT",
    device: { type: "mobile", browser: "Safari", os: "iOS" },
  });
  // Visit C (DAY2): one page, live (within five minutes of NOW)
  await pv("/blog", DAY2 + 30_000, {
    device: { type: "desktop", browser: "Chrome", os: "macOS" },
  });
  // Custom event and a link click
  await store.insertEvent({
    site_id: SITE,
    type: "event",
    name: "signup",
    url: "/pricing",
    ts: DAY1 + 2000,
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
  await sql`DROP TABLE IF EXISTS ecommerce_events, links, events, site_domains, sites, salts, trackr_migrations`.execute(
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
    link: await store.getLink("abc", SITE),
    otherSiteLink: await store.getLink("abc", OTHER),
    links: (await store.listLinks(SITE)).map(({ created_at, ...rest }) => ({
      ...rest,
      hasCreatedAt: created_at.length > 0,
    })),
    stats: await store.stats(SITE, RANGE, NOW),
    behavior: await store.behavior(SITE, RANGE),
    ecommerce: await store.ecommerce(SITE, RANGE),
  };
}

const setups: Array<[Flavor, () => Promise<Setup>]> = [["sqlite", sqliteSetup]];
if (PG_URL) setups.push(["postgres", () => postgresSetup(PG_URL)]);

const results = new Map<Flavor, Results>();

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
      created_at: 24,
    });
    expect(r.missingSite).toBeNull();
    expect(r.link).toEqual({ site_id: SITE, url: "https://example.com/x" });
    expect(r.otherSiteLink).toBeNull();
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
    expect(r.stats.overview).toEqual({
      visitors: 4,
      pageviews: 6,
      bounce_rate: 100,
      avg_duration: 21,
      live: 1,
    });
    expect(r.stats.timeseries).toEqual([
      { date: "2026-11-01", visitors: 3, pageviews: 4 },
      { date: "2026-11-02", visitors: 1, pageviews: 2 },
    ]);
  });

  it("breaks pageviews down", () => {
    expect(r.stats.top_pages[0]).toEqual({
      url: "/",
      visitors: 2,
      pageviews: 2,
      avg_duration: 30,
    });
    expect(r.stats.countries).toEqual(
      expect.arrayContaining([
        { country: "DE", visitors: 1 },
        { country: "AT", visitors: 1 },
      ]),
    );
    expect(r.stats.devices).toEqual(
      expect.arrayContaining([
        { device: "desktop", visitors: 2 },
        { device: "mobile", visitors: 1 },
      ]),
    );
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
    expect(r.behavior.entry_pages[0]).toEqual({
      url: "/",
      entries: 2,
      entry_rate: 66.7,
    });
    expect(r.behavior.engagement).toEqual({
      avg_scroll_depth: 60,
      avg_engagement_time: 0,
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
      total_revenue: 25,
      avg_order_value: 25,
      abandoned_carts: 1,
    });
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
