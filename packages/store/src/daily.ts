import { type Kysely, type RawBuilder, sql } from "kysely";
import { type Flavor, helpers, type SqlHelpers } from "./dialect.js";
import type { Database } from "./schema.js";

// Daily totals (daily_stats) and the raw queries that count the same way.
//
// Definitions, shared by the raw queries, the SQLite rollup below and the Postgres
// function trackr_rollup in migrations/postgres/0014_bot_and_quality.sql (change them together):
//   visitor   distinct session ID (daily salted hash); an event without one counts alone
//   session   events of one visitor with gaps of at most 30 minutes, with at least one pageview
//   engaged   session with 2+ pageviews, a custom event, or more than 10 visible seconds
//   bounce    session that is not engaged
//   pageviews events of type 'pageview' only
//   seconds   props.seconds of 'engagement' events (visible time of a page)
//   duration  total: seconds per session; page: seconds per pageview of the page
//   source    per session, from its first pageview: referrer, utm source, medium, campaign

export const DAY_MS = 86_400_000;
export const SESSION_GAP_MS = 1_800_000;
const TAB = "\t";

/** Raw event retention starts on a UTC day boundary. */
export function rawDataStart(now: number, retentionDays: number): number {
  return Math.floor(now / DAY_MS) * DAY_MS - retentionDays * DAY_MS;
}

/**
 * Where the raw events of a site begin: at the retention, or after the last day whose raw
 * events were deleted under a shorter one (`business_archive` names those days). Earlier
 * days are read from the daily totals.
 */
export async function rawStart(
  db: Kysely<Database>,
  siteId: string,
  now: number,
): Promise<number> {
  const [site, archived] = await Promise.all([
    db
      .selectFrom("sites")
      .select("retention_days")
      .where("id", "=", siteId)
      .executeTakeFirst(),
    db
      .selectFrom("business_archive")
      .select("day")
      .where("site_id", "=", siteId)
      .orderBy("day", "desc")
      .limit(1)
      .executeTakeFirst(),
  ]);
  const start = rawDataStart(now, Number(site?.retention_days ?? 60));
  return archived
    ? Math.max(start, Date.parse(`${archived.day}T00:00:00Z`) + DAY_MS)
    : start;
}

