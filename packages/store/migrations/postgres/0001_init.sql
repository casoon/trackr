-- Migration 0001 (Postgres). The SQLite / D1 twin is ../sqlite/0001_init.sql:
-- keep both in step, same tables, columns and meaning.
--
-- Conventions shared with SQLite:
--   ids          TEXT (UUID strings, set explicitly)
--   ts           BIGINT, Unix milliseconds (as sent by the tracker)
--   created_at   TEXT, ISO 8601 UTC with milliseconds (2026-10-26T12:00:00.000Z)
--   props        JSONB here, JSON text in SQLite
--   money        DOUBLE PRECISION (SQLite REAL)

CREATE TABLE IF NOT EXISTS sites (
  id          TEXT    PRIMARY KEY NOT NULL,
  name        TEXT    NOT NULL,
  domain      TEXT    NOT NULL UNIQUE,
  created_at  TEXT    NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
);

CREATE TABLE IF NOT EXISTS events (
  id          BIGINT  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id     TEXT    NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  type        TEXT    NOT NULL CHECK (type IN ('pageview', 'event')),
  name        TEXT,
  url         TEXT    NOT NULL,
  referrer    TEXT,
  props       JSONB   NOT NULL DEFAULT '{}',
  ts          BIGINT  NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
);

CREATE INDEX IF NOT EXISTS idx_events_site_ts   ON events (site_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_type      ON events (type);
CREATE INDEX IF NOT EXISTS idx_events_url       ON events (url);
CREATE INDEX IF NOT EXISTS idx_events_link_code ON events ((props ->> 'link_code'));

CREATE TABLE IF NOT EXISTS links (
  code        TEXT    PRIMARY KEY NOT NULL,
  site_id     TEXT    NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  url         TEXT    NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
);

CREATE INDEX IF NOT EXISTS idx_links_site_id    ON links (site_id);
CREATE INDEX IF NOT EXISTS idx_links_created_at ON links (created_at DESC);

CREATE TABLE IF NOT EXISTS ecommerce_events (
  id               BIGINT  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id          TEXT    NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  event_type       TEXT    NOT NULL
                     CHECK (event_type IN ('product_view', 'add_to_cart', 'checkout', 'purchase')),
  product_id       TEXT,
  product_name     TEXT,
  product_category TEXT,
  product_price    DOUBLE PRECISION,
  quantity         INTEGER DEFAULT 1,
  currency         TEXT    DEFAULT 'EUR' CHECK (currency IS NULL OR length(currency) <= 3),
  cart_value       DOUBLE PRECISION,
  order_id         TEXT,
  revenue          DOUBLE PRECISION,
  props            JSONB,
  ts               BIGINT  NOT NULL,
  created_at       TEXT    NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
);

CREATE INDEX IF NOT EXISTS idx_ecom_site_event ON ecommerce_events (site_id, event_type);
CREATE INDEX IF NOT EXISTS idx_ecom_product_id ON ecommerce_events (product_id);
CREATE INDEX IF NOT EXISTS idx_ecom_ts         ON ecommerce_events (ts DESC);
CREATE INDEX IF NOT EXISTS idx_ecom_order_id   ON ecommerce_events (order_id) WHERE order_id IS NOT NULL;
