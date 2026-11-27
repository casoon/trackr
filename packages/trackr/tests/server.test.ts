import { describe, expect, it } from "vitest";
import { isBot } from "../src/server/bot.js";
import {
  createForwarder,
  createHandler,
  hashSecret,
} from "../src/server/index.js";
import type { TrackrEvent } from "../src/types.js";

// isBot is tested directly, User-Agent detection through createHandler.

function makeRequest(
  ua: string,
  extraHeaders: Record<string, string> = {},
): Request {
  return new Request("https://example.com/collect", {
    method: "POST",
    headers: {
      "user-agent": ua,
      "accept-language": "en-US,en;q=0.9",
      ...extraHeaders,
    },
  });
}

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.144 Mobile Safari/537.36";

function postRequest(body: unknown, ua = CHROME_UA): Request {
  return new Request("https://example.com/collect", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": ua,
      "accept-language": "en-US,en;q=0.9",
    },
    body: JSON.stringify(body),
  });
}

describe("createHandler — UTM", () => {
  it("passes utm from request body to saved event", async () => {
    let saved: TrackrEvent | null = null;
    const handler = createHandler({
      storage: {
        save: async (e) => {
          saved = e;
        },
      },
    });

    await handler(
      postRequest({
        type: "pageview",
        url: "/landing",
        ts: Date.now(),
        utm: { source: "github", medium: "readme", campaign: "trackr" },
      }),
    );

    expect(saved).not.toBeNull();
    expect((saved as TrackrEvent).utm).toEqual({
      source: "github",
      medium: "readme",
      campaign: "trackr",
    });
  });

  it("stores undefined utm when none is sent", async () => {
    let saved: TrackrEvent | null = null;
    const handler = createHandler({
      storage: {
        save: async (e) => {
          saved = e;
        },
      },
    });

    await handler(postRequest({ type: "pageview", url: "/", ts: Date.now() }));

    expect((saved as TrackrEvent | null)?.utm).toBeUndefined();
  });
});

describe("createHandler — OS detection", () => {
  it("sets os to Windows for Chrome Windows UA", async () => {
    let saved: TrackrEvent | null = null;
    const handler = createHandler({
      storage: {
        save: async (e) => {
          saved = e;
        },
      },
    });
    await handler(
      postRequest({ type: "pageview", url: "/", ts: Date.now() }, CHROME_UA),
    );
    expect((saved as TrackrEvent | null)?.os).toBe("Windows");
  });

  it("sets os to macOS for Safari Mac UA", async () => {
    let saved: TrackrEvent | null = null;
    const handler = createHandler({
      storage: {
        save: async (e) => {
          saved = e;
        },
      },
    });
    await handler(
      postRequest({ type: "pageview", url: "/", ts: Date.now() }, MAC_UA),
    );
    expect((saved as TrackrEvent | null)?.os).toBe("macOS");
  });

  it("sets os to Android for Android UA", async () => {
    let saved: TrackrEvent | null = null;
    const handler = createHandler({
      storage: {
        save: async (e) => {
          saved = e;
        },
      },
    });
    await handler(
      postRequest({ type: "pageview", url: "/", ts: Date.now() }, ANDROID_UA),
    );
    expect((saved as TrackrEvent | null)?.os).toBe("Android");
  });
});

