import { createSecret, hashSecret } from "@casoon/trackr/server";
import { describe, expect, it, vi } from "vitest";
import app from "../src/index";
import { createOtherSite, DEMO_SITE_ID, demoEnv, getTestDb } from "./setup";

const DAY = 24 * 60 * 60 * 1000;
// 2026-10-01T12:00:00Z
const T0 = Date.UTC(2026, 9, 1, 12);

function get(path: string) {
  return app.fetch(new Request(`http://localhost${path}`), demoEnv());
}

function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.fetch(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://trackr.casoon.de",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    demoEnv(),
  );
}

async function pageview(
  url: string,
  ts: number,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  // /collect accepts only timestamps of the last 24 hours: send each event "at" its ts.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ts);
  try {
    const res = await post(
      "/collect",
      { siteId: DEMO_SITE_ID, type: "pageview", url, ts, ...extra },
      headers,
    );
    expect(res.status).toBe(200);
  } finally {
    vi.useRealTimers();
  }
}

const range = `?from=${T0 - DAY}&to=${T0 + 2 * DAY}`;

/** A request "at" `ts`: salts and retention follow the request's day. */
async function at<T>(ts: number, request: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ts);
  try {
    return await request();
  } finally {
    vi.useRealTimers();
  }
}

function getAt(ts: number, path: string) {
  return at(ts, () => get(path));
}

