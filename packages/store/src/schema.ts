import type { Generated } from "kysely";

/**
 * Tables as both dialects store them (migrations/{sqlite,postgres}/).
 * `props` is JSON text in SQLite and JSONB in Postgres; the store writes it as a JSON string.
 */
export interface Database {
  sites: SitesTable;
  events: EventsTable;
  links: LinksTable;
  ecommerce_events: EcommerceEventsTable;
  salts: SaltsTable;
  site_domains: SiteDomainsTable;
  daily_stats: DailyStatsTable;
  site_secrets: SiteSecretsTable;
  users: UsersTable;
  user_sites: UserSitesTable;
  sessions: SessionsTable;
  login_failures: LoginFailuresTable;
}

export type Role = "admin" | "viewer";

/** Portal accounts (migrations/…/0007_users_sessions.sql). */
export interface UsersTable {
  id: string;
  /** Lower case */
  email: string;
  /** PBKDF2 hash with its parameters, written by the API */
  password_hash: string;
  role: Role;
  created_at: string;
}

/** Sites a viewer may see; admins see every site. */
export interface UserSitesTable {
  user_id: string;
  site_id: string;
}

/** Login sessions: SHA-256 hex of the cookie's token. */
export interface SessionsTable {
  id_hash: string;
  user_id: string;
  /** Unix milliseconds */
  expires_at: number;
  created_at: string;
}

/** Failed sign-ins for the login throttle (migrations/…/0008_login_failures.sql). */
export interface LoginFailuresTable {
  /** 'email:' or 'ip:' followed by a SHA-256 hex; never a raw IP */
  key: string;
  /** Unix milliseconds */
  ts: number;
}

/** Hashes of the forwarding secrets of a site. */
export interface SiteSecretsTable {
  site_id: string;
  /** SHA-256 hex of the secret */
  secret_hash: string;
  created_at: string;
}

/** Daily totals per site, day, dimension and value (migrations/…/0004_daily_stats.sql). */
export interface DailyStatsTable {
  site_id: string;
  /** UTC day, YYYY-MM-DD */
  day: string;
  /** 'total' (value '') or page, referrer, country, device, browser, os, utm, source, event; imports also channel */
  dimension: string;
  value: string;
  /** 'trackr' for rollups of own events; imports use their own name */
  source: Generated<string>;
  visitors: Generated<number>;
  sessions: Generated<number>;
  pageviews: Generated<number>;
  bounces: Generated<number>;
  events: Generated<number>;
  duration_sum: Generated<number>;
  duration_count: Generated<number>;
}

/** Further domains of a site besides `sites.domain`. */
export interface SiteDomainsTable {
  site_id: string;
  domain: string;
}

/** Secret daily salt per site for the session hash; rows of past days are deleted. */
export interface SaltsTable {
  site_id: string;
  /** UTC day, YYYY-MM-DD */
  day: string;
  salt: string;
}

export interface SitesTable {
  id: string;
  name: string;
  domain: string;
  /** Days raw events are kept */
  retention_days: Generated<number>;
  created_at: Generated<string>;
}

export interface EventsTable {
  id: Generated<number>;
  site_id: string;
  type: "pageview" | "event" | "engagement";
  name: string | null;
  url: string;
  referrer: string | null;
  props: Generated<string>;
  /** Unix milliseconds */
  ts: number;
  /** Daily salted session hash from @casoon/trackr */
  session_id: string | null;
  created_at: Generated<string>;
}

export interface LinksTable {
  code: string;
  site_id: string;
  url: string;
  created_at: Generated<string>;
}

export interface EcommerceEventsTable {
  id: Generated<number>;
  site_id: string;
  event_type: "product_view" | "add_to_cart" | "checkout" | "purchase";
  product_id: string | null;
  product_name: string | null;
  product_category: string | null;
  product_price: number | null;
  quantity: number | null;
  currency: string | null;
  cart_value: number | null;
  order_id: string | null;
  revenue: number | null;
  props: string | null;
  ts: number;
  created_at: Generated<string>;
}
