CREATE TABLE site_gsc_config (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  property_url TEXT NOT NULL,
  credentials_enc TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  start_day TEXT NOT NULL,
  last_synced_day TEXT,
  last_attempt_at TEXT,
  sync_error TEXT,
  version TEXT NOT NULL,
  lease_token TEXT,
  lease_until BIGINT NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE gsc_site_daily (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  property_url TEXT NOT NULL,
  day TEXT NOT NULL,
  search_type TEXT NOT NULL,
  clicks BIGINT NOT NULL,
  impressions BIGINT NOT NULL,
  position_sum DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (site_id, property_url, search_type, day)
);

CREATE TABLE gsc_query_daily (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  property_url TEXT NOT NULL,
  day TEXT NOT NULL,
  row_index INTEGER NOT NULL,
  query TEXT NOT NULL,
  country TEXT NOT NULL,
  device TEXT NOT NULL,
  query_type TEXT NOT NULL,
  clicks BIGINT NOT NULL,
  impressions BIGINT NOT NULL,
  position_sum DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (site_id, property_url, day, row_index)
);

CREATE TABLE gsc_page_daily (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  property_url TEXT NOT NULL,
  day TEXT NOT NULL,
  row_index INTEGER NOT NULL,
  page TEXT NOT NULL,
  host TEXT NOT NULL,
  clicks BIGINT NOT NULL,
  impressions BIGINT NOT NULL,
  position_sum DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (site_id, property_url, day, row_index)
);
