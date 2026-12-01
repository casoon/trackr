import { type Kysely, type RawBuilder, sql } from "kysely";
import { FUNNEL_CTES, scope } from "./business.js";
import { DAY_MS, dayOf, rawDataStart, sessionCtes } from "./daily.js";
import { type Flavor, helpers } from "./dialect.js";
import type { DashboardDailyTable, Database } from "./schema.js";
import type { Range } from "./store.js";

type Fact = Omit<DashboardDailyTable, "site_id">;
const METRICS = [
  "sessions",
  "visitors",
  "views",
  "engaged",
  "seconds",
  "key_events",
  "interest_sum",
  "interest_count",
  "zero_sessions",
  "repeat_sessions",
] as const;
const SCOPE = [
  "day",
  "entry_host",
  "entry_group",
  "referrer",
  "source",
  "medium",
  "kind",
  "value",
] as const;
const columns = sql.join([...SCOPE, ...METRICS].map((name) => sql.ref(name)));

function facts(
  flavor: Flavor,
  siteId: string,
  from: number,
  to: number,
): RawBuilder<Fact> {
  const h = helpers(flavor);
  const array = sql.raw(
    flavor === "postgres" ? "json_build_array" : "json_array",
  );
  const pageKey = sql`CAST(${array}(host, page_path, content_group, business_relevant) AS TEXT)`;
  return sql<Fact>`
    WITH ${sessionCtes(h, siteId, sql`ts >= ${from} AND ts < ${to}`, true)},
    anchor AS (
      SELECT l.vk, l.sn, ${h.day("l.ts")} AS day, COALESCE(l.host, '') AS entry_host,
        COALESCE(l.content_group, '') AS entry_group, COALESCE(l.referrer, '') AS referrer,
        COALESCE(${h.jsonText("l.props", "utm", "source")}, '') AS source,
        COALESCE(${h.jsonText("l.props", "utm", "medium")}, '') AS medium,
        COALESCE(${h.jsonText("l.props", "country")}, '') AS country,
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
          WHEN 'landing' THEN CAST(${array}(entry_host, entry_url) AS TEXT)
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
          WHEN 'page' THEN CASE WHEN page_path IS NOT NULL THEN ${pageKey} END
          WHEN 'host' THEN host
          WHEN 'transition' THEN CASE WHEN previous_host <> host THEN CAST(${array}(previous_host, host) AS TEXT) END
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
            THEN CAST(${array}(e.host, e.page_path, e.content_group, e.business_relevant) AS TEXT) END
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
    SELECT day, entry_host, entry_group, referrer, source, medium, kind, value,
      COUNT(DISTINCT CASE WHEN counted_session = 1 THEN vk || ':' || CAST(sn AS TEXT) END) AS sessions,
      COUNT(DISTINCT CASE WHEN counted_session = 1 THEN vk END) AS visitors,
      SUM(views) AS views, SUM(engaged) AS engaged, SUM(seconds) AS seconds, SUM(key_events) AS key_events,
      SUM(interest_sum) AS interest_sum, SUM(interest_count) AS interest_count,
      SUM(zero_sessions) AS zero_sessions, SUM(repeat_sessions) AS repeat_sessions
    FROM combined WHERE value IS NOT NULL
    GROUP BY day, entry_host, entry_group, referrer, source, medium, kind, value`;
}

