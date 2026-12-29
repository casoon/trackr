import { createSecret, hashSecret } from "@casoon/trackr/server";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import { createDemoSite, createOtherSite, demoEnv, getTestDb } from "./setup";

// Browsers send the page's origin with every POST; the handler checks it against the site.
const ORIGIN = { Origin: "https://trackr.casoon.de" };

function collect(
  body: unknown,
  headers: Record<string, string> = {},
  env: Record<string, unknown> = demoEnv(),
) {
  return app.fetch(
    new Request("http://localhost/collect", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...ORIGIN, ...headers },
      body: JSON.stringify(body),
    }),
    env,
  );
}

async function getStoredEvent(siteId: string) {
  const row = await getTestDb()
    .prepare("SELECT * FROM events WHERE site_id = ?")
    .bind(siteId)
    .first<{ type: string; host: string | null; props: string }>();
  return row ? { ...row, props: JSON.parse(row.props) } : null;
}

describe("POST /collect", () => {
  it.each(["/collect", "/ecommerce/track"])(
    "lets a page on another origin post to %s with sendBeacon",
    async (path) => {
      const preflight = await app.fetch(
        new Request(`http://localhost${path}`, {
          method: "OPTIONS",
          headers: {
            ...ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
          },
        }),
        demoEnv(),
      );
      // sendBeacon uses credentials mode, which rules out `*`
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(
        ORIGIN.Origin,
      );
      expect(preflight.headers.get("Access-Control-Allow-Credentials")).toBe(
        "true",
      );
    },
  );

  it("returns 400 when siteId is missing", async () => {
    const res = await collect({
      type: "pageview",
      url: "/home",
      ts: Date.now(),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Invalid event");
  });

  it("returns 403 for a site from another site's domain", async () => {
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

  it("accepts every site of the database from its own domain", async () => {
    const other = await createOtherSite();
    const res = await collect(
      {
        siteId: other.id,
        type: "pageview",
        url: "https://other.example.com/",
        ts: Date.now(),
      },
      { Origin: "https://other.example.com" },
      { DB: getTestDb() },
    );
    expect(res.status).toBe(200);
  });

  it("returns 403 when the origin is not a domain of the site", async () => {
    const site = await createDemoSite();
    const event = {
      siteId: site.id,
      type: "pageview",
      url: "https://trackr.casoon.de/page",
      ts: Date.now(),
    };
    expect((await collect(event, { Origin: "https://evil.com" })).status).toBe(
      403,
    );
    // A server without Origin and without a forwarding secret
    const res = await app.fetch(
      new Request("http://localhost/collect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(event),
      }),
      demoEnv(),
    );
    expect(res.status).toBe(403);
  });

  it("accepts further domains of the site", async () => {
    const site = await createDemoSite();
    const send = () =>
      collect(
        {
          siteId: site.id,
          type: "pageview",
          url: "https://www.casoon.dev/page",
          ts: Date.now(),
        },
        { Origin: "https://www.casoon.dev" },
      );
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

    const event = await getStoredEvent(site.id);
    expect(event).not.toBeNull();
    expect(event?.type).toBe("pageview");
    expect(event?.host).toBe("trackr.casoon.de");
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

  it("takes the visitor's data from a server with the site's forwarding secret", async () => {
    const site = await createDemoSite();
    const secret = createSecret();
    await getTestDb()
      .prepare(
        "INSERT INTO site_secrets (site_id, secret_hash, created_at) VALUES (?, ?, ?)",
      )
      .bind(site.id, await hashSecret(secret), new Date().toISOString())
      .run();
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120";
    const event = {
      siteId: site.id,
      type: "pageview",
      url: "https://trackr.casoon.de/",
      ts: Date.now(),
    };
    const forward = (auth: string) =>
      app.fetch(
        new Request("http://localhost/collect", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: auth,
            "CF-Connecting-IP": "192.0.2.1",
            "CF-IPCountry": "US",
          },
          body: JSON.stringify({
            ...event,
            client: { ip: "203.0.113.7", ua, country: "DE" },
          }),
        }),
        demoEnv(),
      );

    expect((await forward(`Bearer ${createSecret()}`)).status).toBe(403);
    expect((await forward(`Bearer ${secret}`)).status).toBe(200);
    // The same visitor directly from the browser
    await collect(event, {
      "User-Agent": ua,
      "CF-Connecting-IP": "203.0.113.7",
    });

    const { results } = await getTestDb()
      .prepare("SELECT session_id, props FROM events ORDER BY id")
      .all<{ session_id: string; props: string }>();
    expect(results).toHaveLength(2);
    expect(results[0].session_id).toBe(results[1].session_id);
    expect(JSON.parse(results[0].props)).toMatchObject({
      country: "DE",
      device: { browser: "Chrome", os: "Windows" },
    });
  });
});
