// Forwarding mode: a server on the site's own domain (a site worker, a Zaraz component)
// takes the browser's event and passes it to the collect endpoint of a trackr portal,
// together with what only it can see: the visitor's IP, User-Agent and country.
// The portal trusts that data only with the site's forwarding secret.

import { getClientIp, getCountry, hasGpc } from "./context.js";

export interface ForwarderConfig {
  /** Collect endpoint of the portal, e.g. `https://trackr.example.com/collect`. */
  endpoint: string;
  /** Forwarding secret of the site (`createSecret()`); the portal stores its hash. */
  secret: string;
  /** Site id; replaces the one in the browser's body. */
  siteId?: string;
  /** Visitor IP; default `cf-connecting-ip`, `x-real-ip`, first `x-forwarded-for`. */
  clientIp?: (request: Request) => string | null;
  /** Header with the visitor's country, or `false`. Default `cf-ipcountry`. */
  countryHeader?: string | false;
  /** `fetch` to use (tests, custom agents). */
  fetch?: typeof fetch;
}

const MAX_BODY = 16 * 1024;

/**
 * Handler for the site's own tracking route (e.g. `POST /api/track`): forwards the
 * event to the portal and answers with the portal's status. Requests from another
 * origin are refused.
 */
export function createForwarder(
  config: ForwarderConfig,
): (request: Request) => Promise<Response> {
  const send = config.fetch ?? fetch;
  return async (request) => {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) {
      return new Response("Forbidden", { status: 403 });
    }
    const text = await request.text();
    if (text.length > MAX_BODY) {
      return new Response("Payload too large", { status: 413 });
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return new Response("Invalid event", { status: 400 });
    }

    const ip = (config.clientIp ?? getClientIp)(request);
    const country = getCountry(request, config.countryHeader);
    const event = {
      ...body,
      host: url.hostname,
      ...(config.siteId && { siteId: config.siteId }),
      client: {
        ...(ip && { ip }),
        ua: request.headers.get("user-agent") ?? "",
        ...(country && { country }),
        ...(hasGpc(request) && { gpc: "1" }),
      },
    };

    const response = await send(config.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.secret}`,
      },
      body: JSON.stringify(event),
    });
    return new Response(response.body, {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("content-type") ?? "text/plain",
      },
    });
  };
}

/** A new random forwarding secret (`trs_` and 43 base64url characters). */
export function createSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const b64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `trs_${b64}`;
}

/** SHA-256 of a secret as hex: what the portal stores in place of the secret. */
export async function hashSecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Whether `secret` hashes to one of `hashes`, comparing without early exit. */
export async function secretMatches(
  secret: string,
  hashes: string[],
): Promise<boolean> {
  const hash = await hashSecret(secret);
  let found = false;
  for (const candidate of hashes) {
    let diff = candidate.length ^ hash.length;
    for (let i = 0; i < hash.length; i++) {
      diff |= hash.charCodeAt(i) ^ (candidate.charCodeAt(i) || 0);
    }
    if (diff === 0) found = true;
  }
  return found;
}
