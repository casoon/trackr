export interface TrackrEvent {
  /** `engagement`: seconds a page was visible (`props.seconds`), sent when it is hidden. */
  type: "pageview" | "event" | "engagement";
  name?: string;
  url: string;
  /** Hostname of the tracked page, without its port. */
  host?: string;
  referrer?: string;
  country?: string;
  device?: "desktop" | "mobile" | "tablet";
  browser?: string;
  os?: string;
  /** Site the event belongs to, set by the handler when `resolveSite` is configured. */
  siteId?: string;
  sessionId?: string;
  utm?: Record<string, string>;
  props?: Record<string, string | number | boolean>;
  ts: number;
}

export interface TrackrConfig {
  endpoint: string;
  /** Public id of the site, sent with every event (multi-site setups). */
  siteId?: string;
  debug?: boolean;
}

export interface StorageAdapter {
  save(event: TrackrEvent): Promise<void>;
  saveBatch?(events: TrackrEvent[]): Promise<void>;
  /**
   * Counts one pageview of a visitor who sent `Sec-GPC: 1` (`respectGpc: "count"`): only
   * the site, the page path and the time; no session ID, device, country or referrer.
   * Without it, such pageviews are dropped.
   */
  count?(view: { siteId: string; url: string; ts: number }): Promise<void>;
  query?(options: QueryOptions): Promise<TrackrEvent[]>;
}

export interface QueryOptions {
  from?: Date;
  to?: Date;
  type?: "pageview" | "event" | "engagement";
  limit?: number;
}

export interface PrivacyConfig {
  anonymizeIp?: boolean;
  stripPii?: boolean;
  stripQueryParams?: string[];
}

/**
 * Returns the secret salt for one site and UTC day (`YYYY-MM-DD`). The same salt for the
 * whole day, a new random one the next day; old salts must be deleted, never logged or
 * exported. `siteId` is "" in single-site setups.
 */
export type SaltProvider = (siteId: string, day: string) => Promise<string>;

/** A site known to the handler: its id and the domains allowed to send events for it. */
export interface SiteInfo {
  id: string;
  /** Host names (`example.com`); subdomains and `www.` are allowed as well. */
  domains: string[];
  /**
   * SHA-256 (hex, see `hashSecret()`) of the secrets that may forward events of this site
   * from a server with the visitor's data (`createForwarder()`). Several allow rotation.
   */
  forwardSecrets?: string[];
}

export interface BotHit {
  siteId: string;
  host?: string;
  day: string;
  category:
    | "search_crawler"
    | "ai_crawler"
    | "ai_fetcher"
    | "scraper"
    | "unknown_bot";
  /** A canonical, predefined name. Never the raw User-Agent. */
  name: string;
}

export interface HandlerConfig {
  storage: StorageAdapter;
  privacy?: PrivacyConfig;
  botFilter?: boolean;
  /** Counts recognized bot requests in aggregate. They are excluded from visit events. */
  onBot?: (hit: BotHit) => Promise<void>;
  /**
   * Salt for the daily session ID. Without it, events carry no session ID at all:
   * trackr never stores an unsalted hash.
   */
  salt?: SaltProvider;
  /**
   * Multi-site: looks up the `siteId` sent by the client. Unknown sites, and requests
   * whose `Origin` (or `Referer`) is not one of the site's domains, are refused with 403.
   * Requests with `Authorization: Bearer <secret>` are forwarded by a server
   * (`createForwarder()`): the secret must match one of the site's `forwardSecrets`; then
   * the origin is not checked and IP, User-Agent and country come from the body's `client`.
   * Without it, `siteId` from the client is ignored.
   */
  resolveSite?: (siteId: string) => Promise<SiteInfo | null>;
  /**
   * Visitor IP, only used for the session hash and never stored. Default:
   * `cf-connecting-ip`, then `x-real-ip`, then the first `x-forwarded-for` entry.
   */
  clientIp?: (request: Request) => string | null;
  /** Header with the visitor's ISO country code, or `false` for none. Default `cf-ipcountry`. */
  countryHeader?: string | false;
  /**
   * What to do with a visitor who sends Global Privacy Control (`Sec-GPC: 1`):
   * `"count"` (default) only counts the pageview without any identifier (`storage.count`),
   * `"drop"` stores nothing, `false` ignores the signal. From a forwarding server the
   * signal is `client.gpc` (`createForwarder()` sets it).
   */
  respectGpc?: "count" | "drop" | false;
}
