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
  /** The visitor sent Global Privacy Control (`Sec-GPC: 1`). */
  gpc?: boolean;
}

/** Whether the request carries Global Privacy Control (`Sec-GPC: 1`). */
export function hasGpc(request: Request): boolean {
  return request.headers.get("sec-gpc")?.trim() === "1";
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
    gpc: hasGpc(request),
  };
}

/** Visitor data a forwarding server sent in the body's `client`. */
export function clientFromBody(
  client: { ip?: string; ua?: string; country?: string; gpc?: string } = {},
): ClientInfo {
  return {
    ip: client.ip || null,
    ua: client.ua || "",
    country: normalizeCountry(client.country),
    gpc: client.gpc === "1",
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

/** A DNS hostname for reporting, optionally restricted to the site's domains. */
export function eventHost(
  value: string | null | undefined,
  site?: SiteInfo,
): string | undefined {
  const host = value?.toLowerCase().replace(/\.$/, "");
  if (
    !host ||
    host.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
      host,
    ) ||
    /^\d+$/.test(host.slice(host.lastIndexOf(".") + 1)) ||
    (site && !hostAllowed(host, site.domains))
  ) {
    return undefined;
  }
  return host;
}

export function pageUrlHost(url: string): string | undefined {
  try {
    const page = new URL(url);
    if (page.protocol === "https:" || page.protocol === "http:") {
      return page.hostname;
    }
  } catch {}
  return undefined;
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

/**
 * Applies `respectGpc` to a pageview: returns true when the request is handled (GPC was
 * sent), after counting it without an identifier or dropping it.
 */
export async function handleGpc(
  config: HandlerConfig,
  client: ClientInfo,
  event: TrackrEvent,
): Promise<boolean> {
  const mode = config.respectGpc ?? "count";
  if (!client.gpc || mode === false) return false;
  if (mode === "count" && event.type === "pageview" && config.storage.count) {
    await config.storage.count({
      siteId: event.siteId ?? "",
      url: pathOf(event.url),
      ts: event.ts,
    });
  }
  return true;
}

function pathOf(url: string): string {
  try {
    return new URL(url, "http://localhost").pathname;
  } catch {
    return "/";
  }
}
