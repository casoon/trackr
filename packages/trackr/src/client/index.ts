import type { TrackrConfig } from "../types.js";

let config: TrackrConfig | null = null;
// Engagement: the page being measured and since when it is visible (0 = hidden)
let page = "";
let visibleSince = 0;
// The page counted last; a history call that stays on it is not another pageview
let counted = "";

export function init(options: TrackrConfig): void {
  config = options;
  trackPageview();

  if (typeof window !== "undefined") {
    // popstate: back/forward navigation
    window.addEventListener("popstate", trackPageview);

    // hashchange: hash-based SPAs (e.g. Vue Router hash mode), see trackPageview
    window.addEventListener("hashchange", trackPageview);

    // pushState / replaceState: history-based SPAs (React Router, Next.js, etc.)
    patchHistoryMethod("pushState");
    patchHistoryMethod("replaceState");

    // Hidden (tab switch, close): report the visible time; visible again: count on
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) sendEngagement();
      else visibleSince = Date.now();
    });
  }
}

function patchHistoryMethod(method: "pushState" | "replaceState"): void {
  const original = history[method].bind(history);
  // biome-ignore lint/suspicious/noExplicitAny: patching native history API
  (history[method] as any) = (
    ...args: Parameters<typeof history.pushState>
  ) => {
    original(...args);
    trackPageview();
  };
}

export function track(
  name: string,
  props?: Record<string, string | number | boolean>,
): void {
  if (!config) {
    console.warn("[trackr] Not initialized. Call init() first.");
    return;
  }

  sendEvent({
    type: "event",
    name,
    url: getPath(),
    props,
    ts: Date.now(),
  });
}

/** Sends the seconds the current page was visible since the last report. */
function sendEngagement(): void {
  const seconds = Math.round((Date.now() - visibleSince) / 1000);
  if (visibleSince && seconds > 0) {
    sendEvent({
      type: "engagement",
      url: page,
      props: { seconds: Math.min(seconds, 1800) },
      ts: Date.now(),
    });
  }
  visibleSince = 0;
}

function trackPageview(): void {
  // Anchor links and routers that save the scroll position with replaceState stay on
  // the page. A hash route (`#/about`) is a page of its own.
  const path = getPath();
  const { hash } = location;
  const current = hash[1] === "/" ? path + hash : path;
  if (!config || current === counted) return;
  counted = current;

  sendEngagement();
  page = path;
  visibleSince = document.hidden ? 0 : Date.now();

  sendEvent({
    type: "pageview",
    url: page,
    referrer: document.referrer
      ? new URL(document.referrer).hostname
      : undefined,
    utm: getUtmParams(),
    ts: Date.now(),
  });
}

function getPath(): string {
  return location.pathname + location.search;
}

/** The page's UTM parameters, undefined (left out of the JSON) without any. */
function getUtmParams(): Record<string, string> | undefined {
  const params = new URLSearchParams(location.search);
  let utm: Record<string, string> | undefined;

  // Without the utm_ prefix, so stats queries work: props->'utm'->>'source'
  for (const key of ["source", "medium", "campaign", "term", "content"]) {
    const value = params.get(`utm_${key}`);
    if (value) utm = { ...utm, [key]: value };
  }

  return utm;
}

function sendEvent(event: Record<string, unknown>): void {
  if (!config) return;

  const body = JSON.stringify({
    ...event,
    siteId: config.siteId,
    host: location.hostname, // lower case in every URL
  });

  if (navigator.sendBeacon) {
    // Use Blob to set Content-Type: application/json — plain string would send as text/plain
    navigator.sendBeacon(
      config.endpoint,
      new Blob([body], { type: "application/json" }),
    );
  } else {
    fetch(config.endpoint, {
      method: "POST",
      body,
      keepalive: true,
      headers: { "Content-Type": "application/json" },
    }).catch(() => {});
  }

  if (config.debug) {
    console.log("[trackr]", event);
  }
}
