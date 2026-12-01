CREATE TABLE dashboard_daily (
  id BIGSERIAL PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  entry_host TEXT NOT NULL,
  entry_group TEXT NOT NULL,
  referrer TEXT NOT NULL,
  source TEXT NOT NULL,
  medium TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  sessions BIGINT NOT NULL,
  visitors BIGINT NOT NULL,
  views BIGINT NOT NULL,
  engaged BIGINT NOT NULL,
  seconds BIGINT NOT NULL,
  key_events BIGINT NOT NULL,
  interest_sum BIGINT NOT NULL,
  interest_count BIGINT NOT NULL,
  zero_sessions BIGINT NOT NULL,
  repeat_sessions BIGINT NOT NULL
);

CREATE INDEX idx_dashboard_daily_site_day ON dashboard_daily (site_id, day);

CREATE TABLE dashboard_days (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  PRIMARY KEY (site_id, day)
);

-- Keep the report query in sync with packages/store/src/dashboard.ts.
CREATE OR REPLACE FUNCTION trackr_dashboard_rollup(p_site TEXT, p_day TEXT) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  d0 BIGINT := (EXTRACT(EPOCH FROM (p_day::date)::timestamp AT TIME ZONE 'UTC') * 1000)::BIGINT;
BEGIN
  -- Serialize dashboard rollups for each site without blocking new events.
  PERFORM 1 FROM sites WHERE id = p_site FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM events
      WHERE site_id = p_site AND ts >= d0 AND ts < d0 + 86400000) THEN
    INSERT INTO dashboard_days (site_id, day) VALUES (p_site, p_day) ON CONFLICT DO NOTHING;
    RETURN;
  END IF;
  DELETE FROM dashboard_daily WHERE site_id = p_site AND day = p_day;
  INSERT INTO dashboard_daily (site_id, day, entry_host, entry_group, referrer, source, medium,
    kind, value, sessions, visitors, views, engaged, seconds, key_events, interest_sum, interest_count, zero_sessions, repeat_sessions)
  WITH ev AS (
      SELECT id, ts, type, name, url, host, referrer, props,
        COALESCE(page_path, url) AS page_path, content_group, intent, interest_score, is_key_event, business_relevant,
        COALESCE(session_id, 'e' || CAST(id AS TEXT)) || ':' || to_char(to_timestamp(ts / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS vk,
        CASE WHEN type = 'engagement' THEN CAST(trunc(CAST(props #>> '{seconds}' AS DOUBLE PRECISION)) AS BIGINT) END AS eng
      FROM events
      WHERE site_id = p_site AND ts >= d0 AND ts < d0 + 86400000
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
        SUM(is_key_event) AS session_key_events,
        COALESCE(SUM(eng), 0) AS seconds
      FROM numbered GROUP BY vk, sn
      HAVING SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) > 0
    ),
    landing AS (
      SELECT vk, sn, ts, host, url, referrer, props, page_path, content_group, intent, interest_score FROM (
        SELECT vk, sn, ts, host, url, referrer, props, page_path, content_group, intent, interest_score,
          ROW_NUMBER() OVER (PARTITION BY vk, sn ORDER BY ts, id) AS rn
        FROM pv
      ) f WHERE rn = 1
    ),
    anchor AS (
      SELECT l.vk, l.sn, to_char(to_timestamp(l.ts / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COALESCE(l.host, '') AS entry_host,
        COALESCE(l.content_group, '') AS entry_group, COALESCE(l.referrer, '') AS referrer,
        COALESCE(l.props #>> '{utm,source}', '') AS source,
        COALESCE(l.props #>> '{utm,medium}', '') AS medium,
        COALESCE(l.props #>> '{country}', '') AS country,
        l.url AS entry_url, l.intent, l.interest_score
      FROM landing l
    ),
    visits AS (
      SELECT a.*, s.pages, s.events, s.seconds, s.session_key_events,
        CASE WHEN s.pages >= 2 OR s.events > 0 OR s.seconds > 10 THEN 1 ELSE 0 END AS engaged
      FROM anchor a JOIN sess s ON s.vk = a.vk AND s.sn = a.sn
    ),
    steps AS (
      SELECT p.*, a.day, a.entry_host, a.entry_group, a.referrer AS session_referrer, a.source, a.medium,
        LAG(p.host) OVER (PARTITION BY p.vk, p.sn ORDER BY p.ts, p.id) AS previous_host,
        ROW_NUMBER() OVER (PARTITION BY p.vk, p.sn, p.host, p.page_path ORDER BY p.ts, p.id) AS first_at_page,
        a.engaged AS session_engaged, a.seconds AS session_seconds
      FROM pv p JOIN visits a ON a.vk = p.vk AND a.sn = p.sn
    ),
    visit_facts AS (
      SELECT day, entry_host, entry_group, referrer, source, medium, d.kind,
        CASE d.kind
          WHEN 'session' THEN country
          WHEN 'landing' THEN CAST(json_build_array(entry_host, entry_url) AS TEXT)
          WHEN 'intent' THEN intent
        END AS value,
        vk, sn, pages AS views, engaged, seconds,
        session_key_events AS key_events, COALESCE(interest_score, 0) AS interest_sum,
        CASE WHEN interest_score IS NULL THEN 0 ELSE 1 END AS interest_count, 1 AS counted_session,
        CASE WHEN pages = 1 AND seconds = 0 THEN 1 ELSE 0 END AS zero_sessions,
        CASE WHEN sn > 1 THEN 1 ELSE 0 END AS repeat_sessions
      FROM visits CROSS JOIN (
        SELECT column1 AS kind FROM (VALUES ('session'), ('landing'), ('intent')) v
      ) d
    ),
    page_facts AS (
      SELECT day, entry_host, entry_group, session_referrer AS referrer, source, medium, d.kind,
        CASE d.kind
          WHEN 'page' THEN CASE WHEN page_path IS NOT NULL THEN CAST(json_build_array(host, page_path, content_group, business_relevant) AS TEXT) END
          WHEN 'host' THEN host
          WHEN 'transition' THEN CASE WHEN previous_host <> host THEN CAST(json_build_array(previous_host, host) AS TEXT) END
        END AS value,
        vk, sn, 1 AS views,
        CASE WHEN first_at_page = 1 THEN session_engaged ELSE 0 END AS engaged,
        CASE WHEN first_at_page = 1 THEN session_seconds ELSE 0 END AS seconds, 0 AS key_events,
        COALESCE(interest_score, 0) AS interest_sum,
        CASE WHEN interest_score IS NULL THEN 0 ELSE 1 END AS interest_count, 1 AS counted_session,
        0 AS zero_sessions, 0 AS repeat_sessions
      FROM steps CROSS JOIN (
        SELECT column1 AS kind FROM (VALUES ('page'), ('host'), ('transition')) v
      ) d
    ),
    activity_facts AS (
      SELECT a.day, a.entry_host, a.entry_group, a.referrer, a.source, a.medium, d.kind,
        CASE d.kind
          WHEN 'event' THEN e.name
          WHEN 'key_event' THEN CASE WHEN e.is_key_event = 1 THEN e.name END
          WHEN 'page' THEN CASE WHEN e.is_key_event = 1 AND e.page_path IS NOT NULL
            THEN CAST(json_build_array(e.host, e.page_path, e.content_group, e.business_relevant) AS TEXT) END
        END AS value,
        e.vk, e.sn, 0 AS views, 0 AS engaged, 0 AS seconds,
        e.is_key_event AS key_events, 0 AS interest_sum, 0 AS interest_count, 0 AS counted_session,
        0 AS zero_sessions, 0 AS repeat_sessions
      FROM numbered e JOIN anchor a ON a.vk = e.vk AND a.sn = e.sn
      CROSS JOIN (SELECT column1 AS kind FROM (VALUES ('event'), ('key_event'), ('page')) v) d
      WHERE e.type = 'event'
    ),
    combined AS (
      SELECT * FROM visit_facts UNION ALL SELECT * FROM page_facts UNION ALL SELECT * FROM activity_facts
    )
    SELECT p_site, day, entry_host, entry_group, referrer, source, medium, kind, value,
      COUNT(DISTINCT CASE WHEN counted_session = 1 THEN vk || ':' || CAST(sn AS TEXT) END) AS sessions,
      COUNT(DISTINCT CASE WHEN counted_session = 1 THEN vk END) AS visitors,
      SUM(views) AS views, SUM(engaged) AS engaged, SUM(seconds) AS seconds, SUM(key_events) AS key_events,
      SUM(interest_sum) AS interest_sum, SUM(interest_count) AS interest_count,
      SUM(zero_sessions) AS zero_sessions, SUM(repeat_sessions) AS repeat_sessions
    FROM combined WHERE value IS NOT NULL
    GROUP BY day, entry_host, entry_group, referrer, source, medium, kind, value;
  INSERT INTO dashboard_daily (site_id, day, entry_host, entry_group, referrer, source, medium,
    kind, value, sessions, visitors, views, engaged, seconds, key_events, interest_sum, interest_count, zero_sessions, repeat_sessions)
  WITH RECURSIVE scope AS (SELECT p_site AS site_id, d0 AS starts, d0 + 86400000 AS ends), steps AS (
    SELECT f.* FROM site_funnel_steps f JOIN scope w ON w.site_id = f.site_id
  ),
  flow AS (
    SELECT e.session_id || ':' || CAST(CAST(e.ts / 86400000 AS BIGINT) AS TEXT) AS session_id, e.ts, 0 AS stream, e.id, e.type AS kind, e.name,
      e.page_path, e.content_group, e.host, e.referrer, e.props
    FROM events e JOIN scope w ON w.site_id = e.site_id
    WHERE e.session_id IS NOT NULL AND e.ts >= w.starts AND e.ts < w.ends
    UNION ALL
    SELECT e.session_id || ':' || CAST(CAST(e.ts / 86400000 AS BIGINT) AS TEXT), e.ts, 1, e.id, 'ecommerce', e.event_type, NULL, NULL, NULL, NULL, NULL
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
  ),
    entrances AS (
      SELECT o.*, ROW_NUMBER() OVER (PARTITION BY session_id, visit ORDER BY position) AS entrance
      FROM ordered o WHERE kind = 'pageview'
    )
    SELECT p_site, to_char(to_timestamp(l.ts / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COALESCE(l.host, '') AS entry_host,
      COALESCE(l.content_group, '') AS entry_group, COALESCE(l.referrer, '') AS referrer,
      COALESCE(l.props #>> '{utm,source}', '') AS source,
      COALESCE(l.props #>> '{utm,medium}', '') AS medium,
      'funnel' AS kind, CAST(json_build_array(r.funnel_id, r.revision, s.step_index) AS TEXT) AS value,
      COUNT(*) AS sessions, 0 AS visitors, 0 AS views, 0 AS engaged, 0 AS seconds, 0 AS key_events,
      0 AS interest_sum, 0 AS interest_count, 0 AS zero_sessions, 0 AS repeat_sessions
    FROM reached r
    JOIN entrances l ON l.session_id = r.session_id AND l.visit = r.visit AND l.entrance = 1
    JOIN step_indices s ON s.funnel_id = r.funnel_id AND s.revision = r.revision AND s.step_index < r.progress
    GROUP BY 2, 3, 4, 5, 6, 7, 9;
  INSERT INTO dashboard_days (site_id, day) VALUES (p_site, p_day) ON CONFLICT DO NOTHING;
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
    PERFORM trackr_dashboard_rollup(s.id, to_char(to_timestamp((today0 - 86400000) / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD'));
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
      PERFORM trackr_dashboard_rollup(s.id, d);
      PERFORM trackr_rollup(s.id, d);
    END LOOP;
    DELETE FROM events WHERE site_id = s.id AND ts < cutoff;
    GET DIAGNOSTICS n = ROW_COUNT;
    deleted := deleted + n;
  END LOOP;
  RETURN deleted;
END;
$$;