/** A funnel belongs to the entrance of its merged event/shop session. */
function funnelFacts(flavor: Flavor, siteId: string, from: number, to: number) {
  const h = helpers(flavor);
  const array = sql.raw(
    flavor === "postgres" ? "json_build_array" : "json_array",
  );
  return sql<Fact>`
    WITH RECURSIVE ${scope(siteId, from, to)}, ${sql.raw(FUNNEL_CTES)},
    entrances AS (
      SELECT o.*, ROW_NUMBER() OVER (PARTITION BY session_id, visit ORDER BY position) AS entrance
      FROM ordered o WHERE kind = 'pageview'
    )
    SELECT ${h.day("l.ts")} AS day, COALESCE(l.host, '') AS entry_host,
      COALESCE(l.content_group, '') AS entry_group, COALESCE(l.referrer, '') AS referrer,
      COALESCE(${h.jsonText("l.props", "utm", "source")}, '') AS source,
      COALESCE(${h.jsonText("l.props", "utm", "medium")}, '') AS medium,
      'funnel' AS kind, CAST(${array}(r.funnel_id, r.revision, s.step_index) AS TEXT) AS value,
      COUNT(*) AS sessions, 0 AS visitors, 0 AS views, 0 AS engaged, 0 AS seconds, 0 AS key_events,
      0 AS interest_sum, 0 AS interest_count, 0 AS zero_sessions, 0 AS repeat_sessions
    FROM reached r
    JOIN entrances l ON l.session_id = r.session_id AND l.visit = r.visit AND l.entrance = 1
    JOIN step_indices s ON s.funnel_id = r.funnel_id AND s.revision = r.revision AND s.step_index < r.progress
    GROUP BY 1, 2, 3, 4, 5, 6, 8`;
}

export async function rollupDashboardSqlite(
  db: Kysely<Database>,
  siteId: string,
  day: string,
  d1?: D1Database,
) {
  const from = Date.parse(`${day}T00:00:00Z`);
  const statements = [
    // An old day can be requested again after its raw events were purged.
    sql`DELETE FROM dashboard_daily WHERE site_id = ${siteId} AND day = ${day}
      AND EXISTS (SELECT 1 FROM events WHERE site_id = ${siteId}
        AND ts >= ${from} AND ts < ${from + DAY_MS})`,
    sql`INSERT INTO dashboard_daily (site_id, ${columns})
      SELECT ${siteId}, ${columns} FROM (${facts("sqlite", siteId, from, from + DAY_MS)}) t`,
    sql`INSERT INTO dashboard_daily (site_id, ${columns})
      SELECT ${siteId}, ${columns} FROM (${funnelFacts("sqlite", siteId, from, from + DAY_MS)}) t`,
    sql`INSERT INTO dashboard_days (site_id, day) VALUES (${siteId}, ${day}) ON CONFLICT DO NOTHING`,
  ];
  if (d1) {
    await d1.batch(
      statements.map((statement) => {
        const compiled = statement.compile(db);
        return d1.prepare(compiled.sql).bind(...compiled.parameters);
      }),
    );
  } else {
    await db.transaction().execute(async (tx) => {
      for (const statement of statements) await statement.execute(tx);
    });
  }
}

export async function maintainDashboardSqlite(
  db: Kysely<Database>,
  now: number,
  d1?: D1Database,
) {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const sites = await db
    .selectFrom("sites")
    .select(["id", "retention_days"])
    .execute();
  for (const site of sites) {
    const cutoff = rawDataStart(now, site.retention_days);
    const { rows } = await sql<{ day: string }>`
      SELECT DISTINCT ${helpers("sqlite").day("ts")} AS day
      FROM events WHERE site_id = ${site.id} AND ts < ${cutoff}`.execute(db);
    for (const day of new Set([
      dayOf(today - DAY_MS),
      ...rows.map((row) => row.day),
    ])) {
      await rollupDashboardSqlite(db, site.id, day, d1);
    }
  }
}

export interface DashboardDimensions {
  host?: string;
  group?: string;
}

