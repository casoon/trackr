import type { HandlerConfig, SiteInfo, TrackrEvent } from "../types.js";
import { createSessionId } from "./privacy.js";
import { detectBrowser, detectDevice, detectOs } from "./ua.js";

/** Default client IP lookup: `cf-connecting-ip`, `x-real-ip`, first `x-forwarded-for` entry. */
export function getClientIp(request: Request): string | null {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-real-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    null
  );
}

/** ISO country code from a header such as `cf-ipcountry`; unknown (`XX`) and Tor (`T1`) give none. */
export function getCountry(
  request: Request,
  header: string | false = "cf-ipcountry",
): string | undefined {
  if (!header) return undefined;
  return normalizeCountry(request.headers.get(header));
}

function normalizeCountry(
  value: string | null | undefined,
): string | undefined {
  const code = value?.trim().toUpperCase();
  if (!code || !/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1")
    return undefined;
  return code;
}

/** What the server knows about the visitor; the IP is only hashed, never stored. */
export interface ClientInfo {
  ip: string | null;
  ua: string;
  country?: string;
}

/** Visitor data from the request headers (direct requests from the browser). */
export function clientFromRequest(
  request: Request,
  config: Pick<HandlerConfig, "clientIp" | "countryHeader">,
): ClientInfo {
  return {
    ip: (config.clientIp ?? getClientIp)(request),
    ua: request.headers.get("user-agent") || "",
    country: getCountry(request, config.countryHeader),
  };
}

/** Visitor data a forwarding server sent in the body's `client`. */
export function clientFromBody(
  client: { ip?: string; ua?: string; country?: string } = {},
): ClientInfo {
  return {
    ip: client.ip || null,
    ua: client.ua || "",
    country: normalizeCountry(client.country),
  };
}

/** Whether `host` is one of `domains` or a subdomain of one; a leading `www.` is ignored. */
export function hostAllowed(host: string, domains: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  return domains.some((domain) => {
    const d = domain.toLowerCase().replace(/^www\./, "");
    return h === d || h.endsWith(`.${d}`);
  });
}

/** Host the request was sent from: `Origin`, else `Referer`. */
export function requestHost(request: Request): string | null {
  for (const header of ["origin", "referer"]) {
    const value = request.headers.get(header);
    if (!value || value === "null") continue;
    try {
      return new URL(value).hostname;
    } catch {}
  }
  return null;
}

/**
 * Looks the site up and checks where the request came from. `checkOrigin` is off for
 * the pixel, which is loaded from mails and feeds without a meaningful origin.
 */
export async function resolveSite(
  config: HandlerConfig,
  siteId: string | undefined,
  request: Request,
  checkOrigin: boolean,
): Promise<SiteInfo | null | undefined> {
  if (!config.resolveSite) return undefined;
  if (!siteId) return null;
  const site = await config.resolveSite(siteId);
  if (!site) return null;
  if (checkOrigin) {
    const host = requestHost(request);
    if (!host || !hostAllowed(host, site.domains)) return null;
  }
  return site;
}

/** Adds what the server knows: session ID (with a salt), device, browser, OS, country. */
export async function enrich(
  event: TrackrEvent,
  client: ClientInfo,
  config: HandlerConfig,
  anonymizeIp: boolean,
): Promise<TrackrEvent> {
  const { ua } = client;
  const result: TrackrEvent = {
    ...event,
    device: detectDevice(ua),
    browser: detectBrowser(ua),
    os: detectOs(ua),
  };
  if (client.country) result.country = client.country;

  if (config.salt) {
    const day = new Date().toISOString().slice(0, 10);
    const salt = await config.salt(event.siteId ?? "", day);
    result.sessionId = await createSessionId({
      ip: client.ip ?? "",
      ua,
      salt,
      siteId: event.siteId,
      anonymizeIp,
    });
  }
  return result;
}
