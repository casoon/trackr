CREATE TABLE daily_bots (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  host TEXT NOT NULL,
  bot_category TEXT NOT NULL,
  bot_name TEXT NOT NULL,
  hits BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day, host, bot_category, bot_name)
);

-- The SQLite counterpart of this rollup lives in packages/store/src/daily.ts.
CREATE OR REPLACE FUNCTION trackr_rollup(p_site TEXT, p_day TEXT) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  d0 BIGINT := (EXTRACT(EPOCH FROM (p_day::date)::timestamp AT TIME ZONE 'UTC') * 1000)::BIGINT;
  d1 BIGINT := d0 + 86400000;
BEGIN
  DELETE FROM daily_stats WHERE site_id = p_site AND day = p_day AND source = 'trackr';

  INSERT INTO daily_stats (site_id, day, dimension, value, source, visitors, sessions,
                           pageviews, bounces, events, duration_sum, duration_count)
  WITH ev AS (
    SELECT id, ts, type, name, url, host, referrer, props,
      COALESCE(session_id, 'e' || CAST(id AS TEXT)) AS vk,
      CASE WHEN type = 'engagement'
        THEN CAST(trunc(CAST(props #>> '{seconds}' AS DOUBLE PRECISION)) AS BIGINT) END AS eng
    FROM events
    WHERE site_id = p_site AND ts >= d0 AND ts < d1
  ),
  gaps AS (
    SELECT ev.*,
      CASE WHEN ts - LAG(ts) OVER (PARTITION BY vk ORDER BY ts, id) <= 1800000 THEN 0 ELSE 1 END AS starts
    FROM ev
  ),
  numbered AS (
    SELECT gaps.*, SUM(starts) OVER (PARTITION BY vk ORDER BY ts, id ROWS UNBOUNDED PRECEDING) AS sn
    FROM gaps
  ),
  pv AS (SELECT * FROM numbered WHERE type = 'pageview'),
  sess AS (
    SELECT vk, sn,
      SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) AS pages,
      SUM(CASE WHEN type = 'event' THEN 1 ELSE 0 END) AS events,
      COALESCE(SUM(eng), 0) AS seconds
    FROM numbered GROUP BY vk, sn
    HAVING SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) > 0
  ),
  landing AS (
    SELECT vk, sn, host, url, referrer, props FROM (
      SELECT vk, sn, host, url, referrer, props,
        ROW_NUMBER() OVER (PARTITION BY vk, sn ORDER BY ts, id) AS rn
      FROM pv
    ) f WHERE rn = 1
  ),
  dims AS (
    SELECT d.dimension,
      CASE WHEN type = 'engagement' AND d.dimension NOT IN ('page', 'host', 'host_page') THEN NULL ELSE
        CASE d.dimension
          WHEN 'page' THEN url
          WHEN 'host' THEN host
          WHEN 'host_page' THEN host || chr(9) || url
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
        END
      END AS value,
      vk, type, eng
    FROM numbered CROSS JOIN (
      SELECT column1 AS dimension
      FROM (VALUES ('page'), ('host'), ('host_page'), ('referrer'), ('country'), ('device'), ('browser'), ('os'), ('utm')) v
    ) d
    WHERE type IN ('pageview', 'engagement')
  )
  SELECT p_site, p_day, 'total', '', 'trackr',
    (SELECT COUNT(DISTINCT vk) FROM pv),
    (SELECT COUNT(*) FROM sess),
    (SELECT COUNT(*) FROM pv),
    (SELECT COUNT(*) FROM sess WHERE pages < 2 AND events = 0 AND seconds <= 10),
    (SELECT COUNT(*) FROM numbered WHERE type = 'event'),
    (SELECT COALESCE(SUM(seconds), 0) FROM sess),
    (SELECT COUNT(*) FROM sess)
  UNION ALL
  SELECT p_site, p_day, dimension, value, 'trackr',
    COUNT(DISTINCT CASE WHEN type = 'pageview' THEN vk END), 0,
    SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END), 0, 0,
    COALESCE(SUM(eng), 0), SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END)
  FROM dims WHERE value IS NOT NULL GROUP BY dimension, value
  HAVING SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) > 0
  UNION ALL
  SELECT p_site, p_day, 'source',
    COALESCE(l.referrer, '') || chr(9) || COALESCE(l.props #>> '{utm,source}', '') || chr(9) ||
      COALESCE(l.props #>> '{utm,medium}', '') || chr(9) || COALESCE(l.props #>> '{utm,campaign}', ''),
    'trackr', COUNT(DISTINCT s.vk), COUNT(*), 0,
    SUM(CASE WHEN s.pages < 2 AND s.events = 0 AND s.seconds <= 10 THEN 1 ELSE 0 END), 0, 0, 0
  FROM sess s JOIN landing l ON l.vk = s.vk AND l.sn = s.sn
  GROUP BY 4
  UNION ALL
  SELECT p_site, p_day, 'event', name, 'trackr', COUNT(DISTINCT vk), 0, 0, 0, COUNT(*), 0, 0
  FROM numbered WHERE type = 'event' AND name IS NOT NULL
  GROUP BY name
  UNION ALL
  SELECT p_site, p_day, 'landing_page', COALESCE(host, '') || chr(9) || url,
    'trackr', 0, COUNT(*), 0, 0, 0, 0, 0
  FROM landing GROUP BY 4
  UNION ALL
  SELECT p_site, p_day, 'host_transition', from_host || chr(9) || host,
    'trackr', 0, 0, 0, 0, COUNT(*), 0, 0
  FROM (
    SELECT host, LAG(host) OVER (PARTITION BY vk, sn ORDER BY ts, id) AS from_host
    FROM pv
  ) steps
  WHERE from_host <> host
  GROUP BY 4
  UNION ALL
  SELECT p_site, p_day, 'quality',
    CAST(json_build_array(l.host, l.props #>> '{country}', l.referrer,
      l.props #>> '{utm,source}', l.props #>> '{utm,medium}') AS TEXT),
    'trackr', 0, COUNT(*), SUM(s.pages),
    SUM(CASE WHEN s.pages < 2 AND s.events = 0 AND s.seconds <= 10 THEN 1 ELSE 0 END),
    SUM(CASE WHEN s.pages = 1 AND s.seconds = 0 THEN 1 ELSE 0 END),
    SUM(s.seconds), 0
  FROM sess s JOIN landing l ON l.vk = s.vk AND l.sn = s.sn
  GROUP BY 4;
END;
$$;
