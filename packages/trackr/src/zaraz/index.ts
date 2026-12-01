// trackr as a Zaraz tool: a Managed Component that turns Zaraz's pageview and event
// actions into events and forwards them to a trackr portal with the site's forwarding
// secret, together with the visitor's IP, User-Agent and country (forwarding mode, see
// docs/guides/zaraz.md). It never stores anything in the browser: no client.set, no
// client.execute, no cookies.
//
// Deploy: npx managed-component-to-cloudflare-worker <this file> trackr
// Self-contained on purpose (no imports), so the file can be deployed as it is.

/** Settings of the tool in Zaraz ("Set up"). */
export interface ZarazSettings {
  /** Collect endpoint of the portal, e.g. `https://trackr.example.com/api/collect` */
  endpoint: string;
  siteId: string;
  /** Forwarding secret of the site */
  secret: string;
}

/** The parts of the Managed Components API this component uses. */
export interface ZarazClient {
  url: URL;
  referer?: string;
  ip?: string;
  userAgent?: string;
}

export interface ZarazEvent {
  client: ZarazClient;
  /** Fields of the action and the tool's default fields */
  payload?: Record<string, unknown>;
  name?: string;
}

export interface ZarazManager {
  addEventListener(
    type: string,
    listener: (event: ZarazEvent) => Promise<void>,
  ): void;
}

const UTM_KEYS = ["source", "medium", "campaign", "term", "content"];
// Fields with a meaning of their own; every other plain field becomes an event prop
const RESERVED = new Set(["name", "country"]);

export default async function trackr(
  manager: ZarazManager,
  settings: ZarazSettings,
): Promise<void> {
  const send = async (
    { client, payload = {} }: ZarazEvent,
    event: Record<string, unknown>,
  ) => {
    if (!settings.endpoint || !settings.siteId || !settings.secret) {
      console.error("[trackr] endpoint, siteId and secret must be set");
      return;
    }
    const country =
      typeof payload.country === "string" &&
      /^[A-Za-z]{2}$/.test(payload.country)
        ? payload.country.toUpperCase()
        : undefined;
    const response = await fetch(settings.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${settings.secret}`,
      },
      body: JSON.stringify({
        siteId: settings.siteId,
        url: client.url.pathname + client.url.search,
        host: client.url.hostname,
        ts: Date.now(),
        ...event,
        client: {
          ...(client.ip && { ip: client.ip }),
          ua: client.userAgent ?? "",
          ...(country && { country }),
        },
      }),
    });
    if (!response.ok) {
      console.error(
        `[trackr] ${response.status} ${(await response.text()).slice(0, 200)}`,
      );
    }
  };

  manager.addEventListener("pageview", (event) => {
    const { url, referer } = event.client;
    const utm: Record<string, string> = {};
    for (const key of UTM_KEYS) {
      const value = url.searchParams.get(`utm_${key}`);
      if (value) utm[key] = value;
    }
    return send(event, {
      type: "pageview",
      ...(hostOf(referer) && { referrer: hostOf(referer) }),
      ...(Object.keys(utm).length > 0 && { utm }),
    });
  });

  manager.addEventListener("event", (event) => {
    const payload = event.payload ?? {};
    const name =
      typeof payload.name === "string" && payload.name
        ? payload.name
        : event.name;
    if (!name) {
      console.error('[trackr] an event action needs a "name" field');
      return Promise.resolve();
    }
    const props: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(payload)) {
      if (
        !RESERVED.has(key) &&
        !key.startsWith("__") &&
        ["string", "number", "boolean"].includes(typeof value)
      ) {
        props[key] = value as string | number | boolean;
      }
    }
    return send(event, {
      type: "event",
      name,
      ...(Object.keys(props).length > 0 && { props }),
    });
  });
}

function hostOf(url: string | undefined): string | undefined {
  try {
    return url ? new URL(url).hostname || undefined : undefined;
  } catch {
    return undefined;
  }
}
