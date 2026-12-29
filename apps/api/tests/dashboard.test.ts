import { siteRulePreset } from "@casoon/trackr-store";
import { d1Store } from "@casoon/trackr-store/d1";
import type { RenderChart } from "@trackr/shared/charts";
import type { Capabilities, DashboardReport } from "@trackr/shared/dashboard";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import {
  createUser,
  DEMO_SITE_ID,
  demoEnv,
  getTestDb,
  ORIGIN,
  session,
} from "./setup";

const DAY = 86_400_000;
const today = Math.floor(Date.now() / DAY) * DAY;
const base = today - 2 * DAY;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const render: RenderChart = (spec, { format }) =>
  format === "html"
    ? `<figure data-spec="${spec.type}"><svg></svg></figure>`
    : "<svg></svg>";

const get = (path: string, cookie = "") =>
  app.fetch(
    new Request(`${ORIGIN}${path}`, {
      headers: { Cookie: cookie },
    }),
    { ...demoEnv(), CHART_RENDERER: render },
  );

async function seed() {
  const store = d1Store(getTestDb());
  const preset = siteRulePreset("b2b-content");
  if (!preset) throw new Error("Missing site rules");
  await store.setSiteRules(DEMO_SITE_ID, preset);

  for (const day of [base, base + DAY]) {
    for (const [index, url] of [
      "/blog/article",
      "/services",
      "/kontakt/",
      "/kontakt/",
    ].entries()) {
      await store.insertEvent({
        site_id: DEMO_SITE_ID,
        type: index === 3 ? "event" : "pageview",
        name: index === 3 ? "form_submit" : undefined,
        url,
        session_id: "ai-visit",
        ts: day + index * 1000,
        host: index === 0 ? "insights.trackr.casoon.de" : "trackr.casoon.de",
        referrer: index === 0 ? "chatgpt.com" : undefined,
        props: { country: "DE" },
      });
    }
    await store.insertEvent({
      site_id: DEMO_SITE_ID,
      type: "pageview",
      url: "/services",
      ts: day,
      session_id: "shop-visit",
      host: "trackr.casoon.de",
      referrer: "google.de",
    });
    for (const [index, event_type] of (
      ["product_view", "add_to_cart", "checkout", "purchase"] as const
    ).entries()) {
      await store.insertEcommerceEvent({
        site_id: DEMO_SITE_ID,
        ts: day + (index + 1) * 500,
        session_id: "shop-visit",
        event_type,
        product_id: "widget",
        product_name: "Widget",
        product_category: "Demo",
        order_id: `order-${day}`,
        revenue: event_type === "purchase" ? 50 : undefined,
        coupon: "DEMO",
      });
    }
    await store.countBot({
      siteId: DEMO_SITE_ID,
      day: iso(day),
      category: "ai_crawler",
      name: "GPTBot",
      host: "trackr.casoon.de",
    });
  }
  await store.saveGscConfig({
    site_id: DEMO_SITE_ID,
    property_url: "sc-domain:trackr.casoon.de",
    credentials_enc: "fixture",
    enabled: 1,
    start_day: iso(base),
  });
  const lease = await store.claimGsc(DEMO_SITE_ID, Date.now());
  if (!lease) throw new Error("Missing Search Console lease");
  for (const day of [base, base + DAY]) {
    const total = { clicks: 12, impressions: 200, position_sum: 1600 };
    await store.publishGscDay(lease, {
      day: iso(day),
      total,
      queries: [
        {
          ...total,
          clicks: 1,
          query: "Leitfaden | <analytics>",
          query_type: "informational",
          country: "deu",
          device: "DESKTOP",
        },
        {
          ...total,
          query: "Trackr Analytics",
          query_type: "brand",
          country: "deu",
          device: "DESKTOP",
        },
      ],
      pages: [
        {
          ...total,
          page: "https://trackr.casoon.de/",
          host: "trackr.casoon.de",
        },
      ],
    });
  }
  await store.finishGsc(lease, null);
  return store;
}