/** Dimensions besides 'total', 'event' and 'source'; values come from pageview rows. */
export const DIMENSIONS = [
  "page",
  "host",
  "host_page",
  "referrer",
  "country",
  "device",
  "browser",
  "os",
  "utm",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

// biome-ignore lint/suspicious/noExplicitAny: aggregate rows, converted with Number()
type Row = Record<string, any>;

function dimensionValue(
  h: SqlHelpers,
  dimension: Dimension,
): RawBuilder<unknown> {
  switch (dimension) {
    case "page":
      return sql`url`;
    case "host":
      return sql`host`;
    case "host_page":
      return sql`host || ${sql.lit(TAB)} || url`;
    case "referrer":
      return sql`COALESCE(referrer, 'direct')`;
    case "country":
      return h.jsonText("props", "country");
    case "device":
      return sql`COALESCE(${h.jsonText("props", "device", "type")}, 'unknown')`;
    case "browser":
      return sql`COALESCE(${h.jsonText("props", "device", "browser")}, 'Other')`;
    case "os":
      return sql`COALESCE(${h.jsonText("props", "device", "os")}, 'Other')`;
    case "utm": {
      const part = (key: string) =>
        sql`COALESCE(${h.jsonText("props", "utm", key)}, '')`;
      return sql`CASE WHEN ${h.jsonText("props", "utm", "source")} IS NOT NULL THEN ${part("source")} || ${sql.lit(TAB)} || ${part("medium")} || ${sql.lit(TAB)} || ${part("campaign")} END`;
    }
  }
}

/** Splits a `source` value back into referrer, source, medium and campaign (empty → null). */
export function splitSource(value: string) {
  const [referrer, source, medium, campaign] = value
    .split(TAB)
    .map((v) => v || null);
  return { referrer, source, medium, campaign };
}

/** Splits a `utm` value back into source, medium and campaign (empty → null). */
export function splitUtm(value: string) {
  const [source, medium, campaign] = value.split(TAB).map((v) => v || null);
  return { source, medium, campaign };
}

/** Engaged: 2+ pageviews, a custom event, or more than 10 visible seconds. */
export const NOT_ENGAGED = sql`pages < 2 AND events = 0 AND seconds <= 10`;

/**
 * CTEs for one site and time window: `numbered` (every event with visitor key `vk`,
 * engagement seconds `eng` and session number `sn`), `pv` (its pageviews), `sess` (one row
 * per session with pages, events and seconds) and `landing` (first pageview per session).
 */
export function sessionCtes(
  h: SqlHelpers,
  siteId: string,
  window: RawBuilder<unknown>,
  resetAtDay = false,
): RawBuilder<unknown> {
  const dayKey = resetAtDay ? sql` || ':' || ${h.day("ts")}` : sql``;
  return sql`
    ev AS (
      SELECT id, ts, type, name, url, host, referrer, props,
        COALESCE(page_path, url) AS page_path, content_group, intent, interest_score, is_key_event, business_relevant,
        COALESCE(session_id, 'e' || CAST(id AS TEXT))${dayKey} AS vk,
        CASE WHEN type = 'engagement' THEN ${h.jsonInteger("props", "seconds")} END AS eng
      FROM events
      WHERE site_id = ${siteId} AND ${window}
    ),
    gaps AS (
      SELECT ev.*,
        CASE WHEN ts - LAG(ts) OVER (PARTITION BY vk ORDER BY ts, id) <= ${sql.lit(SESSION_GAP_MS)} THEN 0 ELSE 1 END AS starts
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
    )`;
}

/** Source of a session: referrer, utm source, medium and campaign, tab-separated. */
function sourceValue(h: SqlHelpers): RawBuilder<unknown> {
  const part = (expr: RawBuilder<unknown>) => sql`COALESCE(${expr}, '')`;
  return sql`${part(sql`l.referrer`)} || ${sql.lit(TAB)} || ${part(h.jsonText("l.props", "utm", "source"))} || ${sql.lit(TAB)} || ${part(h.jsonText("l.props", "utm", "medium"))} || ${sql.lit(TAB)} || ${part(h.jsonText("l.props", "utm", "campaign"))}`;
}

/** Visitors, sessions and bounces per source; columns of daily_stats. */
function sourceRows(h: SqlHelpers): RawBuilder<unknown> {
  return sql`
    SELECT ${sourceValue(h)} AS value, COUNT(DISTINCT s.vk) AS visitors, COUNT(*) AS sessions,
      SUM(CASE WHEN ${NOT_ENGAGED} THEN 1 ELSE 0 END) AS bounces
    FROM sess s JOIN landing l ON l.vk = s.vk AND l.sn = s.sn
    GROUP BY 1`;
}

/**
 * One row per pageview (or engagement event, page only) and dimension. A cross join with
 * a VALUES list instead of one UNION ALL per dimension: D1 allows at most five terms in a
 * compound SELECT.
 */
function dimensionRows(h: SqlHelpers): RawBuilder<unknown> {
  const names = sql.join(DIMENSIONS.map((d) => sql`(${sql.lit(d)})`));
  const cases = sql.join(
    DIMENSIONS.map((d) => sql`WHEN ${sql.lit(d)} THEN ${dimensionValue(h, d)}`),
    sql` `,
  );
  return sql`
    SELECT d.dimension,
      CASE WHEN type = 'engagement' AND d.dimension NOT IN ('page', 'host', 'host_page') THEN NULL
        ELSE CASE d.dimension ${cases} END END AS value,
      vk, type, eng
    FROM numbered CROSS JOIN (SELECT column1 AS dimension FROM (VALUES ${names}) v) d
    WHERE type IN ('pageview', 'engagement')`;
}

/** Aggregates `dims` per dimension value, as stored in daily_stats. */
const DIMENSION_AGGREGATES = sql`
  COUNT(DISTINCT CASE WHEN type = 'pageview' THEN vk END) AS visitors,
  SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) AS pageviews,
  COALESCE(SUM(eng), 0) AS duration_sum,
  SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) AS duration_count`;

/** Entry counts at the first pageview and host changes at the destination pageview. */
function navigationRows(from: number): RawBuilder<unknown> {
  return sql`
    SELECT 'landing_page' AS dimension, COALESCE(host, '') || ${sql.lit(TAB)} || url AS value,
      COUNT(*) AS sessions, 0 AS events
    FROM landing WHERE ts >= ${from} GROUP BY 2
    UNION ALL
    SELECT 'host_transition', from_host || ${sql.lit(TAB)} || host, 0, COUNT(*)
    FROM (
      SELECT ts, host, LAG(host) OVER (PARTITION BY vk, sn ORDER BY ts, id) AS from_host
      FROM pv
    ) steps
    WHERE ts >= ${from} AND from_host <> host
    GROUP BY 2`;
}

/** Session quality, attributed to the first pageview and grouped by its dimensions. */
export function qualityRows(flavor: Flavor, from: number): RawBuilder<unknown> {
  const h = helpers(flavor);
  const array = sql.raw(
    flavor === "postgres" ? "json_build_array" : "json_array",
  );
  return sql`
    SELECT ${h.day("l.ts")} AS day,
      CAST(${array}(l.host, ${h.jsonText("l.props", "country")}, l.referrer,
        ${h.jsonText("l.props", "utm", "source")}, ${h.jsonText("l.props", "utm", "medium")}) AS TEXT) AS value,
      COUNT(*) AS sessions,
      SUM(s.pages) AS pageviews,
      SUM(CASE WHEN ${NOT_ENGAGED} THEN 1 ELSE 0 END) AS bounces,
      SUM(CASE WHEN s.pages = 1 AND s.seconds = 0 THEN 1 ELSE 0 END) AS events,
      SUM(s.seconds) AS duration_sum
    FROM sess s JOIN landing l ON l.vk = s.vk AND l.sn = s.sn
    WHERE l.ts >= ${from}
    GROUP BY 1, 2`;
}

type ReportDimension =
  | Dimension
  | "channel"
  | "event"
  | "landing_page"
  | "host_transition";

/** Totals, days and dimension values of one part of a range (raw or daily). */
export interface Part {
  visitors: number;
  sessions: number;
  pageviews: number;
  bounces: number;
  events: number;
  durationSum: number;
  durationCount: number;
  days: { date: string; visitors: number; pageviews: number }[];
  values: {
    /** 'channel' only in imports: a channel group computed by the source */
    dimension: ReportDimension | "source";
    value: string;
    visitors: number;
    sessions: number;
    pageviews: number;
    bounces: number;
    events: number;
    durationSum: number;
    durationCount: number;
  }[];
}

function toValues(rows: Row[]): Part["values"] {
  return rows.map((r) => ({
    dimension: r.dimension,
    value: String(r.value),
    visitors: Number(r.visitors),
    sessions: Number(r.sessions),
    pageviews: Number(r.pageviews),
    bounces: Number(r.bounces),
    events: Number(r.events),
    durationSum: Number(r.duration_sum),
    durationCount: Number(r.duration_count),
  }));
}

/** Custom events per name: sessions (visitor keys) and count. */
function eventRows(): RawBuilder<unknown> {
  return sql`
    SELECT name AS value, COUNT(DISTINCT vk) AS visitors, COUNT(*) AS events
    FROM numbered WHERE type = 'event' AND name IS NOT NULL GROUP BY name`;
}

/** Counts from the raw events between `from` and `to` (inclusive). */
export async function readRaw(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  from: number,
  to: number,
): Promise<Part> {
  const h = helpers(flavor);
  const ctes = sessionCtes(h, siteId, sql`ts >= ${from} AND ts <= ${to}`);
  // Look back to the start of the first UTC day so clipping the date range does not
  // turn an ongoing session into a new entry or hide a host change at the boundary.
  const firstDay = Math.floor(from / DAY_MS) * DAY_MS;
  const navigationCtes = sessionCtes(
    h,
    siteId,
    sql`ts >= ${firstDay} AND ts <= ${to}`,
    true,
  );
  const [totals, days, values, sources, events, navigation] = await Promise.all(
    [
      sql<Row>`
      WITH ${ctes}
      SELECT
        (SELECT COUNT(DISTINCT vk) FROM pv) AS visitors,
        (SELECT COUNT(*) FROM sess) AS sessions,
        (SELECT COUNT(*) FROM pv) AS pageviews,
        (SELECT COUNT(*) FROM sess WHERE ${NOT_ENGAGED}) AS bounces,
        (SELECT COUNT(*) FROM numbered WHERE type = 'event') AS events,
        (SELECT COALESCE(SUM(seconds), 0) FROM sess) AS duration_sum,
        (SELECT COUNT(*) FROM sess) AS duration_count`.execute(db),
      sql<Row>`
      WITH ${ctes}
      SELECT ${h.day("ts")} AS date, COUNT(DISTINCT vk) AS visitors, COUNT(*) AS pageviews
      FROM pv GROUP BY 1 ORDER BY 1`.execute(db),
      sql<Row>`
      WITH ${ctes}, dims AS (${dimensionRows(h)})
      SELECT dimension, value, ${DIMENSION_AGGREGATES}, 0 AS sessions, 0 AS bounces, 0 AS events
      FROM dims WHERE value IS NOT NULL GROUP BY dimension, value
      HAVING SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) > 0`.execute(
        db,
      ),
      sql<Row>`
      WITH ${ctes}
      SELECT 'source' AS dimension, value, visitors, sessions, bounces,
        0 AS pageviews, 0 AS events, 0 AS duration_sum, 0 AS duration_count
      FROM (${sourceRows(h)}) s`.execute(db),
      sql<Row>`
      WITH ${ctes}
      SELECT 'event' AS dimension, value, visitors, events, 0 AS sessions, 0 AS bounces,
        0 AS pageviews, 0 AS duration_sum, 0 AS duration_count
      FROM (${eventRows()}) e`.execute(db),
      sql<Row>`
      WITH ${navigationCtes}
      SELECT dimension, value, sessions, events, 0 AS visitors, 0 AS pageviews,
        0 AS bounces, 0 AS duration_sum, 0 AS duration_count
      FROM (${navigationRows(from)}) n`.execute(db),
    ],
  );
  const t = totals.rows[0];
  return {
    visitors: Number(t.visitors),
    sessions: Number(t.sessions),
    pageviews: Number(t.pageviews),
    bounces: Number(t.bounces),
    events: Number(t.events),
    durationSum: Number(t.duration_sum),
    durationCount: Number(t.duration_count),
    days: days.rows.map((r) => ({
      date: String(r.date),
      visitors: Number(r.visitors),
      pageviews: Number(r.pageviews),
    })),
    values: toValues([
      ...values.rows,
      ...sources.rows,
      ...events.rows,
      ...navigation.rows,
    ]),
  };
}

/** Sessions per source (as daily_stats 'source') from the raw events between `from` and `to`. */
export async function readRawSources(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  from: number,
  to: number,
): Promise<{ value: string; sessions: number }[]> {
  const h = helpers(flavor);
  const { rows } = await sql<Row>`
    WITH ${sessionCtes(h, siteId, sql`ts >= ${from} AND ts <= ${to}`)}
    SELECT value, sessions FROM (${sourceRows(h)}) s`.execute(db);
  return rows.map((r) => ({
    value: String(r.value),
    sessions: Number(r.sessions),
  }));
}

/** Counts from daily_stats of one source for the UTC days `fromDay` to `toDay` (inclusive). */
export async function readDaily(
  db: Kysely<Database>,
  siteId: string,
  fromDay: string,
  toDay: string,
  source = "trackr",
): Promise<Part> {
  const where = sql`site_id = ${siteId} AND source = ${source} AND day >= ${fromDay} AND day <= ${toDay}`;
  const [days, values] = await Promise.all([
    sql<Row>`
      SELECT day, visitors, sessions, pageviews, bounces, events, duration_sum, duration_count
      FROM daily_stats WHERE ${where} AND dimension = 'total' ORDER BY day`.execute(
      db,
    ),
    sql<Row>`
      SELECT dimension, value, SUM(visitors) AS visitors, SUM(sessions) AS sessions,
        SUM(pageviews) AS pageviews, SUM(bounces) AS bounces, SUM(events) AS events,
        SUM(duration_sum) AS duration_sum, SUM(duration_count) AS duration_count
      FROM daily_stats WHERE ${where} AND dimension NOT IN ('total', 'quality')
      GROUP BY dimension, value`.execute(db),
  ]);
  const sum = (key: string) =>
    days.rows.reduce((n, r) => n + Number(r[key]), 0);
  return {
    visitors: sum("visitors"),
    sessions: sum("sessions"),
    pageviews: sum("pageviews"),
    bounces: sum("bounces"),
    events: sum("events"),
    durationSum: sum("duration_sum"),
    durationCount: sum("duration_count"),
    days: days.rows
      .filter((r) => Number(r.pageviews) > 0)
      .map((r) => ({
        date: String(r.day),
        visitors: Number(r.visitors),
        pageviews: Number(r.pageviews),
      })),
    values: toValues(values.rows),
  };
}

/** UTC day `YYYY-MM-DD` of a Unix-millisecond time. */
export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Recomputes the daily_stats rows (source 'trackr') of one site and UTC day from the
 * raw events. Idempotent.
 */
export async function rollup(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  day: string,
): Promise<void> {
  if (flavor === "postgres") {
    await sql`SELECT trackr_rollup(${siteId}, ${day})`.execute(db);
    return;
  }
  const h = helpers(flavor);
  const d0 = Date.parse(`${day}T00:00:00Z`);
  const d1 = d0 + DAY_MS;
  const window = sql`ts >= ${d0} AND ts < ${d1}`;
  await db
    .deleteFrom("daily_stats")
    .where("site_id", "=", siteId)
    .where("day", "=", day)
    .where("source", "=", "trackr")
    .execute();
  // D1 allows at most five terms in the compound SELECT.
  await sql`
    INSERT INTO daily_stats (site_id, day, dimension, value, source, visitors, sessions,
                             pageviews, bounces, events, duration_sum, duration_count)
    WITH ${sessionCtes(h, siteId, window)}, dims AS (${dimensionRows(h)})
    SELECT ${siteId}, ${day}, 'total', '', 'trackr',
      (SELECT COUNT(DISTINCT vk) FROM pv),
      (SELECT COUNT(*) FROM sess),
      (SELECT COUNT(*) FROM pv),
      (SELECT COUNT(*) FROM sess WHERE ${NOT_ENGAGED}),
      (SELECT COUNT(*) FROM numbered WHERE type = 'event'),
      (SELECT COALESCE(SUM(seconds), 0) FROM sess),
      (SELECT COUNT(*) FROM sess)
    UNION ALL
    SELECT ${siteId}, ${day}, dimension, value, 'trackr',
      COUNT(DISTINCT CASE WHEN type = 'pageview' THEN vk END), 0,
      SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END), 0, 0,
      COALESCE(SUM(eng), 0), SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END)
    FROM dims WHERE value IS NOT NULL GROUP BY dimension, value
    HAVING SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) > 0
    UNION ALL
    SELECT ${siteId}, ${day}, 'source', value, 'trackr', visitors, sessions, 0, bounces, 0, 0, 0
    FROM (${sourceRows(h)}) s
    UNION ALL
    SELECT ${siteId}, ${day}, 'event', value, 'trackr', visitors, 0, 0, 0, events, 0, 0
    FROM (${eventRows()}) e
    UNION ALL
    SELECT ${siteId}, ${day}, dimension, value, 'trackr', 0, sessions, pageviews, bounces, events, duration_sum, 0
    FROM (
      SELECT dimension, value, sessions, 0 AS pageviews, 0 AS bounces, events, 0 AS duration_sum
      FROM (${navigationRows(d0)}) n
      UNION ALL
      SELECT 'quality', value, sessions, pageviews, bounces, events, duration_sum
      FROM (${qualityRows(flavor, d0)}) q
    ) reports`.execute(db);
}

/** One imported daily_stats row; counts left out are 0. */
export interface ImportRow {
  day: string;
  dimension: string;
  value: string;
  visitors?: number;
  sessions?: number;
  pageviews?: number;
  bounces?: number;
  events?: number;
  duration_sum?: number;
  duration_count?: number;
}

/**
 * Replaces the daily_stats rows of an import `source` (such as 'ga4') for the UTC days
 * `fromDay` to `toDay`. Days for which trackr has data of its own (a rollup or raw
 * pageviews) are skipped, so own counts always win and the sources never add up.
 */
export async function importDaily(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  source: string,
  fromDay: string,
  toDay: string,
  rows: ImportRow[],
): Promise<{ imported: string[]; skipped: string[] }> {
  const h = helpers(flavor);
  const from = Date.parse(`${fromDay}T00:00:00Z`);
  const to = Date.parse(`${toDay}T00:00:00Z`) + DAY_MS;
  const own = await sql<{ day: string }>`
    SELECT day FROM daily_stats
    WHERE site_id = ${siteId} AND source = 'trackr' AND dimension = 'total'
      AND pageviews > 0 AND day >= ${fromDay} AND day <= ${toDay}
    UNION
    SELECT DISTINCT ${h.day("ts")} AS day FROM events
    WHERE site_id = ${siteId} AND type = 'pageview' AND ts >= ${from} AND ts < ${to}`.execute(
    db,
  );
  const skipped = new Set(own.rows.map((r) => String(r.day)));
  const values = rows
    .filter((r) => r.day >= fromDay && r.day <= toDay && !skipped.has(r.day))
    .map((r) => ({
      visitors: 0,
      sessions: 0,
      pageviews: 0,
      bounces: 0,
      events: 0,
      duration_sum: 0,
      duration_count: 0,
      ...r,
      site_id: siteId,
      source,
    }));

  // D1 binds at most 100 parameters per statement: 8 rows of 12 columns
  const chunk = flavor === "postgres" ? 1000 : 8;
  const write = async (tx: Kysely<Database>) => {
    await tx
      .deleteFrom("daily_stats")
      .where("site_id", "=", siteId)
      .where("source", "=", source)
      .where("day", ">=", fromDay)
      .where("day", "<=", toDay)
      .execute();
    for (let i = 0; i < values.length; i += chunk) {
      await tx
        .insertInto("daily_stats")
        .values(values.slice(i, i + chunk))
        .execute();
    }
  };
  if (flavor === "postgres") await db.transaction().execute(write);
  else await write(db);

  const imported = [
    ...new Set(values.filter((r) => r.dimension === "total").map((r) => r.day)),
  ].sort();
  return { imported, skipped: [...skipped].sort() };
}

/**
 * Nightly job: rolls up yesterday for every site, then rolls up and deletes the raw
 * events older than each site's `retention_days`. Returns the number of deleted events.
 */
export async function maintain(
  db: Kysely<Database>,
  flavor: Flavor,
  now: number,
): Promise<number> {
  if (flavor === "postgres") {
    const { rows } = await sql<{
      deleted: string | number;
    }>`SELECT trackr_maintain(${now}) AS deleted`.execute(db);
    return Number(rows[0].deleted);
  }
  const h = helpers(flavor);
  const today0 = now - (now % DAY_MS);
  const sites = await db
    .selectFrom("sites")
    .select(["id", "retention_days"])
    .orderBy("id")
    .execute();
  let deleted = 0;
  for (const site of sites) {
    await rollup(db, flavor, site.id, dayOf(today0 - DAY_MS));
    const cutoff = today0 - Number(site.retention_days) * DAY_MS;
    const days = await sql<{ day: string }>`
      SELECT DISTINCT ${h.day("ts")} AS day FROM events
      WHERE site_id = ${site.id} AND ts < ${cutoff}`.execute(db);
    for (const { day } of days.rows) await rollup(db, flavor, site.id, day);
    const result = await db
      .deleteFrom("events")
      .where("site_id", "=", site.id)
      .where("ts", "<", cutoff)
      .executeTakeFirst();
    deleted += Number(result.numDeletedRows);
  }
  return deleted;
}
