-- Migration 0002 (SQLite / Cloudflare D1). Twin: ../postgres/0002_sessions_and_salts.sql
--
-- events.session_id: daily session ID from @casoon/trackr (salted hash, 16 hex characters).
-- salts: the secret daily salt per site. A row lives one day; the store deletes salts of
-- earlier days whenever it creates a new one. Never export or log this table.

ALTER TABLE events ADD COLUMN session_id TEXT;

CREATE INDEX IF NOT EXISTS idx_events_site_session ON events (site_id, session_id);

CREATE TABLE IF NOT EXISTS salts (
  site_id  TEXT NOT NULL,
  day      TEXT NOT NULL,
  salt     TEXT NOT NULL,
  PRIMARY KEY (site_id, day)
);
