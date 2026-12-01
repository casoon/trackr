import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHandler,
  createSecret,
  hashSecret,
  memorySalt,
} from "../src/server/index.js";
import type { TrackrEvent } from "../src/types.js";
import trackr, {
  type ZarazEvent,
  type ZarazManager,
} from "../src/zaraz/index.js";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const ENDPOINT = "https://trackr.example.net/api/collect";

// The component runs against the library's handler in forwarding mode, through a stubbed
// fetch; a fake manager stands in for Zaraz.
async function setup(settings: Record<string, string> = {}) {
  const secret = createSecret();
  const saved: TrackrEvent[] = [];
  const handler = createHandler({
    storage: { save: async (e) => void saved.push(e) },
    salt: memorySalt(),
    resolveSite: async (id) =>
      id === "site-a"
        ? {
            id,
            domains: ["example.com"],
            forwardSecrets: [await hashSecret(secret)],
          }
        : null,
  });
  const responses: Response[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe(ENDPOINT);
    const response = await handler(new Request(url, init));
    responses.push(response.clone());
    return response;
  });

  const listeners = new Map<string, (event: ZarazEvent) => Promise<void>>();
  const manager: ZarazManager = {
    addEventListener: (type, listener) => listeners.set(type, listener),
  };
  await trackr(manager, {
    endpoint: ENDPOINT,
    siteId: "site-a",
    secret,
    ...settings,
  });
  const fire = (type: string, event: Partial<ZarazEvent> & { url: string }) =>
    listeners.get(type)?.({
      client: {
        url: new URL(event.url),
        referer: event.client?.referer,
        ip: "203.0.113.7",
        userAgent: UA,
      },
      payload: event.payload,
      name: event.name,
    });
  return { saved, responses, fire, listeners };
}

describe("Zaraz component", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => vi.unstubAllGlobals());

  it("listens to pageviews and events only", async () => {
    const { listeners } = await setup();
    expect([...listeners.keys()]).toEqual(["pageview", "event"]);
  });

  it("forwards a pageview with the visitor's data", async () => {
    const { saved, responses, fire } = await setup();
    await fire("pageview", {
      url: "https://example.com/pricing?utm_source=news&utm_medium=email&x=1",
      client: { url: new URL("https://x"), referer: "https://www.google.com/" },
      payload: { country: "de" },
    });
    expect(responses[0].status).toBe(200);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      type: "pageview",
      siteId: "site-a",
      url: "/pricing?utm_source=news&utm_medium=email&x=1",
      referrer: "www.google.com",
      utm: { source: "news", medium: "email" },
      country: "DE",
      browser: "Safari",
      os: "macOS",
    });
    expect(saved[0].sessionId).toMatch(/^[0-9a-f]{16}$/);
  });

  it("gives pageviews and events of one visitor the same session ID", async () => {
    const { saved, fire } = await setup();
    await fire("pageview", { url: "https://example.com/" });
    await fire("event", {
      url: "https://example.com/",
      payload: { name: "signup", plan: "pro", seats: 3, nested: { a: 1 } },
    });
    expect(saved[1]).toMatchObject({
      type: "event",
      name: "signup",
      host: "example.com",
      props: { plan: "pro", seats: 3 },
    });
    expect(saved[1].sessionId).toBe(saved[0].sessionId);
  });

  it("takes the event name from Zaraz when there is no name field", async () => {
    const { saved, fire } = await setup();
    await fire("event", { url: "https://example.com/", name: "download" });
    await fire("event", { url: "https://example.com/" });
    expect(saved.map((e) => e.name)).toEqual(["download"]);
  });

  it("is refused with a wrong secret", async () => {
    const { saved, responses, fire } = await setup({ secret: createSecret() });
    await fire("pageview", { url: "https://example.com/" });
    expect(responses[0].status).toBe(403);
    expect(saved).toHaveLength(0);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringMatching(/^\[trackr\] 403/),
    );
  });

  it("sends nothing without settings", async () => {
    const { responses, fire } = await setup({ secret: "" });
    await fire("pageview", { url: "https://example.com/" });
    expect(responses).toHaveLength(0);
  });
});
