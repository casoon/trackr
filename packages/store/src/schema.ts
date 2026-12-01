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
  dashboard_daily: DashboardDailyTable;
  dashboard_days: Pick<DashboardDailyTable, "site_id" | "day">;
  daily_bots: DailyBotsTable;
  site_rules: SiteRulesTable;
  site_gsc_config: SiteGscConfigTable;
  gsc_site_daily: GscSiteDailyTable;
  gsc_query_daily: GscQueryDailyTable;
  gsc_page_daily: GscPageDailyTable;
  funnel_daily: FunnelDailyTable;
  business_archive: Pick<FunnelDailyTable, "site_id" | "day">;
  business_daily: BusinessDailyTable;
  daily_ecommerce: DailyEcommerceTable;
  campaign_costs: CampaignCostsTable;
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
  /** 'total' (value '') or a report dimension such as page, host or landing_page. */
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

/** UTC-day counters, with an empty host for requests without a known page hostname. */
export interface DailyBotsTable {
  site_id: string;
  day: string;
  host: string;
  bot_category: string;
  bot_name: string;
  hits: Generated<number>;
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

export interface SiteRulesTable {
  site_id: string;
  rules: string;
  updated_at: string;
}

export interface BusinessDailyTable {
  site_id: string;
  day: string;
  dimension: string;
  value: string;
  pageviews: number;
  key_events: number;
  interest_sum: number;
  interest_count: number;
}

export interface FunnelDailyTable {
  site_id: string;
  day: string;
  funnel_id: string;
  revision: string;
  step_index: number;
  sessions: number;
}

export interface EventsTable {
  id: Generated<number>;
  site_id: string;
  type: "pageview" | "event" | "engagement";
  name: string | null;
  url: string;
  host: Generated<string | null>;
  is_key_event: Generated<number>;
  page_path: Generated<string | null>;
  content_group: Generated<string | null>;
  business_relevant: Generated<number>;
  intent: Generated<string | null>;
  interest_score: Generated<number | null>;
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
  session_id: Generated<string | null>;
  is_key_event: Generated<number>;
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
  /** Source of the visit (as daily_stats 'source'); null when the event matched no visit */
  source: string | null;
  coupon: string | null;
  discount: number | null;
  /** Purchases: 1 when the order_id was added to a cart before it was stored */
  from_cart: number | null;
  ts: number;
  created_at: Generated<string>;
}

/**
 * Daily e-commerce totals per site, day, dimension, value and currency
 * (migrations/…/0010_daily_ecommerce.sql). Dimensions: 'total' (value ''), 'source',
 * 'coupon', 'product' (id, name, category; tab-separated), 'category'.
 */
export interface DailyEcommerceTable {
  site_id: string;
  /** UTC day, YYYY-MM-DD */
  day: string;
  dimension: string;
  value: string;
  currency: string;
  product_views: Generated<number>;
  add_to_carts: Generated<number>;
  checkouts: Generated<number>;
  /** Distinct orders (order_id, or the event when it has none) */
  orders: Generated<number>;
  /** Purchase events (line items) */
  purchases: Generated<number>;
  units: Generated<number>;
  revenue: Generated<number>;
  discount: Generated<number>;
  /** Distinct carts (order_id of add_to_cart events) */
  carts: Generated<number>;
  /** Distinct orders of the day whose order_id was added to a cart before */
  cart_orders: Generated<number>;
  price_sum: Generated<number>;
  price_count: Generated<number>;
}

export interface SiteGscConfigTable {
  site_id: string;
  property_url: string;
  credentials_enc: string;
  enabled: number;
  start_day: string;
  last_synced_day: string | null;
  last_attempt_at: string | null;
  sync_error: string | null;
  version: string;
  lease_token: string | null;
  lease_until: Generated<number>;
  updated_at: string;
}

interface GscDailyTable {
  site_id: string;
  property_url: string;
  day: string;
  clicks: number;
  impressions: number;
  position_sum: number;
}

export interface GscSiteDailyTable extends GscDailyTable {
  search_type: string;
}

export interface GscQueryDailyTable extends GscDailyTable {
  row_index: number;
  query: string;
  country: string;
  device: string;
  query_type: string;
}

export interface GscPageDailyTable extends GscDailyTable {
  row_index: number;
  page: string;
  host: string;
}

export interface DashboardDailyTable {
  site_id: string;
  day: string;
  entry_host: string;
  entry_group: string;
  referrer: string;
  source: string;
  medium: string;
  kind: string;
  value: string;
  sessions: number;
  visitors: number;
  views: number;
  engaged: number;
  seconds: number;
  key_events: number;
  interest_sum: number;
  interest_count: number;
  zero_sessions: number;
  repeat_sessions: number;
}

/** Advertising costs per site, UTC day and campaign (UTM triple in lower case, '' when not set). */
export interface CampaignCostsTable {
  site_id: string;
  day: string;
  source: string;
  medium: string;
  campaign: string;
  currency: string;
  cost: number;
}
