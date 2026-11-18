-- Migration 0004 (SQLite / Cloudflare D1). Twin: ../postgres/0004_daily_stats.sql
--
-- daily_stats: daily totals per site, kept after the raw events are deleted.
-- One row per site, UTC day, dimension and value; dimension 'total' (value '') holds the
-- day's totals, the others (page, referrer, country, device, browser, os, utm, event)
-- one row per value. source 'trackr' is computed from events; imports (GA4) use their own.
-- Visitors are distinct daily session IDs, so they add up across days but are not unique
-- across days. duration_sum / duration_count give the average engagement time.

CREATE TABLE IF NOT EXISTS daily_stats (
  site_id         TEXT    NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day             TEXT    NOT NULL,
  dimension       TEXT    NOT NULL,
  value           TEXT    NOT NULL,
  source          TEXT    NOT NULL DEFAULT 'trackr',
  visitors        INTEGER NOT NULL DEFAULT 0,
  sessions        INTEGER NOT NULL DEFAULT 0,
  pageviews       INTEGER NOT NULL DEFAULT 0,
  bounces         INTEGER NOT NULL DEFAULT 0,
  events          INTEGER NOT NULL DEFAULT 0,
  duration_sum    INTEGER NOT NULL DEFAULT 0,
  duration_count  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day, dimension, value, source)
);
