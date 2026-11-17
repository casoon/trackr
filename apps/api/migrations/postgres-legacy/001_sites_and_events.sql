-- Migration 001: Core tables — sites and events
-- Consolidates schema.sql, schema-migrate.sql, schema-updated.sql, schema-sprint3.sql

CREATE TABLE IF NOT EXISTS sites (
  id          UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  name        VARCHAR(255) NOT NULL,
  domain      VARCHAR(255) NOT NULL UNIQUE,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Events: all analytics events (pageviews + custom)
-- device, browser, os, utm, country stored in props JSONB for flexibility
CREATE TABLE IF NOT EXISTS events (
  id          SERIAL       PRIMARY KEY,
  site_id     UUID         NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  type        VARCHAR(50)  NOT NULL CHECK (type IN ('pageview', 'event')),
  name        VARCHAR(255),
  url         TEXT         NOT NULL,
  referrer    TEXT,
  props       JSONB        NOT NULL DEFAULT '{}',
  ts          BIGINT       NOT NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for common analytics queries
CREATE INDEX IF NOT EXISTS idx_events_site_ts     ON events (site_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_type        ON events (type);
CREATE INDEX IF NOT EXISTS idx_events_url         ON events (url);
CREATE INDEX IF NOT EXISTS idx_events_props       ON events USING GIN (props);