export async function readDashboardFacts(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  range: Range,
  cutoff: number,
  filters: DashboardDimensions,
  withFunnels = false,
) {
  const rawFrom = Math.max(range.from, cutoff);
  const filter = sql`1 = 1
    ${withFunnels ? sql`` : sql`AND kind <> 'funnel'`}
    ${filters.host ? sql`AND entry_host = ${filters.host}` : sql``}
    ${filters.group ? sql`AND entry_group = ${filters.group}` : sql``}`;
  const archiveStart = dayOf(range.from);
  const archiveEnd = dayOf(Math.min(range.to, cutoff - 1));
  const [previous, current, coverage, activeFunnels] = await Promise.all([
    range.from < cutoff
      ? sql<Fact>`SELECT ${columns} FROM dashboard_daily WHERE site_id = ${siteId}
        AND day >= ${archiveStart} AND day <= ${archiveEnd} AND ${filter}`
          .execute(db)
          .then(({ rows }) => rows)
      : [],
    rawFrom <= range.to
      ? sql<Fact>`SELECT * FROM (${facts(flavor, siteId, rawFrom, range.to + 1)}) r WHERE ${filter}`
          .execute(db)
          .then(({ rows }) => rows)
      : [],
    range.from < cutoff
      ? db
          .selectFrom("dashboard_days")
          .select("day")
          .where("site_id", "=", siteId)
          .where("day", ">=", archiveStart)
          .where("day", "<=", archiveEnd)
          .execute()
          .then((rows) => rows.map(({ day }) => day))
      : [],
    withFunnels && rawFrom <= range.to
      ? sql<Fact>`SELECT * FROM (${funnelFacts(flavor, siteId, rawFrom, range.to + 1)}) r WHERE ${filter}`
          .execute(db)
          .then(({ rows }) => rows)
      : [],
  ]);
  const rows = [...previous, ...current, ...activeFunnels].map((row) => {
    for (const metric of METRICS) row[metric] = Number(row[metric]);
    return row;
  });
  return { rows, coverage, cutoff };
}

export async function dashboardAvailability(
  db: Kysely<Database>,
  siteId: string,
) {
  const distinct = async (query: RawBuilder<{ value: string }>) =>
    (await query.execute(db)).rows.map(({ value }) => value).sort();
  const [hosts, groups, signals] = await Promise.all([
    distinct(sql<{ value: string }>`
      SELECT host AS value FROM events WHERE site_id = ${siteId} AND host IS NOT NULL
      UNION
      SELECT value FROM daily_stats WHERE site_id = ${siteId} AND source = 'trackr' AND dimension = 'host'`),
    distinct(sql<{ value: string }>`
      SELECT content_group AS value FROM events WHERE site_id = ${siteId} AND content_group IS NOT NULL
      UNION
      SELECT value FROM business_daily WHERE site_id = ${siteId} AND dimension = 'content_group'`),
    sql<{
      ecommerce: boolean | number;
      intent: boolean | number;
      keys: boolean | number;
      bots: boolean | number;
    }>`
      SELECT (EXISTS (SELECT 1 FROM ecommerce_events WHERE site_id = ${siteId}) OR
        EXISTS (SELECT 1 FROM daily_ecommerce WHERE site_id = ${siteId} AND dimension = 'total')) AS ecommerce,
        (EXISTS (SELECT 1 FROM events WHERE site_id = ${siteId} AND (intent IS NOT NULL OR interest_score IS NOT NULL)) OR
        EXISTS (SELECT 1 FROM business_daily WHERE site_id = ${siteId} AND dimension IN ('intent', 'interest'))) AS intent,
        (EXISTS (SELECT 1 FROM events WHERE site_id = ${siteId} AND is_key_event = 1) OR
        EXISTS (SELECT 1 FROM ecommerce_events WHERE site_id = ${siteId} AND is_key_event = 1) OR
        EXISTS (SELECT 1 FROM business_daily WHERE site_id = ${siteId} AND dimension = 'key_event')) AS keys,
        EXISTS (SELECT 1 FROM daily_bots WHERE site_id = ${siteId}) AS bots`.execute(
      db,
    ),
  ]);
  const row = signals.rows[0];
  return {
    hosts,
    groups,
    ecommerce: Boolean(row.ecommerce),
    intent: Boolean(row.intent),
    keys: Boolean(row.keys),
    bots: Boolean(row.bots),
  };
}
