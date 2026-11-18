-- Migration 0005 (SQLite / Cloudflare D1). Twin: ../postgres/0005_site_secrets.sql
--
-- site_secrets: SHA-256 (hex) of the secrets that may forward events of a site with the
-- visitor's IP, User-Agent and country (forwarding mode of @casoon/trackr). Only the hash
-- is stored; several rows per site allow rotation.

CREATE TABLE IF NOT EXISTS site_secrets (
  site_id      TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  secret_hash  TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (site_id, secret_hash)
);
