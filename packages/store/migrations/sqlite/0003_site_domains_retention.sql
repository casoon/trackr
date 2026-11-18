-- Migration 0003 (SQLite / Cloudflare D1). Twin: ../postgres/0003_site_domains_retention.sql
--
-- site_domains: further domains a site may send from, besides sites.domain
-- (e.g. a second shop domain or a staging host). Subdomains of any of them are allowed.
-- sites.retention_days: how long raw events of the site are kept (default 60).

CREATE TABLE IF NOT EXISTS site_domains (
  site_id  TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  domain   TEXT NOT NULL,
  PRIMARY KEY (site_id, domain)
);

ALTER TABLE sites ADD COLUMN retention_days INTEGER NOT NULL DEFAULT 60;
