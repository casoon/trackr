CREATE TABLE site_rules (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  rules TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE events ADD COLUMN is_key_event INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN page_path TEXT;
ALTER TABLE events ADD COLUMN content_group TEXT;
ALTER TABLE events ADD COLUMN business_relevant INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN intent TEXT;
ALTER TABLE events ADD COLUMN interest_score INTEGER;

-- Existing pageviews can still match a path-based funnel.
UPDATE events SET page_path = split_part(split_part(url, '?', 1), '#', 1) WHERE type = 'pageview' AND substr(url, 1, 1) = '/';

ALTER TABLE ecommerce_events ADD COLUMN session_id TEXT;
ALTER TABLE ecommerce_events ADD COLUMN is_key_event INTEGER NOT NULL DEFAULT 0;

CREATE TABLE funnel_daily (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  funnel_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  sessions BIGINT NOT NULL,
  PRIMARY KEY (site_id, day, funnel_id, revision, step_index)
);

CREATE TABLE business_daily (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  dimension TEXT NOT NULL,
  value TEXT NOT NULL,
  pageviews BIGINT NOT NULL,
  key_events BIGINT NOT NULL,
  interest_sum BIGINT NOT NULL,
  interest_count BIGINT NOT NULL,
  PRIMARY KEY (site_id, day, dimension, value)
);

CREATE TABLE business_archive (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  PRIMARY KEY (site_id, day)
);

CREATE VIEW site_funnel_steps AS
SELECT r.site_id, f.value ->> 'id' AS funnel_id, f.value ->> 'revision' AS revision,
  CAST(step.ordinal - 1 AS INTEGER) AS step_index, step.value ->> 'type' AS kind,
  step.value ->> 'field' AS field, needle.value AS needle
FROM site_rules r
CROSS JOIN LATERAL jsonb_array_elements(r.rules::jsonb -> 'funnels') f(value)
CROSS JOIN LATERAL jsonb_array_elements(f.value -> 'steps') WITH ORDINALITY step(value, ordinal)
CROSS JOIN LATERAL jsonb_array_elements_text(step.value -> 'match') needle(value)
UNION ALL
SELECT s.id, 'shop', 'standard-1', 0, 'ecommerce', NULL, 'product_view' FROM sites s
UNION ALL
SELECT s.id, 'shop', 'standard-1', 1, 'ecommerce', NULL, 'add_to_cart' FROM sites s
UNION ALL
SELECT s.id, 'shop', 'standard-1', 2, 'ecommerce', NULL, 'checkout' FROM sites s
UNION ALL
SELECT s.id, 'shop', 'standard-1', 3, 'ecommerce', NULL, 'purchase' FROM sites s;

-- Keep the report queries in sync with packages/store/src/business.ts.
CREATE OR REPLACE FUNCTION trackr_business_rollup(p_site TEXT, p_day TEXT, p_archive BOOLEAN) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  d0 BIGINT := (EXTRACT(EPOCH FROM (p_day::date)::timestamp AT TIME ZONE 'UTC') * 1000)::BIGINT;
BEGIN
  IF p_archive AND EXISTS (SELECT 1 FROM business_archive WHERE site_id = p_site AND day = p_day) THEN RETURN; END IF;

  WITH scope AS (SELECT p_site AS site_id, d0 AS starts, d0 + 86400000 AS ends), visits AS (
    SELECT e.type, e.name, e.is_key_event, e.content_group, e.intent, e.business_relevant, e.page_path, e.interest_score
    FROM events e JOIN scope w ON w.site_id = e.site_id
    WHERE e.type IN ('pageview', 'event') AND e.ts >= w.starts AND e.ts < w.ends
  ),
  dimensions AS (
    SELECT 'content_group' AS dimension, content_group AS value, type, is_key_event, interest_score FROM visits WHERE content_group IS NOT NULL
    UNION ALL
    SELECT 'intent', intent, type, is_key_event, interest_score FROM visits WHERE intent IS NOT NULL
    UNION ALL
    SELECT 'business_page', page_path, type, is_key_event, interest_score FROM visits WHERE business_relevant = 1 AND page_path IS NOT NULL
    UNION ALL
    SELECT 'interest', '', type, 0, interest_score FROM visits WHERE type = 'pageview' AND interest_score IS NOT NULL
    UNION ALL
    SELECT 'key_event', name, type, is_key_event, NULL FROM visits WHERE is_key_event = 1 AND name IS NOT NULL
  ),
  combined AS (
    SELECT dimension, value, type, is_key_event, interest_score FROM dimensions
    UNION ALL
    SELECT 'key_event', e.event_type, 'event', 1, NULL
    FROM ecommerce_events e JOIN scope w ON w.site_id = e.site_id
    WHERE e.is_key_event = 1 AND e.ts >= w.starts AND e.ts < w.ends
  ), result AS (SELECT dimension, value,
    SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) AS pageviews,
    SUM(is_key_event) AS key_events,
    SUM(CASE WHEN type = 'pageview' THEN COALESCE(interest_score, 0) ELSE 0 END) AS interest_sum,
    COUNT(CASE WHEN type = 'pageview' THEN interest_score END) AS interest_count
  FROM combined GROUP BY dimension, value)
  INSERT INTO business_daily (site_id, day, dimension, value, pageviews, key_events, interest_sum, interest_count)
  SELECT p_site, p_day, dimension, value, pageviews, key_events, interest_sum, interest_count FROM result
  ON CONFLICT (site_id, day, dimension, value) DO UPDATE SET pageviews = excluded.pageviews,
    key_events = excluded.key_events, interest_sum = excluded.interest_sum, interest_count = excluded.interest_count;

  WITH RECURSIVE scope AS (SELECT p_site AS site_id, d0 AS starts, d0 + 86400000 AS ends), steps AS (
    SELECT f.* FROM site_funnel_steps f JOIN scope w ON w.site_id = f.site_id
  ),
  flow AS (
    SELECT e.session_id || ':' || CAST(CAST(e.ts / 86400000 AS BIGINT) AS TEXT) AS session_id, e.ts, 0 AS stream, e.id, e.type AS kind, e.name,
      e.page_path, e.content_group
    FROM events e JOIN scope w ON w.site_id = e.site_id
    WHERE e.session_id IS NOT NULL AND e.ts >= w.starts AND e.ts < w.ends
    UNION ALL
    SELECT e.session_id || ':' || CAST(CAST(e.ts / 86400000 AS BIGINT) AS TEXT), e.ts, 1, e.id, 'ecommerce', e.event_type, NULL, NULL
    FROM ecommerce_events e JOIN scope w ON w.site_id = e.site_id
    WHERE e.session_id IS NOT NULL AND e.ts >= w.starts AND e.ts < w.ends
  ),
  gaps AS (
    SELECT flow.*, CASE WHEN ts - LAG(ts) OVER (
       PARTITION BY session_id ORDER BY ts, stream, id
    ) <= 1800000 THEN 0 ELSE 1 END AS starts
    FROM flow
  ),
  visits AS (
    SELECT gaps.*, SUM(starts) OVER (
      PARTITION BY session_id ORDER BY ts, stream, id ROWS UNBOUNDED PRECEDING
    ) AS visit
    FROM gaps
  ),
  ordered AS (
    SELECT visits.*, ROW_NUMBER() OVER (PARTITION BY session_id, visit ORDER BY ts, stream, id) AS position
    FROM visits
  ),
  matches AS (
    SELECT DISTINCT o.session_id, o.visit, o.position, s.funnel_id, s.revision, s.step_index
    FROM ordered o JOIN steps s ON s.kind = o.kind AND CASE
      WHEN s.field = 'content_group' THEN s.needle = o.content_group
      WHEN o.kind <> 'pageview' THEN s.needle = o.name
      WHEN substr(s.needle, length(s.needle), 1) = '*' THEN
        substr(o.page_path, 1, length(s.needle) - 1) = substr(s.needle, 1, length(s.needle) - 1)
      ELSE s.needle = o.page_path
    END
  ),
  lengths AS (
    SELECT funnel_id, revision, MAX(step_index) + 1 AS total FROM steps GROUP BY funnel_id, revision
  ),
  walk AS (
    SELECT m.session_id, m.visit, m.funnel_id, m.revision, MIN(m.position) AS position,
      1 AS progress, l.total
    FROM matches m JOIN lengths l ON l.funnel_id = m.funnel_id AND l.revision = m.revision
    WHERE m.step_index = 0
    GROUP BY m.session_id, m.visit, m.funnel_id, m.revision, l.total
    UNION ALL
    SELECT w.session_id, w.visit, w.funnel_id, w.revision, o.position,
      w.progress + CASE WHEN hit.step_index IS NULL THEN 0 ELSE 1 END, w.total
    FROM walk w JOIN ordered o ON o.session_id = w.session_id AND o.visit = w.visit
      AND o.position = w.position + 1
    LEFT JOIN matches hit ON hit.session_id = o.session_id AND hit.visit = o.visit AND hit.position = o.position
      AND hit.funnel_id = w.funnel_id AND hit.revision = w.revision AND hit.step_index = w.progress
    WHERE w.progress < w.total
  ),
  reached AS (
    SELECT session_id, visit, funnel_id, revision, MAX(progress) AS progress
    FROM walk GROUP BY session_id, visit, funnel_id, revision
  ),
  step_indices AS (
    SELECT DISTINCT funnel_id, revision, step_index FROM steps
  ), result AS (SELECT s.funnel_id, s.revision, s.step_index, COUNT(*) AS sessions
  FROM step_indices s JOIN reached r ON r.funnel_id = s.funnel_id AND r.revision = s.revision
    AND s.step_index < r.progress
  GROUP BY s.funnel_id, s.revision, s.step_index)
  INSERT INTO funnel_daily (site_id, day, funnel_id, revision, step_index, sessions)
  SELECT p_site, p_day, funnel_id, revision, step_index, sessions FROM result
  ON CONFLICT (site_id, day, funnel_id, revision, step_index) DO UPDATE SET sessions = excluded.sessions;

  IF p_archive THEN
    INSERT INTO business_archive (site_id, day) VALUES (p_site, p_day) ON CONFLICT DO NOTHING;
  END IF;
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
    PERFORM trackr_business_rollup(s.id,
      to_char(to_timestamp((today0 - 86400000) / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD'), FALSE);
    PERFORM trackr_rollup(s.id, to_char(to_timestamp((today0 - 86400000) / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD'));
    cutoff := today0 - s.retention_days::BIGINT * 86400000;
    FOR d IN
      SELECT day FROM (
        SELECT to_char(to_timestamp(ts / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
        FROM events WHERE site_id = s.id AND ts < cutoff
        UNION
        SELECT to_char(to_timestamp(ts / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
        FROM ecommerce_events WHERE site_id = s.id AND ts < cutoff
      ) activity WHERE NOT EXISTS (
        SELECT 1 FROM business_archive a WHERE a.site_id = s.id AND a.day = activity.day
      )
    LOOP
      PERFORM trackr_business_rollup(s.id, d, TRUE);
    END LOOP;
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
