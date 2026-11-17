// biome-ignore lint/suspicious/noExplicitAny: aggregate rows, converted with Number() below
type Row = Record<string, any>;

// Bound parameters: ?1 site id, ?2 from (ms), ?3 to (ms) — ts is Unix milliseconds
export async function getStats(
  db: D1Database,
  siteId: string,
  from: number,
  to: number,
) {
  const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;

  // All queries in one round trip
  const results = await db.batch<Row>([
    // Overview metrics
    db
      .prepare(`
      SELECT
        COUNT(DISTINCT CASE WHEN type = 'pageview' THEN ts || url END) as visitors,
        COUNT(*) as pageviews,
        COUNT(DISTINCT url) as unique_pages,
        ROUND(AVG(CASE
          WHEN json_extract(props, '$.engagement_seconds') IS NOT NULL
          THEN CAST(json_extract(props, '$.engagement_seconds') AS INTEGER)
        END)) as avg_duration
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
    `)
      .bind(siteId, from, to),
    // Bounce rate
    db
      .prepare(`
      WITH sessions AS (
        SELECT ts, url, COUNT(*) as page_count
        FROM events
        WHERE site_id = ?1
          AND ts >= ?2
          AND ts <= ?3
          AND type = 'pageview'
        GROUP BY ts, url
      )
      SELECT
        COALESCE(COUNT(CASE WHEN page_count = 1 THEN 1 END) * 1.0 / NULLIF(COUNT(*), 0) * 100, 0) as bounce_rate
      FROM sessions
    `)
      .bind(siteId, from, to),
    // Timeseries data (daily)
    db
      .prepare(`
      SELECT
        strftime('%Y-%m-%d', ts / 1000, 'unixepoch') as date,
        COUNT(DISTINCT CASE WHEN type = 'pageview' THEN ts || url END) as visitors,
        COUNT(*) as pageviews
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
      GROUP BY date
      ORDER BY date ASC
    `)
      .bind(siteId, from, to),
    // Top pages
    db
      .prepare(`
      SELECT
        url,
        COUNT(DISTINCT ts) as visitors,
        COUNT(*) as pageviews,
        ROUND(AVG(CASE
          WHEN json_extract(props, '$.engagement_seconds') IS NOT NULL
          THEN CAST(json_extract(props, '$.engagement_seconds') AS INTEGER)
        END)) as avg_duration
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
        AND type = 'pageview'
      GROUP BY url
      ORDER BY visitors DESC
      LIMIT 10
    `)
      .bind(siteId, from, to),
    // Top countries
    db
      .prepare(`
      SELECT
        json_extract(props, '$.country') as country,
        COUNT(DISTINCT ts) as visitors
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
        AND json_extract(props, '$.country') IS NOT NULL
      GROUP BY country
      ORDER BY visitors DESC
      LIMIT 10
    `)
      .bind(siteId, from, to),
    // Device breakdown
    db
      .prepare(`
      SELECT
        COALESCE(json_extract(props, '$.device.type'), 'unknown') as device,
        COUNT(DISTINCT ts) as visitors
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
        AND type = 'pageview'
      GROUP BY device
      ORDER BY visitors DESC
    `)
      .bind(siteId, from, to),
    // Browser breakdown
    db
      .prepare(`
      SELECT
        COALESCE(json_extract(props, '$.device.browser'), 'Other') as browser,
        COUNT(DISTINCT ts) as visitors
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
        AND type = 'pageview'
      GROUP BY browser
      ORDER BY visitors DESC
    `)
      .bind(siteId, from, to),
    // OS breakdown
    db
      .prepare(`
      SELECT
        COALESCE(json_extract(props, '$.device.os'), 'Other') as os,
        COUNT(DISTINCT ts) as visitors
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
        AND type = 'pageview'
      GROUP BY os
      ORDER BY visitors DESC
    `)
      .bind(siteId, from, to),
    // Sources (referrers)
    db
      .prepare(`
      SELECT
        COALESCE(referrer, 'direct') as source,
        COUNT(DISTINCT ts) as visitors
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
        AND type = 'pageview'
      GROUP BY source
      ORDER BY visitors DESC
      LIMIT 10
    `)
      .bind(siteId, from, to),
    // UTM campaigns
    db
      .prepare(`
      SELECT
        json_extract(props, '$.utm.source') as source,
        json_extract(props, '$.utm.medium') as medium,
        json_extract(props, '$.utm.campaign') as campaign,
        COUNT(DISTINCT ts) as visitors,
        COUNT(*) as pageviews
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND ts <= ?3
        AND json_extract(props, '$.utm.source') IS NOT NULL
      GROUP BY source, medium, campaign
      ORDER BY visitors DESC
      LIMIT 10
    `)
      .bind(siteId, from, to),
    // Live visitors (last 5 minutes): ?2 is the cutoff
    db
      .prepare(`
      SELECT COUNT(DISTINCT ts || url) as count
      FROM events
      WHERE site_id = ?1
        AND ts >= ?2
        AND type = 'pageview'
    `)
      .bind(siteId, fiveMinutesAgo),
  ]);
  const overview = results[0].results[0];
  const bounceData = results[1].results[0];
  const timeseries = results[2].results;
  const topPages = results[3].results;
  const topCountries = results[4].results;
  const devices = results[5].results;
  const browsers = results[6].results;
  const operatingSystems = results[7].results;
  const sources = results[8].results;
  const utmCampaigns = results[9].results;
  const liveVisitors = results[10].results[0];

  return {
    overview: {
      visitors: Number(overview.visitors) || 0,
      pageviews: Number(overview.pageviews) || 0,
      bounce_rate: Number(Number(bounceData?.bounce_rate).toFixed(1)) || 0,
      avg_duration: Number(overview.avg_duration) || 0,
      live: Number(liveVisitors.count) || 0,
    },
    timeseries: timeseries.map((row) => ({
      date: row.date,
      visitors: Number(row.visitors),
      pageviews: Number(row.pageviews),
    })),
    top_pages: topPages.map((row) => ({
      url: row.url,
      visitors: Number(row.visitors),
      pageviews: Number(row.pageviews),
      avg_duration: Number(row.avg_duration) || 0,
    })),
    countries: topCountries.map((row) => ({
      country: row.country,
      visitors: Number(row.visitors),
    })),
    devices: devices.map((row) => ({
      device: row.device,
      visitors: Number(row.visitors),
    })),
    browsers: browsers.map((row) => ({
      browser: row.browser,
      visitors: Number(row.visitors),
    })),
    os: operatingSystems.map((row) => ({
      os: row.os,
      visitors: Number(row.visitors),
    })),
    sources: sources.map((row) => ({
      source: row.source,
      visitors: Number(row.visitors),
    })),
    utm_campaigns: utmCampaigns.map((row) => ({
      source: row.source,
      medium: row.medium,
      campaign: row.campaign,
      visitors: Number(row.visitors),
      pageviews: Number(row.pageviews),
    })),
  };
}
