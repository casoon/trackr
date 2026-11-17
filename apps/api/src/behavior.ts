// biome-ignore lint/suspicious/noExplicitAny: aggregate rows, converted with Number() below
type Row = Record<string, any>;

// Bound parameters: ?1 site id, ?2 from (ms), ?3 to (ms) — ts is Unix milliseconds
export async function getBehaviorStats(
  db: D1Database,
  siteId: string,
  from: number,
  to: number,
) {
  // All queries in one round trip
  const results = await db.batch<Row>([
    // Top Entry Pages (Landing Pages)
    db
      .prepare(`
      WITH first_pageviews AS (
        SELECT url, ts
        FROM (
          SELECT
            url,
            ts,
            ROW_NUMBER() OVER (PARTITION BY ts ORDER BY created_at, id) as rn
          FROM events
          WHERE site_id = ?1
            AND ts >= ?2
            AND ts <= ?3
            AND type = 'pageview'
        )
        WHERE rn = 1
      )
      SELECT
        url,
        COUNT(*) as entries,
        COUNT(*) * 100.0 / SUM(COUNT(*)) OVER () as entry_rate
      FROM first_pageviews
      GROUP BY url
      ORDER BY entries DESC
      LIMIT 10
    `)
      .bind(siteId, from, to),
    // Top Exit Pages
    db
      .prepare(`
      WITH last_pageviews AS (
        SELECT url, ts
        FROM (
          SELECT
            url,
            ts,
            ROW_NUMBER() OVER (PARTITION BY ts ORDER BY created_at DESC, id DESC) as rn
          FROM events
          WHERE site_id = ?1
            AND ts >= ?2
            AND ts <= ?3
            AND type = 'pageview'
        )
        WHERE rn = 1
      )
      SELECT
        url,
        COUNT(*) as exits,
        COUNT(*) * 100.0 / SUM(COUNT(*)) OVER () as exit_rate
      FROM last_pageviews
      GROUP BY url
      ORDER BY exits DESC
      LIMIT 10
    `)
      .bind(siteId, from, to),
    // Page Flow (most common navigation paths)
    db
      .prepare(`
      WITH page_sequences AS (
        SELECT
          url as from_page,
          LEAD(url) OVER (PARTITION BY ts ORDER BY created_at, id) as to_page
        FROM events
        WHERE site_id = ?1
          AND ts >= ?2
          AND ts <= ?3
          AND type = 'pageview'
      )
      SELECT
        from_page,
        to_page,
        COUNT(*) as flow_count
      FROM page_sequences
      WHERE to_page IS NOT NULL
      GROUP BY from_page, to_page
      ORDER BY flow_count DESC
      LIMIT 20
    `)
      .bind(siteId, from, to),
    // Custom Events Summary
    db
      .prepare(`
      SELECT
        name as event_name,
        COUNT(*) as event_count,
        COUNT(DISTINCT ts) as unique_triggers
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
        AND type = 'custom'
        AND name IS NOT NULL
      GROUP BY name
      ORDER BY event_count DESC
      LIMIT 10
    `)
      .bind(siteId, from, to),
    // Engagement Metrics (using props if available)
    db
      .prepare(`
      SELECT
        ROUND(AVG(CASE
          WHEN json_extract(props, '$.scroll_depth') IS NOT NULL
          THEN CAST(json_extract(props, '$.scroll_depth') AS REAL)
        END)) as avg_scroll_depth,
        ROUND(AVG(CASE
          WHEN json_extract(props, '$.engagement_time') IS NOT NULL
          THEN CAST(json_extract(props, '$.engagement_time') AS REAL)
        END)) as avg_engagement_time,
        COUNT(DISTINCT CASE
          WHEN CAST(json_extract(props, '$.scroll_depth') AS REAL) >= 75
          THEN ts
        END) as deep_scrolls
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
        AND type = 'pageview'
    `)
      .bind(siteId, from, to),
    // Bounce Rate by Page
    db
      .prepare(`
      WITH session_pages AS (
        SELECT
          url,
          ts,
          COUNT(*) OVER (PARTITION BY ts) as page_count
        FROM events
        WHERE site_id = ?1
          AND ts >= ?2
          AND ts <= ?3
          AND type = 'pageview'
      )
      SELECT
        url,
        COUNT(*) as total_sessions,
        COUNT(CASE WHEN page_count = 1 THEN 1 END) as bounced_sessions,
        ROUND(COUNT(CASE WHEN page_count = 1 THEN 1 END) * 100.0 / COUNT(*), 1) as bounce_rate
      FROM session_pages
      GROUP BY url
      HAVING COUNT(*) >= 10
      ORDER BY bounce_rate DESC
      LIMIT 10
    `)
      .bind(siteId, from, to),
  ]);
  const entryPages = results[0].results;
  const exitPages = results[1].results;
  const pageFlow = results[2].results;
  const customEvents = results[3].results;
  const engagement = results[4].results[0];
  const bounceRates = results[5].results;

  return {
    entry_pages: entryPages.map((row) => ({
      url: row.url,
      entries: Number(row.entries),
      entry_rate: Number(Number(row.entry_rate).toFixed(1)) || 0,
    })),
    exit_pages: exitPages.map((row) => ({
      url: row.url,
      exits: Number(row.exits),
      exit_rate: Number(Number(row.exit_rate).toFixed(1)) || 0,
    })),
    page_flow: pageFlow.map((row) => ({
      from: row.from_page,
      to: row.to_page,
      count: Number(row.flow_count),
    })),
    custom_events: customEvents.map((row) => ({
      name: row.event_name,
      count: Number(row.event_count),
      unique: Number(row.unique_triggers),
    })),
    engagement: {
      avg_scroll_depth: Number(engagement?.avg_scroll_depth) || 0,
      avg_engagement_time: Number(engagement?.avg_engagement_time) || 0,
      deep_scrolls: Number(engagement?.deep_scrolls) || 0,
    },
    bounce_rates: bounceRates.map((row) => ({
      url: row.url,
      total_sessions: Number(row.total_sessions),
      bounced_sessions: Number(row.bounced_sessions),
      bounce_rate: Number(row.bounce_rate),
    })),
  };
}
