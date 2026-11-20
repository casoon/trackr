-- Migration 0009 (SQLite / Cloudflare D1). Twin: ../postgres/0009_engagement.sql
--
-- events.type also takes 'engagement': the seconds a page was visible (props.seconds),
-- sent by the client when the page is hidden. SQLite cannot change a CHECK constraint, so
-- the table is rebuilt with the same columns, ids and indexes.

CREATE TABLE events_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id     TEXT    NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  type        TEXT    NOT NULL CHECK (type IN ('pageview', 'event', 'engagement')),
  name        TEXT,
  url         TEXT    NOT NULL,
  referrer    TEXT,
  props       TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(props)),
  ts          INTEGER NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  session_id  TEXT
);

INSERT INTO events_new (id, site_id, type, name, url, referrer, props, ts, created_at, session_id)
  SELECT id, site_id, type, name, url, referrer, props, ts, created_at, session_id FROM events;

DROP TABLE events;
ALTER TABLE events_new RENAME TO events;

CREATE INDEX IF NOT EXISTS idx_events_site_ts ON events (site_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_type    ON events (type);
CREATE INDEX IF NOT EXISTS idx_events_url     ON events (url);
CREATE INDEX IF NOT EXISTS idx_events_link_code
  ON events (json_extract(props, '$.link_code'));
CREATE INDEX IF NOT EXISTS idx_events_site_session ON events (site_id, session_id);
