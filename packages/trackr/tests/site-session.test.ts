import { describe, expect, it } from "vitest";
import {
  createHandler,
  getClientIp,
  getCountry,
  hostAllowed,
  memorySalt,
  validateEvent,
} from "../src/server/index.js";
import { createPixelHandler } from "../src/server/pixel.js";
import type { HandlerConfig, SiteInfo, TrackrEvent } from "../src/types.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const SITES: Record<string, SiteInfo> = {
  "site-a": { id: "site-a", domains: ["example.com"] },
};

function setup(extra: Partial<HandlerConfig> = {}) {
  const saved: TrackrEvent[] = [];
  const config: HandlerConfig = {
    storage: { save: async (e) => void saved.push(e) },
    ...extra,
  };
  return {
    saved,
    handler: createHandler(config),
    pixel: createPixelHandler(config),
  };
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://collect.example.net/api/track", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": UA,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const pageview = (extra: Record<string, unknown> = {}) => ({
  type: "pageview",
  url: "/",
  ts: Date.now(),
  ...extra,
});

describe("session ID", () => {
  it("is not set without a salt provider", async () => {
    const { saved, handler } = setup();
    await handler(post(pageview(), { "cf-connecting-ip": "203.0.113.7" }));
    expect(saved[0].sessionId).toBeUndefined();
  });

  it("is set with a salt and stays the same for the same visitor and day", async () => {
    const { saved, handler } = setup({ salt: memorySalt() });
    await handler(post(pageview(), { "cf-connecting-ip": "203.0.113.7" }));
    await handler(
      post(pageview({ url: "/b" }), { "cf-connecting-ip": "203.0.113.7" }),
    );
    await handler(post(pageview(), { "cf-connecting-ip": "198.51.100.1" }));
    expect(saved[0].sessionId).toMatch(/^[0-9a-f]{16}$/);
    expect(saved[1].sessionId).toBe(saved[0].sessionId);
    expect(saved[2].sessionId).not.toBe(saved[0].sessionId);
  });

  it("changes with the salt", async () => {
    const one = setup({ salt: async () => "a" });
    const two = setup({ salt: async () => "b" });
    await one.handler(post(pageview(), { "cf-connecting-ip": "203.0.113.7" }));
    await two.handler(post(pageview(), { "cf-connecting-ip": "203.0.113.7" }));
    expect(one.saved[0].sessionId).not.toBe(two.saved[0].sessionId);
  });

  it("memorySalt gives one salt per site and day and drops past days", async () => {
    const salt = memorySalt();
    const a = await salt("s", "2026-11-17");
    expect(await salt("s", "2026-11-17")).toBe(a);
    expect(await salt("t", "2026-11-17")).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    await salt("s", "2026-11-18");
    expect(await salt("s", "2026-11-17")).not.toBe(a);
  });
});

describe("client IP and country", () => {
  it("prefers cf-connecting-ip over forwarded headers", () => {
    const req = new Request("https://x", {
      headers: {
        "x-forwarded-for": "1.1.1.1, 2.2.2.2",
        "cf-connecting-ip": "3.3.3.3",
      },
    });
    expect(getClientIp(req)).toBe("3.3.3.3");
    expect(
      getClientIp(
        new Request("https://x", {
          headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2" },
        }),
      ),
    ).toBe("1.1.1.1");
  });

  it("reads the country header and ignores unknown values", async () => {
    expect(
      getCountry(
        new Request("https://x", { headers: { "cf-ipcountry": "de" } }),
      ),
    ).toBe("DE");
    expect(
      getCountry(
        new Request("https://x", { headers: { "cf-ipcountry": "XX" } }),
      ),
    ).toBeUndefined();
    expect(
      getCountry(
        new Request("https://x", { headers: { "cf-ipcountry": "T1" } }),
      ),
    ).toBeUndefined();
    expect(
      getCountry(
        new Request("https://x", { headers: { "cf-ipcountry": "DE" } }),
        false,
      ),
    ).toBeUndefined();

    const { saved, handler } = setup();
    await handler(post(pageview(), { "cf-ipcountry": "AT" }));
    expect(saved[0].country).toBe("AT");
  });
});

