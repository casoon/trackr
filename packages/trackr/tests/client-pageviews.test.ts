import { beforeEach, describe, expect, it, vi } from "vitest";

type Sent = { type: string; url: string; utm?: Record<string, string> };

let sent: Sent[];
let page: URL;
let events: EventTarget;

/** A browser page at `url` with the client freshly loaded. */
async function open(url: string) {
  page = new URL(url);
  events = new EventTarget();
  sent = [];
  const go = (_state: unknown, _title: string, to?: string) => {
    if (to) page.href = new URL(to, page).href;
  };
  const history = { pushState: go, replaceState: go };
  vi.stubGlobal("location", page);
  vi.stubGlobal("history", history);
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("window", {
    addEventListener: events.addEventListener.bind(events),
  });
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body));
  });
  vi.resetModules();
  const { init } = await import("../src/client/index.js");
  init({ endpoint: "/t" });
  return { history, init };
}

const pageviews = () =>
  sent.filter((e) => e.type === "pageview").map((e) => e.url);

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("automatic pageviews", () => {
  it("counts a page once when only the history state changes", async () => {
    const { history } = await open("https://example.com/a?x=1");
    // Astro's router saves the scroll position like this after every scroll
    history.replaceState({ scrollY: 200 }, "");
    history.replaceState({ scrollY: 400 }, "", "/a?x=1");
    expect(pageviews()).toEqual(["/a?x=1"]);
  });

  it("does not count anchors on a page", async () => {
    await open("https://example.com/a");
    page.hash = "#section";
    events.dispatchEvent(new Event("popstate"));
    events.dispatchEvent(new Event("hashchange"));
    expect(pageviews()).toEqual(["/a"]);
  });

  it("counts a new path or query, and going back", async () => {
    const { history } = await open("https://example.com/a");
    history.pushState(null, "", "/b");
    history.replaceState(null, "", "/b?page=2");
    page.href = "https://example.com/a";
    events.dispatchEvent(new Event("popstate"));
    expect(pageviews()).toEqual(["/a", "/b", "/b?page=2", "/a"]);
  });

  it("counts hash routes, once each", async () => {
    await open("https://example.com/#/home");
    page.hash = "#/about";
    events.dispatchEvent(new Event("popstate"));
    events.dispatchEvent(new Event("hashchange"));
    expect(pageviews()).toHaveLength(2);
  });

  it("sends the UTM parameters without their prefix", async () => {
    await open("https://example.com/?utm_source=news&utm_content=top&x=1");
    expect(sent[0].utm).toEqual({ source: "news", content: "top" });

    await open("https://example.com/?x=1");
    expect(sent[0]).not.toHaveProperty("utm");
  });
});
