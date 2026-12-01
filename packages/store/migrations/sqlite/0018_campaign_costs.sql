-- Migration 0018 (SQLite / Cloudflare D1). Twin: ../postgres/0018_campaign_costs.sql
--
-- campaign_costs: advertising costs per site, UTC day and campaign, entered by the
-- operator (API or CSV). source, medium and campaign are lower case, '' when not set, and
-- match the visit's UTM parameters in lower case. Only sums; ROAS and cost per order are
-- computed when read. Costs are kept until the site is deleted.

CREATE TABLE IF NOT EXISTS campaign_costs (
  site_id   TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day       TEXT NOT NULL,
  source    TEXT NOT NULL,
  medium    TEXT NOT NULL,
  campaign  TEXT NOT NULL,
  currency  TEXT NOT NULL,
  cost      REAL NOT NULL,
  PRIMARY KEY (site_id, day, source, medium, campaign, currency)
);