describe("sites", () => {
  const resolveSite = async (id: string) => SITES[id] ?? null;

  it("accepts a known site from one of its domains", async () => {
    const { saved, handler } = setup({ resolveSite });
    const res = await handler(
      post(pageview({ siteId: "site-a" }), {
        origin: "https://www.example.com",
      }),
    );
    expect(res.status).toBe(200);
    expect(saved[0].siteId).toBe("site-a");
  });

  it("accepts subdomains and falls back to Referer", async () => {
    const { saved, handler } = setup({ resolveSite });
    const res = await handler(
      post(pageview({ siteId: "site-a" }), {
        referer: "https://blog.example.com/post",
      }),
    );
    expect(res.status).toBe(200);
    expect(saved).toHaveLength(1);
  });

  it("refuses unknown sites, foreign origins and requests without origin", async () => {
    const { saved, handler } = setup({ resolveSite });
    expect(
      (
        await handler(
          post(pageview({ siteId: "nope" }), { origin: "https://example.com" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handler(
          post(pageview({ siteId: "site-a" }), { origin: "https://evil.test" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handler(
          post(pageview({ siteId: "site-a" }), {
            origin: "https://notexample.com",
          }),
        )
      ).status,
    ).toBe(403);
    expect((await handler(post(pageview({ siteId: "site-a" })))).status).toBe(
      403,
    );
    expect(
      (await handler(post(pageview(), { origin: "https://example.com" })))
        .status,
    ).toBe(400);
    expect(saved).toHaveLength(0);
  });

  it("ignores siteId when no resolver is configured", async () => {
    const { saved, handler } = setup();
    await handler(post(pageview({ siteId: "site-a" })));
    expect(saved[0].siteId).toBeUndefined();
  });

  it("hashes sessions per site", async () => {
    const sites: Record<string, SiteInfo> = {
      ...SITES,
      "site-b": { id: "site-b", domains: ["example.com"] },
    };
    const { saved, handler } = setup({
      resolveSite: async (id) => sites[id] ?? null,
      salt: async () => "fixed",
    });
    const headers = {
      origin: "https://example.com",
      "cf-connecting-ip": "203.0.113.7",
    };
    await handler(post(pageview({ siteId: "site-a" }), headers));
    await handler(post(pageview({ siteId: "site-b" }), headers));
    expect(saved[0].sessionId).not.toBe(saved[1].sessionId);
  });

  it("the pixel needs a known site but no origin", async () => {
    const { saved, pixel } = setup({ resolveSite });
    const get = (q: string) =>
      pixel(
        new Request(`https://collect.example.net/pixel.gif?${q}`, {
          headers: { "user-agent": UA },
        }),
      );
    expect((await get("url=/mail&siteId=nope")).status).toBe(200);
    expect(saved).toHaveLength(0);
    await get("url=/mail&siteId=site-a");
    expect(saved[0]).toMatchObject({
      siteId: "site-a",
      url: "/mail",
      browser: "Chrome",
      os: "Windows",
    });
  });

  it("hostAllowed matches exact host, www and subdomains only", () => {
    expect(hostAllowed("example.com", ["www.example.com"])).toBe(true);
    expect(hostAllowed("shop.example.com", ["example.com"])).toBe(true);
    expect(hostAllowed("badexample.com", ["example.com"])).toBe(false);
  });
});

describe("validation", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const ok = { type: "pageview", url: "/", ts: now };

  it("accepts a minimal event", () => {
    expect(validateEvent(ok, { now })).toEqual([]);
  });

  it("refuses wrong types, long fields, bad props and timestamps outside the window", () => {
    const fields = (body: unknown) =>
      validateEvent(body, { now }).map((e) => e.field);
    expect(fields({ ...ok, type: "custom" })).toEqual(["type"]);
    expect(fields({ ...ok, url: "x".repeat(2049) })).toEqual(["url"]);
    expect(fields({ ...ok, referrer: 5 })).toEqual(["referrer"]);
    expect(fields({ ...ok, props: { a: { nested: true } } })).toEqual([
      "props.a",
    ]);
    expect(fields({ ...ok, ts: now - 25 * 3600_000 })).toEqual(["ts"]);
    expect(fields({ ...ok, ts: now + 10 * 60_000 })).toEqual(["ts"]);
    expect(fields(ok)).toEqual([]);
    expect(
      validateEvent(ok, { now, requireSiteId: true }).map((e) => e.field),
    ).toEqual(["siteId"]);
  });

  it("the handler answers 400 with details", async () => {
    const { saved, handler } = setup();
    const res = await handler(
      post({ type: "custom", url: "/", ts: Date.now() }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: "Invalid event",
      details: [{ field: "type" }],
    });
    expect(saved).toHaveLength(0);
  });
});