describe("Analytics reads on D1", () => {
  it("GET /stats aggregates pageviews, JSON props and days", async () => {
    const chrome = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120",
      "CF-IPCountry": "DE",
    };
    await pageview(
      "https://trackr.casoon.de/",
      T0,
      {
        referrer: "https://github.com/",
        utm: { source: "github", medium: "readme", campaign: "launch" },
      },
      chrome,
    );
    // Visible seconds, sent by the client when a page is hidden
    await pageview(
      "https://trackr.casoon.de/",
      T0 + 500,
      { type: "engagement", props: { seconds: 30 } },
      chrome,
    );
    await pageview(
      "https://docs.trackr.casoon.de/docs",
      T0 + 1000,
      { referrer: "trackr.casoon.de" },
      { ...chrome, Origin: "https://docs.trackr.casoon.de" },
    );
    await pageview(
      "https://trackr.casoon.de/docs",
      T0 + 1500,
      { type: "engagement", props: { seconds: 10 } },
      chrome,
    );
    await pageview(
      "https://trackr.casoon.de/",
      T0 + DAY,
      {},
      {
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1",
      },
    );

    const res = await getAt(T0 + 2 * DAY, `/stats/${DEMO_SITE_ID}${range}`);
    expect(res.status).toBe(200);
    const body = await res.json();

    // The first two pageviews share a daily session ID: one visitor, one session of
    // two pages and 40 seconds (engaged). The third is on the next day (new salt): a
    // second visitor, a bounce.
    expect(body.overview).toEqual({
      visitors: 2,
      sessions: 2,
      pageviews: 3,
      events: 0,
      engagement_rate: 50,
      bounce_rate: 50,
      avg_duration: 20,
      live: 0,
      imported_days: 0,
      gpc_views: 0,
    });
    expect(body.timeseries).toEqual([
      { date: "2026-10-01", visitors: 1, pageviews: 2, source: "trackr" },
      { date: "2026-10-02", visitors: 1, pageviews: 1, source: "trackr" },
    ]);
    expect(body.top_pages[0]).toEqual({
      url: "/",
      visitors: 2,
      pageviews: 2,
      avg_duration: 15,
    });
    expect(body.detailed_sources).toEqual([
      { source: "Direct", sessions: 1, engaged_sessions: 0 },
      { source: "GitHub", sessions: 1, engaged_sessions: 1 },
    ]);
    expect(body.landing_pages).toEqual([
      { host: "trackr.casoon.de", url: "/", sessions: 2 },
    ]);
    expect(body.host_transitions).toEqual([
      {
        from_host: "trackr.casoon.de",
        to_host: "docs.trackr.casoon.de",
        transitions: 1,
      },
    ]);
    const partial = await (
      await getAt(
        T0 + 2 * DAY,
        `/stats/${DEMO_SITE_ID}?from=${T0 + 1000}&to=${T0 + 1500}`,
      )
    ).json();
    expect(partial.landing_pages).toEqual([]);
    expect(partial.host_transitions).toEqual(body.host_transitions);
    // The referrer is sent as a URL here; the client sends the host
    expect(body.channels).toEqual([
      { channel: "Direct", sessions: 1, engaged_sessions: 0, visitors: 1 },
      { channel: "Unassigned", sessions: 1, engaged_sessions: 1, visitors: 1 },
    ]);
    expect(body.countries).toEqual([{ country: "DE", visitors: 1 }]);
    expect(body.devices).toEqual([
      { device: "desktop", visitors: 1 },
      { device: "mobile", visitors: 1 },
    ]);
    expect(
      body.browsers.map((b: { browser: string }) => b.browser).sort(),
    ).toEqual(["Chrome", "Safari"]);
    expect(body.os.map((o: { os: string }) => o.os).sort()).toEqual([
      "Windows",
      "iOS",
    ]);
    expect(body.sources).toContainEqual({
      source: "https://github.com/",
      visitors: 1,
    });
    expect(body.sources).toContainEqual({ source: "direct", visitors: 1 });
    expect(body.sources).not.toContainEqual({
      source: "trackr.casoon.de",
      visitors: 1,
    });
    expect(body.utm_campaigns).toEqual([
      {
        source: "github",
        medium: "readme",
        campaign: "launch",
        visitors: 1,
        pageviews: 1,
      },
    ]);
  });

  it("GET /stats counts an explicit AI source on the session landing page", async () => {
    await pageview("/", T0, { utm: { source: "chatgpt.com" } });
    await pageview("/second", T0 + 1000, { referrer: "google.de" });
    const res = await getAt(T0 + 2000, `/stats/${DEMO_SITE_ID}${range}`);
    expect(res.status).toBe(200);
    expect((await res.json()).detailed_sources).toEqual([
      { source: "AI Search & Assistants", sessions: 1, engaged_sessions: 1 },
    ]);
  });

  it("compares stats and behavior by aligned weekday and row identity", async () => {
    await pageview("/", T0 - 7 * DAY);
    await pageview("/", T0);
    await pageview("/", T0 + 1000, {}, { "CF-Connecting-IP": "203.0.113.1" });
    await pageview("/new", T0 + 1500);
    const url = (route: string, compare: string) =>
      `/${route}/${DEMO_SITE_ID}?from=${T0}&to=${T0 + 2000}&compare=${compare}`;
    const request = (route: string, compare: string) =>
      getAt(T0 + 2000, url(route, compare));

    const stats = await (await request("stats", "previous")).json();
    expect(stats.comparison).toMatchObject({
      from: T0 - 7 * DAY,
      to: T0 + 2000 - 7 * DAY,
    });
    expect(stats.overview.prev).toMatchObject({ pageviews: 1, sessions: 1 });
    expect(stats.overview.prev).not.toHaveProperty("live");
    expect(stats.overview.delta_pct).toMatchObject({
      pageviews: 200,
      events: null,
    });
    expect(stats.timeseries[0]).toMatchObject({
      prev: { pageviews: 1 },
      delta_pct: { pageviews: 200 },
    });
    expect(stats.top_pages).toContainEqual(
      expect.objectContaining({
        url: "/new",
        prev: expect.objectContaining({ pageviews: null }),
      }),
    );
    const annualStats = await (await request("stats", "year")).json();
    expect(annualStats.comparison.from).toBe(T0 - 364 * DAY);
    expect(annualStats.overview.delta_pct.pageviews).toBeNull();

    const behavior = await (await request("behavior", "previous")).json();
    expect(behavior.comparison.available).toBe(true);
    expect(behavior.entry_pages[0]).toMatchObject({
      url: "/",
      entries: 2,
      prev: { entries: 1 },
      delta_pct: { entries: 100 },
    });
    const annualBehavior = await (await request("behavior", "year")).json();
    expect(annualBehavior.comparison).toMatchObject({
      from: T0 - 364 * DAY,
      available: false,
    });
    expect(await (await request("stats", "none")).json()).not.toHaveProperty(
      "comparison",
    );
  });

  it("reports daily quality and bot counters after raw events expire", async () => {
    await pageview(
      "/",
      T0,
      { referrer: "news.example.org" },
      { "CF-IPCountry": "DE" },
    );
    await pageview(
      "/docs",
      T0 + 1000,
      {},
      {
        "CF-Connecting-IP": "203.0.113.1",
        Origin: "https://docs.trackr.casoon.de",
      },
    );
    await pageview(
      "/docs",
      T0 + 2000,
      { type: "engagement", props: { seconds: 22 } },
      {
        "CF-Connecting-IP": "203.0.113.1",
        Origin: "https://docs.trackr.casoon.de",
      },
    );

    const bot = {
      "User-Agent": "Mozilla/5.0 (compatible; GPTBot/9.9; private input)",
    };
    const payload = {
      siteId: DEMO_SITE_ID,
      type: "pageview",
      url: "/",
      ts: T0,
    };
    await at(T0, async () => {
      expect((await post("/collect", payload, bot)).status).toBe(200);
      expect((await post("/collect", payload, bot)).status).toBe(200);
      expect(
        (await post("/collect", payload, { ...bot, "Sec-GPC": "1" })).status,
      ).toBe(200);
      expect(
        (
          await post("/collect", payload, {
            ...bot,
            Origin: "https://foreign.example",
          })
        ).status,
      ).toBe(403);
    });
    const path = `/quality/${DEMO_SITE_ID}?from=${T0 - 1}&to=${T0 + 3000}`;
    const response = await getAt(T0 + 3000, path);
    expect(response.status).toBe(200);
    const raw = await response.json();
    expect(raw.overview).toMatchObject({
      sessions: 2,
      pageviews: 2,
      non_engaged_sessions: 1,
      single_page_zero_seconds: 1,
      bounce_rate: 50,
      views_per_session: 1,
      avg_session_duration: 11,
      bot_hits: 2,
    });
    expect(raw.breakdown).toContainEqual(
      expect.objectContaining({
        day: "2026-10-01",
        host: "trackr.casoon.de",
        country: "DE",
        referrer: "news.example.org",
        non_engaged_sessions: 1,
        single_page_zero_seconds: 1,
      }),
    );
    expect(raw.bots).toEqual([
      {
        day: "2026-10-01",
        host: "trackr.casoon.de",
        bot_category: "ai_crawler",
        bot_name: "GPTBot",
        hits: 2,
      },
    ]);
    const later = T0 + 61 * DAY;
    await app.scheduled(
      { scheduledTime: later } as ScheduledController,
      demoEnv(),
    );
    const rolledUp = await (await getAt(later, path)).json();
    expect(rolledUp.overview).toEqual(raw.overview);
    expect(rolledUp.timeseries).toEqual(raw.timeseries);
    expect(rolledUp.breakdown).toEqual(expect.arrayContaining(raw.breakdown));
    expect(rolledUp.bots).toEqual(raw.bots);
  });

  it("GET /stats counts live visitors of the last five minutes", async () => {
    await pageview("https://trackr.casoon.de/", Date.now());
    const body = await (await get(`/stats/${DEMO_SITE_ID}`)).json();
    expect(body.overview.live).toBe(1);
  });

  it("GET /behavior returns entry/exit pages, flow and engagement", async () => {
    // Sessions: one visitor's pageviews with gaps of at most 30 minutes
    const db = getTestDb();
    const insert = (
      type: string,
      url: string,
      ts: number,
      props: object,
      session: string,
    ) =>
      db
        .prepare(
          "INSERT INTO events (site_id, type, url, props, ts, session_id) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(DEMO_SITE_ID, type, url, JSON.stringify(props), ts, session);
    await db.batch([
      insert("pageview", "/", T0, { scroll_depth: 80 }, "a"),
      insert("engagement", "/", T0 + 30_000, { seconds: 40 }, "a"),
      insert("pageview", "/docs", T0 + 60_000, { scroll_depth: 50 }, "a"),
      insert("engagement", "/docs", T0 + 80_000, { seconds: 20 }, "a"),
      insert("pageview", "/", T0 + 1, {}, "b"),
    ]);

    const res = await get(`/behavior/${DEMO_SITE_ID}${range}`);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.entry_pages).toEqual([
      { url: "/", entries: 2, entry_rate: 100 },
    ]);
    expect(body.exit_pages).toContainEqual({
      url: "/docs",
      exits: 1,
      exit_rate: 50,
    });
    expect(body.page_flow).toEqual([{ from: "/", to: "/docs", count: 1 }]);
    // Seconds per session: (60 + 0) / 2
    expect(body.engagement).toEqual({
      avg_scroll_depth: 65,
      avg_engagement_time: 30,
      deep_scrolls: 1,
    });
    expect(body.custom_events).toEqual([]);
    expect(body.bounce_rates).toEqual([]);
  });

  it("POST /ecommerce/track stores events and GET /ecommerce aggregates them", async () => {
    const track = (e: Record<string, unknown>) =>
      at(T0, () => post("/ecommerce/track", { siteId: DEMO_SITE_ID, ...e }));
    for (const e of [
      {
        event_type: "product_view",
        product_id: "p1",
        product_name: "Mug",
        product_category: "Merch",
        product_price: 12.5,
        ts: T0,
      },
      {
        event_type: "product_view",
        product_id: "p1",
        product_name: "Mug",
        product_category: "Merch",
        product_price: 12.5,
        ts: T0 + 1,
      },
      {
        event_type: "add_to_cart",
        product_id: "p1",
        product_name: "Mug",
        product_category: "Merch",
        product_price: 12.5,
        order_id: "o1",
        ts: T0 + 2,
      },
      {
        event_type: "add_to_cart",
        product_id: "p1",
        product_name: "Mug",
        product_category: "Merch",
        product_price: 12.5,
        order_id: "o2",
        ts: T0 + 3,
      },
      { event_type: "checkout", order_id: "o1", ts: T0 + 4 },
      {
        event_type: "purchase",
        product_id: "p1",
        product_name: "Mug",
        product_category: "Merch",
        product_price: 12.5,
        order_id: "o1",
        revenue: 25,
        props: { coupon: "x" },
        ts: T0 + 5,
      },
    ]) {
      expect((await track(e)).status).toBe(200);
    }

    const res = await getAt(T0 + DAY, `/ecommerce/${DEMO_SITE_ID}${range}`);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.overview).toEqual({
      products_viewed: 1,
      total_views: 2,
      add_to_carts: 2,
      checkouts: 1,
      orders: 1,
      units: 1,
      total_revenue: 25,
      discount: 0,
      avg_order_value: 25,
      abandoned_carts: 1,
    });
    expect(body.funnel).toEqual({
      product_views: 2,
      add_to_carts: 2,
      checkouts: 1,
      purchases: 1,
      view_to_cart: "100.0",
      cart_to_checkout: "50.0",
      checkout_to_purchase: "100.0",
    });
    expect(body.top_products).toEqual([
      {
        product_id: "p1",
        product_name: "Mug",
        category: "Merch",
        views: 2,
        add_to_carts: 2,
        purchases: 1,
        units: 1,
        revenue: 25,
        avg_price: 12.5,
        conversion_rate: "50.0",
      },
    ]);
    expect(body.revenue_timeseries).toEqual([
      { date: "2026-10-01", orders: 1, revenue: 25 },
    ]);
    expect(body.categories).toEqual([
      { category: "Merch", views: 2, purchases: 1, revenue: 25 },
    ]);
  });

  it("GET /l/:code records a click that GET /links counts", async () => {
    await getTestDb()
      .prepare(
        "INSERT INTO links (code, site_id, url) VALUES ('gh', ?, 'https://github.com/casoon/trackr')",
      )
      .bind(DEMO_SITE_ID)
      .run();
    expect((await get("/l/gh")).status).toBe(302);
    expect((await get("/l/gh")).status).toBe(302);

    const links = await (await get(`/links/${DEMO_SITE_ID}`)).json();
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      code: "gh",
      url: "https://github.com/casoon/trackr",
      clicks: 2,
    });
    expect(links[0].created_at).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
  });

  it("GET /pixel.gif records a pageview", async () => {
    const res = await get(
      `/pixel.gif?siteId=${DEMO_SITE_ID}&url=${encodeURIComponent("https://trackr.casoon.de/newsletter")}`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/gif");
    const row = await getTestDb()
      .prepare(
        "SELECT url, json_extract(props, '$.pixel') as pixel FROM events",
      )
      .first<{ url: string; pixel: number }>();
    expect(row).toEqual({
      url: "/newsletter",
      pixel: 1,
    });
  });

  it("POST /ecommerce/track accepts a site's own domains or its secret only", async () => {
    const other = await createOtherSite("shop.example.com");
    const secret = createSecret();
    await getTestDb()
      .prepare(
        "INSERT INTO site_secrets (site_id, secret_hash, created_at) VALUES (?, ?, ?)",
      )
      .bind(other.id, await hashSecret(secret), new Date().toISOString())
      .run();
    const event = { siteId: other.id, event_type: "purchase", ts: Date.now() };

    // The demo site's origin (set by post()) is not a domain of this site
    expect((await post("/ecommerce/track", event)).status).toBe(403);
    expect(
      (
        await post("/ecommerce/track", event, {
          Origin: "https://www.shop.example.com",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post("/ecommerce/track", event, {
          Authorization: `Bearer ${createSecret()}`,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await post("/ecommerce/track", event, {
          Authorization: `Bearer ${secret}`,
        })
      ).status,
    ).toBe(200);
    expect(
      (await post("/ecommerce/track", { ...event, event_type: "refund" }))
        .status,
    ).toBe(400);

    const row = await getTestDb()
      .prepare("SELECT COUNT(*) AS n FROM ecommerce_events WHERE site_id = ?")
      .bind(other.id)
      .first<{ n: number }>();
    expect(row?.n).toBe(2);
  });

  it("POST /ecommerce/track refuses values that would falsify the totals", async () => {
    const send = (extra: Record<string, unknown>) =>
      at(T0, () =>
        post("/ecommerce/track", {
          siteId: DEMO_SITE_ID,
          event_type: "purchase",
          revenue: 10,
          ts: T0,
          ...extra,
        }),
      );
    for (const [field, value] of [
      ["revenue", "abc"],
      ["revenue", -500],
      ["revenue", 1e12],
      ["revenue", [5]],
      ["product_price", -1],
      ["cart_value", true],
      ["discount", 1e12],
      ["quantity", 1.5],
      ["quantity", -1],
      ["currency", "EURO"],
      ["currency", 978],
      ["order_id", "x".repeat(256)],
      ["product_id", {}],
      ["props", { nested: { email: "jane@example.com" } }],
      ["ts", T0 + 400 * DAY],
      ["ts", T0 - 2 * DAY],
    ] as const) {
      const res = await send({ [field]: value });
      expect(res.status, `${field}: ${value}`).toBe(400);
      const { details } = await res.json();
      expect(details[0].field).toMatch(new RegExp(`^${field}`));
    }
    const rows = await getTestDb()
      .prepare("SELECT COUNT(*) AS n FROM ecommerce_events")
      .first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("POST /ecommerce/track takes amounts as strings and cleans the rest", async () => {
    const res = await at(T0, () =>
      post("/ecommerce/track", {
        siteId: DEMO_SITE_ID,
        event_type: "purchase",
        order_id: 1042,
        revenue: "59.90",
        currency: "eur",
        quantity: "2",
        discount: -5,
        product_id: null,
        product_name: "",
        utm: { source: "news", campaign: "jane@example.com" },
        props: { email: "jane@example.com", note: "for jane@example.com" },
        unknown: "ignored",
        ts: T0,
      }),
    );
    expect(res.status).toBe(200);
    const row = await getTestDb()
      .prepare(
        "SELECT order_id, revenue, currency, quantity, discount, product_id, product_name, source, props FROM ecommerce_events",
      )
      .first();
    expect(row).toEqual({
      order_id: "1042",
      revenue: 59.9,
      currency: "EUR",
      quantity: 2,
      discount: null,
      product_id: null,
      product_name: null,
      source: "\tnews\t\t[redacted]",
      props: JSON.stringify({ email: "[redacted]", note: "for [redacted]" }),
    });
  });

  it("attributes orders to the visit or the shop's UTM and compares periods", async () => {
    const secret = createSecret();
    await getTestDb()
      .prepare(
        "INSERT INTO site_secrets (site_id, secret_hash, created_at) VALUES (?, ?, ?)",
      )
      .bind(DEMO_SITE_ID, await hashSecret(secret), new Date().toISOString())
      .run();
    const browser = {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Firefox/130.0",
      "CF-Connecting-IP": "203.0.113.7",
    };
    const purchase = (
      ts: number,
      revenue: number,
      extra: Record<string, unknown> = {},
      headers: Record<string, string> = {},
    ) =>
      at(ts, () =>
        post(
          "/ecommerce/track",
          {
            siteId: DEMO_SITE_ID,
            event_type: "purchase",
            order_id: `o${ts}`,
            revenue,
            ts,
            ...extra,
          },
          headers,
        ),
      );

    // A visit from the newsletter, and its order a minute later from the same browser
    await pageview(
      "/",
      T0,
      { utm: { source: "newsletter", medium: "email", campaign: "oct" } },
      browser,
    );
    expect(
      (await purchase(T0 + 60_000, 30, { coupon: " OCT5 " }, browser)).status,
    ).toBe(200);
    // Another browser without a visit: unattributed
    expect(
      (
        await purchase(
          T0 + 120_000,
          20,
          {},
          {
            ...browser,
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/120",
          },
        )
      ).status,
    ).toBe(200);
    // The shop's server with its own UTM parameters
    expect(
      (
        await purchase(
          T0 + 180_000,
          15,
          { utm: { source: "google", medium: "cpc", campaign: "brand" } },
          { Authorization: `Bearer ${secret}` },
        )
      ).status,
    ).toBe(200);
    // One week earlier, for the comparison
    expect((await purchase(T0 - 7 * DAY, 10)).status).toBe(200);

    const body = await (
      await getAt(
        T0 + DAY,
        `/ecommerce/${DEMO_SITE_ID}?from=${T0 - DAY}&to=${T0 + DAY}&compare=previous`,
      )
    ).json();
    expect(body.channels).toEqual([
      {
        channel: "Email",
        sessions: 1,
        orders: 1,
        revenue: 30,
        conversion_rate: 100,
      },
      {
        channel: "Unattributed",
        sessions: 0,
        orders: 1,
        revenue: 20,
        conversion_rate: null,
      },
      {
        channel: "Paid Search",
        sessions: 0,
        orders: 1,
        revenue: 15,
        conversion_rate: null,
      },
    ]);
    expect(body.campaigns).toEqual([
      {
        source: "newsletter",
        medium: "email",
        campaign: "oct",
        sessions: 1,
        orders: 1,
        revenue: 30,
        conversion_rate: 100,
        cost: 0,
        roas: null,
        cost_per_order: null,
      },
      {
        source: "google",
        medium: "cpc",
        campaign: "brand",
        sessions: 0,
        orders: 1,
        revenue: 15,
        conversion_rate: null,
        cost: 0,
        roas: null,
        cost_per_order: null,
      },
    ]);
    expect(body.coupons).toEqual([
      {
        code: "OCT5",
        orders: 1,
        revenue: 30,
        discount: 0,
        avg_order_value: 30,
      },
    ]);
    expect(body.overview).toMatchObject({ orders: 3, total_revenue: 65 });
    // Two days and a millisecond: compared with the same days one week earlier
    expect(body.comparison).toMatchObject({
      from: T0 - 8 * DAY,
      to: T0 - 6 * DAY,
      overview: { orders: 1, total_revenue: 10 },
    });
  });

  it("counts visitors with Global Privacy Control without an identifier", async () => {
    const gpc = { "Sec-GPC": "1", "User-Agent": "Mozilla/5.0 Firefox/130.0" };
    await pageview("/guide?utm_source=x&email=a@b.de", T0, {}, gpc);
    await pageview("/guide", T0 + 1000, {}, gpc);
    await pageview("/other", T0 + 2000);

    const db = getTestDb();
    // No row per visit for the GPC visitors, only the day's counters
    const events = await db
      .prepare("SELECT url, session_id FROM events ORDER BY ts")
      .all<{ url: string; session_id: string | null }>();
    expect(events.results.map((e) => e.url)).toEqual(["/other"]);
    const counters = await db
      .prepare(
        "SELECT dimension, value, pageviews, visitors, sessions FROM daily_stats WHERE source = 'gpc' ORDER BY dimension",
      )
      .all();
    expect(counters.results).toEqual([
      {
        dimension: "page",
        value: "/guide",
        pageviews: 2,
        visitors: 0,
        sessions: 0,
      },
      { dimension: "total", value: "", pageviews: 2, visitors: 0, sessions: 0 },
    ]);

    const stats = await (
      await getAt(T0 + 5000, `/stats/${DEMO_SITE_ID}${range}`)
    ).json();
    expect(stats.overview).toMatchObject({
      pageviews: 3,
      visitors: 1,
      gpc_views: 2,
    });
    expect(stats.top_pages.map((p: { url: string }) => p.url).sort()).toEqual([
      "/guide",
      "/other",
    ]);
  });

  it("keeps only sums of GPC orders and drops everything in drop mode", async () => {
    const gpc = {
      "Sec-GPC": "1",
      "User-Agent": "Mozilla/5.0 Firefox/130.0",
      "CF-Connecting-IP": "203.0.113.9",
    };
    const body = (id: string) => ({
      siteId: DEMO_SITE_ID,
      event_type: "purchase",
      order_id: id,
      revenue: 40,
      ts: T0,
    });
    // The visit is dropped, so the order has no source; its order ID is not stored
    expect(
      (await at(T0, () => post("/ecommerce/track", body("g1"), gpc))).status,
    ).toBe(200);
    const row = await getTestDb()
      .prepare("SELECT order_id, source, revenue FROM ecommerce_events")
      .first();
    expect(row).toEqual({ order_id: null, source: null, revenue: 40 });

    const drop = await at(T0, () =>
      app.fetch(
        new Request("http://localhost/ecommerce/track", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://trackr.casoon.de",
            ...gpc,
          },
          body: JSON.stringify(body("g2")),
        }),
        { ...demoEnv(), TRACKR_GPC: "drop" },
      ),
    );
    expect(drop.status).toBe(200);
    const n = await getTestDb()
      .prepare("SELECT COUNT(*) AS n FROM ecommerce_events")
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});