describe("Adaptive dashboard", () => {
  it("offers only enabled views and exposes all reports to the authorised site account", async () => {
    const store = await seed();
    await store.close();
    await createUser("dashboard@example.com", "admin");
    const cookie = await session("dashboard@example.com");
    const range = `from=${iso(base)}&to=${iso(base + DAY)}&compare=previous`;
    const capsUrl = `/sites/${DEMO_SITE_ID}/capabilities?${range}`;
    const publicCaps = (await (await get(capsUrl)).json()) as Capabilities;
    expect(publicCaps.capabilities).toMatchObject({
      multiHost: true,
      contentGroups: true,
      intentScoring: true,
      keyEvents: true,
      funnels: true,
      ecommerce: true,
      searchConsole: false,
      aiTraffic: true,
    });
    expect(publicCaps.views).toHaveLength(9);
    expect(
      ((await (await get(capsUrl, cookie)).json()) as Capabilities).views,
    ).toHaveLength(10);
    const reportUrl = `/dashboard/${DEMO_SITE_ID}`;
    expect((await get(`${reportUrl}/seo?${range}`)).status).toBe(404);
    expect((await get("/sites/no-site/capabilities")).status).toBe(404);
    const insights = await get(`/insights/${DEMO_SITE_ID}?${range}`, cookie);
    expect(insights.headers.get("Vary")).toBe("Cookie");
    expect((await insights.json()) as DashboardReport).toMatchObject({
      view: "insights",
      blocks: expect.arrayContaining([
        expect.objectContaining({
          kind: "note",
          title: "KI-Sichtbarkeit",
          recommendation: expect.objectContaining({ priority: "low" }),
        }),
        expect.objectContaining({
          kind: "note",
          title: "Suchanfragen mit Potenzial",
          recommendation: expect.objectContaining({ priority: "high" }),
        }),
      ]),
    });

    for (const [view, block] of [
      ["overview", "traffic"],
      ["content", "landing-pages"],
      ["topics", "topic-trend"],
      ["conversions", "funnel-lead"],
      ["sources", "host-flow"],
      ["ecommerce", "products"],
      ["seo", "search-position"],
      ["quality", "bot-trend"],
      ["growth", "long-revenue"],
      ["insights", "quick-wins"],
    ]) {
      const response = await get(`${reportUrl}/${view}?${range}`, cookie);
      expect(response.status, view).toBe(200);
      const data = (await response.json()) as DashboardReport;
      expect(
        data.blocks.some((b) => "id" in b && b.id === block),
        view,
      ).toBe(true);
    }
    const filtered = (await (
      await get(
        `${reportUrl}/sources?${range}&host=insights.trackr.casoon.de&contentGroup=Articles&source=${encodeURIComponent("AI Search & Assistants")}`,
      )
    ).json()) as DashboardReport;
    const sources = filtered.blocks.find(
      (b) => b.kind === "table" && b.id === "source-table",
    );
    expect(sources).toMatchObject({
      rows: [{ cells: ["KI-Suche & Assistenten", 2, 100, 0, 30, 2] }],
    });
    const markdownUrl = `${reportUrl}/insights?${range}&format=markdown`;
    const privateExport = await get(markdownUrl, cookie);
    expect(privateExport.headers.get("content-type")).toContain(
      "text/markdown",
    );
    expect(privateExport.headers.get("content-disposition")).toContain(".md");
    expect(privateExport.headers.get("cache-control")).toBe(
      "private, no-store",
    );
    const markdown = await privateExport.text();
    expect(markdown).toContain("**Empfehlung**");
    expect(markdown).toContain(String.raw`Leitfaden \| \<analytics\>`);
    expect(markdown).not.toContain("Trackr Analytics");
    expect(await (await get(markdownUrl)).text()).not.toContain("Leitfaden");
    expect(
      (await get(`${reportUrl}/seo?${range}&format=markdown`)).status,
    ).toBe(404);
    const chartExport = await get(
      `${reportUrl}/overview?${range}&format=markdown`,
    );
    expect(await chartExport.text()).toContain("| Tag | Besucher | Sitzungen");
    const spec = await get(
      `/charts/${DEMO_SITE_ID}/host-flow?${range}&view=sources&format=spec`,
    );
    expect(await spec.json()).toMatchObject({ type: "sankey" });
    const html = await get(`/charts/${DEMO_SITE_ID}/traffic?${range}`);
    expect(await html.text()).toContain('data-spec="time"');
    // Walks every report on the local D1: usually 4–8 s, up to 15 s under load.
  }, 60_000);

  it("draws the source trend of a site with a single traffic source", async () => {
    const store = d1Store(getTestDb());
    await store.insertEvent({
      site_id: DEMO_SITE_ID,
      type: "pageview",
      url: "/",
      ts: base,
      session_id: "only-visit",
      host: "trackr.casoon.de",
      referrer: "google.de",
    });
    await store.close();
    const spec = await get(
      `/charts/${DEMO_SITE_ID}/source-trend?from=${iso(base)}&to=${iso(base + DAY)}&view=sources&format=spec`,
    );
    const { panes } = (await spec.json()) as {
      panes: { stack?: string; layers: unknown[] }[];
    };
    expect(panes[0].layers).toHaveLength(1);
    // The renderer stops with an error when a single layer is to be stacked
    expect(panes[0].stack).toBeUndefined();
  });

  it("retains the same intersected dimensions after raw events have expired", async () => {
    const store = await seed();
    try {
      const range = { from: base, to: base + 2 * DAY - 1 };
      const filters = { host: "insights.trackr.casoon.de", group: "Articles" };
      const raw = await store.dashboardFacts(
        DEMO_SITE_ID,
        range,
        filters,
        today,
        true,
      );
      expect(
        raw.rows
          .filter((row) => row.kind === "session")
          .reduce((sum, row) => sum + row.sessions, 0),
      ).toBe(2);
      expect(raw.rows.some((row) => row.kind === "funnel")).toBe(true);
      await store.maintain(today + 62 * DAY);
      const daily = await store.dashboardFacts(
        DEMO_SITE_ID,
        range,
        filters,
        today + 62 * DAY,
        true,
      );
      expect(daily.rows).toHaveLength(raw.rows.length);
      expect(daily.rows).toEqual(expect.arrayContaining(raw.rows));
      expect(daily.coverage.sort()).toEqual([iso(base), iso(base + DAY)]);
    } finally {
      await store.close();
    }
  });
});
