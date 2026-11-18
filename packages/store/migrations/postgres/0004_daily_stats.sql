-- Migration 0004 (Postgres). Twin: ../sqlite/0004_daily_stats.sql
--
-- daily_stats: daily totals per site, kept after the raw events are deleted.
-- One row per site, UTC day, dimension and value; dimension 'total' (value '') holds the
-- day's totals, the others (page, referrer, country, device, browser, os, utm, event)
-- one row per value. source 'trackr' is computed from events; imports (GA4) use their own.
-- Visitors are distinct daily session IDs, so they add up across days but are not unique
-- across days. duration_sum / duration_count give the average engagement time.
--
-- trackr_rollup(site, day) computes one day; trackr_maintain() rolls up yesterday for
-- every site, then rolls up and deletes raw events older than sites.retention_days.
-- The store calls both; with pg_cron:
--   SELECT cron.schedule('trackr-maintain', '15 2 * * *', 'SELECT trackr_maintain()');
-- On SQLite / D1 the store runs the same steps itself (packages/store/src/daily.ts):
-- change both together.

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

CREATE OR REPLACE FUNCTION trackr_rollup(p_site TEXT, p_day TEXT) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  d0 BIGINT := (EXTRACT(EPOCH FROM (p_day::date)::timestamp AT TIME ZONE 'UTC') * 1000)::BIGINT;
  d1 BIGINT := d0 + 86400000;
BEGIN
  DELETE FROM daily_stats WHERE site_id = p_site AND day = p_day AND source = 'trackr';

  INSERT INTO daily_stats (site_id, day, dimension, value, source, visitors, sessions,
                           pageviews, bounces, events, duration_sum, duration_count)
  WITH pv AS (
    SELECT id, ts, url, referrer, props,
      COALESCE(session_id, 'e' || CAST(id AS TEXT)) AS vk,
      CAST(trunc(CAST(props #>> '{engagement_seconds}' AS DOUBLE PRECISION)) AS BIGINT) AS eng
    FROM events
    WHERE site_id = p_site AND ts >= d0 AND ts < d1 AND type = 'pageview'
  ),
  gaps AS (
    SELECT id, ts, vk,
      CASE WHEN ts - LAG(ts) OVER (PARTITION BY vk ORDER BY ts, id) <= 1800000 THEN 0 ELSE 1 END AS starts
    FROM pv
  ),
  numbered AS (
    SELECT vk, SUM(starts) OVER (PARTITION BY vk ORDER BY ts, id ROWS UNBOUNDED PRECEDING) AS sn
    FROM gaps
  ),
  sess AS (
    SELECT vk, sn, COUNT(*) AS pages FROM numbered GROUP BY vk, sn
  ),
  dims AS (
    -- Cross join instead of one UNION ALL per dimension, as in the SQLite version
    -- (D1 allows at most five terms in a compound SELECT)
    SELECT d.dimension,
      CASE d.dimension
        WHEN 'page' THEN url
        WHEN 'referrer' THEN COALESCE(referrer, 'direct')
        WHEN 'country' THEN props #>> '{country}'
        WHEN 'device' THEN COALESCE(props #>> '{device,type}', 'unknown')
        WHEN 'browser' THEN COALESCE(props #>> '{device,browser}', 'Other')
        WHEN 'os' THEN COALESCE(props #>> '{device,os}', 'Other')
        WHEN 'utm' THEN
          CASE WHEN props #>> '{utm,source}' IS NOT NULL THEN
            COALESCE(props #>> '{utm,source}', '') || chr(9) ||
            COALESCE(props #>> '{utm,medium}', '') || chr(9) ||
            COALESCE(props #>> '{utm,campaign}', '')
          END
      END AS value,
      vk, eng
    FROM pv CROSS JOIN (
      SELECT column1 AS dimension
      FROM (VALUES ('page'), ('referrer'), ('country'), ('device'), ('browser'), ('os'), ('utm')) v
    ) d
  )
  SELECT p_site, p_day, 'total', '', 'trackr',
    (SELECT COUNT(DISTINCT vk) FROM pv),
    (SELECT COUNT(*) FROM sess),
    (SELECT COUNT(*) FROM pv),
    (SELECT COUNT(*) FROM sess WHERE pages = 1),
    (SELECT COUNT(*) FROM events WHERE site_id = p_site AND ts >= d0 AND ts < d1 AND type = 'event'),
    (SELECT COALESCE(SUM(eng), 0) FROM pv),
    (SELECT COUNT(eng) FROM pv)
  UNION ALL
  SELECT p_site, p_day, dimension, value, 'trackr', COUNT(DISTINCT vk), 0, COUNT(*), 0, 0,
    COALESCE(SUM(eng), 0), COUNT(eng)
  FROM dims WHERE value IS NOT NULL GROUP BY dimension, value
  UNION ALL
  SELECT p_site, p_day, 'event', name, 'trackr', COUNT(DISTINCT session_id), 0, 0, 0, COUNT(*), 0, 0
  FROM events
  WHERE site_id = p_site AND ts >= d0 AND ts < d1 AND type = 'event' AND name IS NOT NULL
  GROUP BY name;
END;
$$;

CREATE OR REPLACE FUNCTION trackr_maintain(
  p_now BIGINT DEFAULT (EXTRACT(EPOCH FROM now()) * 1000)::BIGINT
) RETURNS BIGINT
LANGUAGE plpgsql AS $$
DECLARE
  s RECORD;
  d TEXT;
  today0 BIGINT := p_now - (p_now % 86400000);
  cutoff BIGINT;
  n BIGINT;
  deleted BIGINT := 0;
BEGIN
  FOR s IN SELECT id, retention_days FROM sites ORDER BY id LOOP
    PERFORM trackr_rollup(s.id, to_char(to_timestamp((today0 - 86400000) / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD'));
    cutoff := today0 - s.retention_days::BIGINT * 86400000;
    FOR d IN
      SELECT DISTINCT to_char(to_timestamp(ts / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD')
      FROM events WHERE site_id = s.id AND ts < cutoff
    LOOP
      PERFORM trackr_rollup(s.id, d);
    END LOOP;
    DELETE FROM events WHERE site_id = s.id AND ts < cutoff;
    GET DIAGNOSTICS n = ROW_COUNT;
    deleted := deleted + n;
  END LOOP;
  RETURN deleted;
END;
$$;
