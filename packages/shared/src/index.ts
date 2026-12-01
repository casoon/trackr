// Shared types and utilities for Trackr
// event.type aligns with @casoon/trackr core: "pageview" | "event"
// device/utm are stored in props JSONB (dashboard-specific schema)

export interface Site {
  id: string;
  name: string;
  domain: string;
  created_at: Date;
}

export interface TrackrEvent {
  type: "pageview" | "event";
  name?: string;
  url: string;
  referrer?: string;
  utm?: Record<string, string>;
  device?: {
    type?: string;
    os?: string;
    browser?: string;
  };
  props?: Record<string, string | number | boolean>;
  ts: number;
}

export interface EventWithSite extends Omit<TrackrEvent, "props"> {
  site_id: string;
  /** Stored props: custom props plus nested `utm`, `device` and `country`. */
  props?: Record<string, unknown>;
  /** Daily salted session hash */
  session_id?: string;
}

export interface StatsOverview {
  visitors: number;
  pageviews: number;
  bounce_rate: number;
  avg_duration: number;
  live: number;
}

export interface StatsResponse {
  overview: StatsOverview;
  live: number;
  timeseries: Array<{ date: string; visitors: number; pageviews: number }>;
  top_pages: Array<{ url: string; visitors: number; pageviews: number }>;
  hosts?: Array<{ host: string; visitors: number; pageviews: number }>;
  landing_pages?: Array<{ host: string | null; url: string; sessions: number }>;
  host_transitions?: Array<{
    from_host: string;
    to_host: string;
    transitions: number;
  }>;
  countries: Array<{ country: string; visitors: number }>;
  sources: Array<{ source: string; visitors: number }>;
  detailed_sources?: Array<{
    source: string;
    sessions: number;
    engaged_sessions: number;
  }>;
  devices: Array<{ device: string; visitors: number }>;
  browsers: Array<{ browser: string; visitors: number }>;
  os: Array<{ os: string; visitors: number }>;
  utm_campaigns: Array<{
    source: string;
    medium: string;
    campaign: string;
    visitors: number;
    pageviews: number;
  }>;
}

export function validateDomain(
  eventUrl: string,
  allowedDomain: string,
): boolean {
  try {
    const url = new URL(eventUrl);
    const hostname = url.hostname.replace(/^www\./, "");
    const allowed = allowedDomain.replace(/^www\./, "");
    return hostname === allowed || hostname.endsWith(`.${allowed}`);
  } catch {
    return false;
  }
}

export function generateSiteId(): string {
  return crypto.randomUUID();
}
