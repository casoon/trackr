// src/zaraz/index.ts
var UTM_KEYS = ["source", "medium", "campaign", "term", "content"];
var RESERVED = /* @__PURE__ */ new Set(["name", "country"]);
async function trackr(manager, settings) {
  const send = async ({ client, payload = {} }, event) => {
    if (!settings.endpoint || !settings.siteId || !settings.secret) {
      console.error("[trackr] endpoint, siteId and secret must be set");
      return;
    }
    const country = typeof payload.country === "string" && /^[A-Za-z]{2}$/.test(payload.country) ? payload.country.toUpperCase() : void 0;
    const response = await fetch(settings.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${settings.secret}`
      },
      body: JSON.stringify({
        siteId: settings.siteId,
        url: client.url.pathname + client.url.search,
        host: client.url.hostname,
        ts: Date.now(),
        ...event,
        client: {
          ...client.ip && { ip: client.ip },
          ua: client.userAgent ?? "",
          ...country && { country }
        }
      })
    });
    if (!response.ok) {
      console.error(
        `[trackr] ${response.status} ${(await response.text()).slice(0, 200)}`
      );
    }
  };
  manager.addEventListener("pageview", (event) => {
    const { url, referer } = event.client;
    const utm = {};
    for (const key of UTM_KEYS) {
      const value = url.searchParams.get(`utm_${key}`);
      if (value) utm[key] = value;
    }
    return send(event, {
      type: "pageview",
      ...hostOf(referer) && { referrer: hostOf(referer) },
      ...Object.keys(utm).length > 0 && { utm }
    });
  });
  manager.addEventListener("event", (event) => {
    const payload = event.payload ?? {};
    const name = typeof payload.name === "string" && payload.name ? payload.name : event.name;
    if (!name) {
      console.error('[trackr] an event action needs a "name" field');
      return Promise.resolve();
    }
    const props = {};
    for (const [key, value] of Object.entries(payload)) {
      if (!RESERVED.has(key) && !key.startsWith("__") && ["string", "number", "boolean"].includes(typeof value)) {
        props[key] = value;
      }
    }
    return send(event, {
      type: "event",
      name,
      ...Object.keys(props).length > 0 && { props }
    });
  });
}
function hostOf(url) {
  try {
    return url ? new URL(url).hostname || void 0 : void 0;
  } catch {
    return void 0;
  }
}
export {
  trackr as default
};
