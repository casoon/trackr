-- Migration 002: Link tracking table
-- Run after 001_sites_and_events.sql

CREATE TABLE IF NOT EXISTS links (
  code        TEXT         PRIMARY KEY,
  site_id     UUID         NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  url         TEXT         NOT NULL,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_links_site_id    ON links (site_id);
CREATE INDEX IF NOT EXISTS idx_links_created_at ON links (created_at DESC);
