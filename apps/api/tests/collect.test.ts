import { describe, expect, it } from "vitest";
import app from "../src/index";
import { createDemoSite, createOtherSite, demoEnv, getTestDb } from "./setup";

function collect(
  body: unknown,
  headers: Record<string, string> = {},
  env: Record<string, unknown> = demoEnv(),
) {
  return app.fetch(
    new Request("http://localhost/collect", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    env,
  );
}

async function getStoredEvent(siteId: string) {
  const row = await getTestDb()
    .prepare("SELECT * FROM events WHERE site_id = ?")
    .bind(siteId)
    .first<{ type: string; props: string }>();
  return row ? { ...row, props: JSON.parse(row.props) } : null;
}

describe("POST /collect", () => {
  it("returns 400 when siteId is missing", async () => {
    const res = await collect({
      type: "pageview",
      url: "/home",
      ts: Date.now(),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Validation failed");
  });

  it("returns 403 for a site other than the demo site", async () => {
    const other = await createOtherSite();
    const res = await collect({
      siteId: other.id,
      type: "pageview",
      url: "https://other.example.com/",
      ts: Date.now(),
    });
    expect(res.status).toBe(403);
    const { results: rows } = await getTestDb()
      .prepare("SELECT id FROM events")
      .all();
    expect(rows.length).toBe(0);
  });

  it("returns 403 when DEMO_SITE_ID is not configured", async () => {
    const site = await createDemoSite();
    const res = await collect(
      {
        siteId: site.id,
        type: "pageview",
        url: "https://trackr.casoon.de/",
        ts: Date.now(),
      },
      {},
      { DB: getTestDb() },
    );
    expect(res.status).toBe(403);
  });

  it("returns 403 when domain does not match the demo site", async () => {
    const site = await createDemoSite();
    const res = await collect({
      siteId: site.id,
      type: "pageview",
      url: "https://evil.com/page",
      ts: Date.now(),
    });
    expect(res.status).toBe(403);
  });

  it("accepts further domains of the site", async () => {
    const site = await createDemoSite();
    const send = () =>
      collect({
        siteId: site.id,
        type: "pageview",
        url: "https://www.casoon.dev/page",
        ts: Date.now(),
      });
    expect((await send()).status).toBe(403);
    await getTestDb()
      .prepare("INSERT INTO site_domains (site_id, domain) VALUES (?, ?)")
      .bind(site.id, "casoon.dev")
      .run();
    expect((await send()).status).toBe(200);
  });

  it("accepts a valid pageview and stores it", async () => {
    const site = await createDemoSite();
    const res = await collect(
      {
        siteId: site.id,
        type: "pageview",
        url: "https://trackr.casoon.de/",
        ts: Date.now(),
      },
      { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120" },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    const event = await getStoredEvent(site.id);
    expect(event).not.toBeNull();
    expect(event?.type).toBe("pageview");
    expect(event?.props.device.browser).toBe("Chrome");
    expect(event?.props.device.os).toBe("Windows");
  });

  it("stores UTM parameters", async () => {
    const site = await createDemoSite();
    const res = await collect({
      siteId: site.id,
      type: "pageview",
      url: "https://trackr.casoon.de/",
      utm: { source: "github", medium: "readme", campaign: "trackr" },
      ts: Date.now(),
    });
    expect(res.status).toBe(200);

    const event = await getStoredEvent(site.id);
    expect(event?.props.utm.source).toBe("github");
    expect(event?.props.utm.campaign).toBe("trackr");
  });

  it("stores a salted session ID, the same for one visitor on one day", async () => {
    const site = await createDemoSite();
    const visitor = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120",
      "CF-Connecting-IP": "203.0.113.7",
    };
    const send = (url: string, headers: Record<string, string>) =>
      collect(
        { siteId: site.id, type: "pageview", url, ts: Date.now() },
        headers,
      );
    await send("https://trackr.casoon.de/", visitor);
    await send("https://trackr.casoon.de/docs", visitor);
    await send("https://trackr.casoon.de/", {
      ...visitor,
      "CF-Connecting-IP": "198.51.100.1",
    });

    const { results } = await getTestDb()
      .prepare("SELECT session_id FROM events ORDER BY id")
      .all<{ session_id: string }>();
    expect(results).toHaveLength(3);
    expect(results[0].session_id).toMatch(/^[0-9a-f]{16}$/);
    expect(results[1].session_id).toBe(results[0].session_id);
    expect(results[2].session_id).not.toBe(results[0].session_id);

    const salts = await getTestDb().prepare("SELECT site_id FROM salts").all();
    expect(salts.results).toEqual([{ site_id: site.id }]);
  });

  it("refuses events older than a day", async () => {
    const site = await createDemoSite();
    const res = await collect({
      siteId: site.id,
      type: "pageview",
      url: "https://trackr.casoon.de/",
      ts: Date.now() - 2 * 24 * 60 * 60 * 1000,
    });
    expect(res.status).toBe(400);
  });
});
