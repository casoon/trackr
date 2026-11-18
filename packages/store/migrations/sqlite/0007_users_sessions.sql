-- Migration 0007 (SQLite / Cloudflare D1). Twin: ../postgres/0007_users_sessions.sql
--
-- Portal accounts. users: email and PBKDF2 hash of the password; role 'admin' sees every
-- site, 'viewer' only the sites in user_sites. sessions: SHA-256 (hex) of the session
-- token in the login cookie, never the token itself; expires_at in Unix milliseconds.

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY NOT NULL,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sites (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_id  TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, site_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id_hash     TEXT PRIMARY KEY NOT NULL,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
