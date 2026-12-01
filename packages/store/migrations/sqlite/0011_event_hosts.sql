-- Migration 0011 (SQLite/D1). Twin: ../postgres/0011_event_hosts.sql

ALTER TABLE events ADD COLUMN host TEXT;
CREATE INDEX idx_events_site_host_ts ON events (site_id, host, ts);