describe("isBot", () => {
  it("detects Googlebot", () => {
    expect(
      isBot(
        makeRequest(
          "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        ),
      ),
    ).toBe(true);
  });

  it("detects crawler in UA", () => {
    expect(isBot(makeRequest("AhrefsBot/7.0"))).toBe(true);
  });

  it("detects spider in UA", () => {
    expect(isBot(makeRequest("DuckDuckBot/1.0 spider"))).toBe(true);
  });

  it("flags missing accept-language as bot", () => {
    const req = new Request("https://example.com/collect", {
      method: "POST",
      headers: { "user-agent": "Mozilla/5.0" },
    });
    expect(isBot(req)).toBe(true);
  });

  it("flags very short UA as bot", () => {
    expect(isBot(makeRequest("curl/7.x"))).toBe(true);
  });

  it("passes normal Chrome UA", () => {
    expect(
      isBot(
        makeRequest(
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        ),
      ),
    ).toBe(false);
  });

  it("passes normal Safari UA", () => {
    expect(
      isBot(
        makeRequest(
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        ),
      ),
    ).toBe(false);
  });

  it("passes normal mobile UA", () => {
    expect(
      isBot(
        makeRequest(
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        ),
      ),
    ).toBe(false);
  });
});

describe("createHandler — Global Privacy Control", () => {
  const event = { type: "pageview", url: "/p?id=1", ts: Date.now() };
  const gpcRequest = (body: unknown, headers: Record<string, string> = {}) =>
    new Request("https://example.com/collect", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": CHROME_UA,
        "sec-gpc": "1",
        ...headers,
      },
      body: JSON.stringify(body),
    });

  function setup(respectGpc?: "count" | "drop" | false) {
    const saved: TrackrEvent[] = [];
    const counted: { siteId: string; url: string; ts: number }[] = [];
    const handler = createHandler({
      respectGpc,
      salt: async () => "salt",
      storage: {
        save: async (e) => {
          saved.push(e);
        },
        count: async (v) => {
          counted.push(v);
        },
      },
    });
    return { handler, saved, counted };
  }

  it("counts the page path only by default", async () => {
    const { handler, saved, counted } = setup();
    expect((await handler(gpcRequest(event))).status).toBe(200);
    expect(saved).toEqual([]);
    expect(counted).toEqual([{ siteId: "", url: "/p", ts: event.ts }]);
  });

  it("does not count custom events, and counts nothing in drop mode", async () => {
    const a = setup();
    await a.handler(gpcRequest({ ...event, type: "event", name: "click" }));
    expect(a.counted).toEqual([]);
    const b = setup("drop");
    await b.handler(gpcRequest(event));
    expect(b.saved).toEqual([]);
    expect(b.counted).toEqual([]);
  });

  it("stores normally when ignored or without the signal", async () => {
    const a = setup(false);
    await a.handler(gpcRequest(event));
    const b = setup();
    await b.handler(gpcRequest(event, { "sec-gpc": "0" }));
    expect(a.saved).toHaveLength(1);
    expect(b.saved).toHaveLength(1);
    expect(a.counted.length + b.counted.length).toBe(0);
  });

  it("follows the signal a forwarding server passes in client.gpc", async () => {
    const saved: TrackrEvent[] = [];
    const counted: unknown[] = [];
    const handler = createHandler({
      salt: async () => "salt",
      resolveSite: async () => ({
        id: "s",
        domains: ["example.com"],
        forwardSecrets: [await hashSecret("secret")],
      }),
      storage: {
        save: async (e) => {
          saved.push(e);
        },
        count: async (v) => {
          counted.push(v);
        },
      },
    });
    const forwarded = (gpc?: string) =>
      handler(
        new Request("https://example.com/collect", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer secret",
          },
          body: JSON.stringify({
            ...event,
            siteId: "s",
            client: { ua: CHROME_UA, ...(gpc && { gpc }) },
          }),
        }),
      );
    expect((await forwarded("1")).status).toBe(200);
    expect(saved).toEqual([]);
    expect(counted).toHaveLength(1);
    expect((await forwarded()).status).toBe(200);
    expect(saved).toHaveLength(1);
  });

  it("createForwarder passes the signal on", async () => {
    let sent: { client: Record<string, string> } | undefined;
    const forward = createForwarder({
      endpoint: "https://portal.example/collect",
      secret: "secret",
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body));
        return new Response("OK");
      },
    });
    const request = (headers: Record<string, string>) =>
      new Request("https://example.com/api/track", {
        method: "POST",
        headers,
        body: JSON.stringify(event),
      });
    await forward(request({ "sec-gpc": "1" }));
    expect(sent?.client.gpc).toBe("1");
    await forward(request({}));
    expect(sent?.client.gpc).toBeUndefined();
  });
});
