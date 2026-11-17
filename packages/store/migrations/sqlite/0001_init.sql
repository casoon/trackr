-- Migration 0001 (SQLite / Cloudflare D1). The Postgres twin is ../postgres/0001_init.sql:
-- keep both in step, same tables, columns and meaning.
--
-- Conventions:
--   ids          TEXT (UUID strings, set explicitly; SQLite has no gen_random_uuid())
--   ts           INTEGER, Unix milliseconds (as sent by the tracker)
--   created_at   TEXT, ISO 8601 UTC with milliseconds (2026-10-26T12:00:00.000Z),
--                the same string a Postgres timestamp serialises to in JSON
--   props        TEXT holding a JSON object, read with json_extract()
--   money        REAL (Postgres DECIMAL(10,2))

CREATE TABLE IF NOT EXISTS sites (
  id          TEXT    PRIMARY KEY NOT NULL,
  name        TEXT    NOT NULL,
  domain      TEXT    NOT NULL UNIQUE,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Events: all analytics events (pageviews + custom)
-- device, browser, os, utm, country are stored in props (JSON) for flexibility
CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id     TEXT    NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  type        TEXT    NOT NULL CHECK (type IN ('pageview', 'event')),
  name        TEXT,
  url         TEXT    NOT NULL,
  referrer    TEXT,
  props       TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(props)),
  ts          INTEGER NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_events_site_ts ON events (site_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_type    ON events (type);
CREATE INDEX IF NOT EXISTS idx_events_url     ON events (url);
-- Replaces the Postgres GIN index on props for the one JSON lookup used in a join
CREATE INDEX IF NOT EXISTS idx_events_link_code
  ON events (json_extract(props, '$.link_code'));

-- Link tracking
CREATE TABLE IF NOT EXISTS links (
  code        TEXT    PRIMARY KEY NOT NULL,
  site_id     TEXT    NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  url         TEXT    NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_links_site_id    ON links (site_id);
CREATE INDEX IF NOT EXISTS idx_links_created_at ON links (created_at DESC);

-- E-commerce events
CREATE TABLE IF NOT EXISTS ecommerce_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id          TEXT    NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  event_type       TEXT    NOT NULL
                     CHECK (event_type IN ('product_view', 'add_to_cart', 'checkout', 'purchase')),
  product_id       TEXT,
  product_name     TEXT,
  product_category TEXT,
  product_price    REAL,
  quantity         INTEGER DEFAULT 1,
  currency         TEXT    DEFAULT 'EUR' CHECK (currency IS NULL OR length(currency) <= 3),
  cart_value       REAL,
  order_id         TEXT,
  revenue          REAL,
  props            TEXT    CHECK (props IS NULL OR json_valid(props)),
  ts               INTEGER NOT NULL,
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ecom_site_event ON ecommerce_events (site_id, event_type);
CREATE INDEX IF NOT EXISTS idx_ecom_product_id ON ecommerce_events (product_id);
CREATE INDEX IF NOT EXISTS idx_ecom_ts         ON ecommerce_events (ts DESC);
CREATE INDEX IF NOT EXISTS idx_ecom_order_id   ON ecommerce_events (order_id) WHERE order_id IS NOT NULL;
