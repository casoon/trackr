-- Migration 0008 (SQLite / Cloudflare D1). Twin: ../postgres/0008_login_failures.sql
--
-- login_failures: one row per failed sign-in, for the login throttle. key is
-- 'email:' or 'ip:' followed by a SHA-256 (hex) — of the lower-case email, or of the
-- IP with the day's secret salt, never the IP itself. ts in Unix milliseconds; the
-- store deletes rows older than a day whenever it records a failure.

CREATE TABLE IF NOT EXISTS login_failures (
  key  TEXT NOT NULL,
  ts   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_failures_key_ts ON login_failures (key, ts);
