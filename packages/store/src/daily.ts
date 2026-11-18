import { type Kysely, type RawBuilder, sql } from "kysely";
import { type Flavor, helpers, type SqlHelpers } from "./dialect.js";
import type { Database } from "./schema.js";

// Daily totals (daily_stats) and the raw queries that count the same way.
//
// Definitions, shared by the raw queries, the SQLite rollup below and the Postgres
// functions in migrations/postgres/0004_daily_stats.sql (change them together):
//   visitor   distinct session ID (daily salted hash); a pageview without one counts alone
//   session   pageviews of one visitor with gaps of at most 30 minutes
//   bounce    session with a single pageview
//   pageviews events of type 'pageview' only
//   duration  props.engagement_seconds of pageviews, averaged over those that have it

export const DAY_MS = 86_400_000;
const SESSION_GAP_MS = 1_800_000;
const TAB = "\t";

/** Dimensions besides 'total' and 'event'; values come from pageview rows. */
export const DIMENSIONS = [
  "page",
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

/** Splits a `utm` value back into source, medium and campaign (empty → null). */
export function splitUtm(value: string) {
  const [source, medium, campaign] = value.split(TAB).map((v) => v || null);
  return { source, medium, campaign };
}

/**
 * CTEs `pv` (pageviews with visitor key `vk` and engagement `eng`), `gaps`, `numbered`
 * and `sess` (one row per session with its page count) for one site and time window.
 */
function pageviewCtes(
  h: SqlHelpers,
  siteId: string,
  window: RawBuilder<unknown>,
): RawBuilder<unknown> {
  return sql`
    pv AS (
      SELECT id, ts, url, referrer, props,
        COALESCE(session_id, 'e' || CAST(id AS TEXT)) AS vk,
        ${h.jsonInteger("props", "engagement_seconds")} AS eng
      FROM events
      WHERE site_id = ${siteId} AND ${window} AND type = 'pageview'
    ),
    gaps AS (
      SELECT id, ts, vk,
        CASE WHEN ts - LAG(ts) OVER (PARTITION BY vk ORDER BY ts, id) <= ${sql.lit(SESSION_GAP_MS)} THEN 0 ELSE 1 END AS starts
      FROM pv
    ),
    numbered AS (
      SELECT vk, SUM(starts) OVER (PARTITION BY vk ORDER BY ts, id ROWS UNBOUNDED PRECEDING) AS sn
      FROM gaps
    ),
    sess AS (
      SELECT vk, sn, COUNT(*) AS pages FROM numbered GROUP BY vk, sn
    )`;
}

/**
 * One row per pageview and dimension. A cross join with a VALUES list instead of one
 * UNION ALL per dimension: D1 allows at most five terms in a compound SELECT.
 */
function dimensionRows(h: SqlHelpers): RawBuilder<unknown> {
  const names = sql.join(DIMENSIONS.map((d) => sql`(${sql.lit(d)})`));
  const cases = sql.join(
    DIMENSIONS.map((d) => sql`WHEN ${sql.lit(d)} THEN ${dimensionValue(h, d)}`),
    sql` `,
  );
  return sql`
    SELECT d.dimension, CASE d.dimension ${cases} END AS value, vk, eng
    FROM pv CROSS JOIN (SELECT column1 AS dimension FROM (VALUES ${names}) v) d`;
}

/** Totals, days and dimension values of one part of a range (raw or daily). */
export interface Part {
  visitors: number;
  sessions: number;
  pageviews: number;
  bounces: number;
  durationSum: number;
  durationCount: number;
  days: { date: string; visitors: number; pageviews: number }[];
  values: {
    dimension: Dimension;
    value: string;
    visitors: number;
    pageviews: number;
    durationSum: number;
    durationCount: number;
  }[];
}

function toValues(rows: Row[]): Part["values"] {
  return rows.map((r) => ({
    dimension: r.dimension,
    value: String(r.value),
    visitors: Number(r.visitors),
    pageviews: Number(r.pageviews),
    durationSum: Number(r.duration_sum),
    durationCount: Number(r.duration_count),
  }));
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
  const ctes = pageviewCtes(h, siteId, sql`ts >= ${from} AND ts <= ${to}`);
  const [totals, days, values] = await Promise.all([
    sql<Row>`
      WITH ${ctes}
      SELECT
        (SELECT COUNT(DISTINCT vk) FROM pv) AS visitors,
        (SELECT COUNT(*) FROM sess) AS sessions,
        (SELECT COUNT(*) FROM pv) AS pageviews,
        (SELECT COUNT(*) FROM sess WHERE pages = 1) AS bounces,
        (SELECT COALESCE(SUM(eng), 0) FROM pv) AS duration_sum,
        (SELECT COUNT(eng) FROM pv) AS duration_count`.execute(db),
    sql<Row>`
      WITH ${ctes}
      SELECT ${h.day("ts")} AS date, COUNT(DISTINCT vk) AS visitors, COUNT(*) AS pageviews
      FROM pv GROUP BY 1 ORDER BY 1`.execute(db),
    sql<Row>`
      WITH ${ctes}, dims AS (${dimensionRows(h)})
      SELECT dimension, value, COUNT(DISTINCT vk) AS visitors, COUNT(*) AS pageviews,
        COALESCE(SUM(eng), 0) AS duration_sum, COUNT(eng) AS duration_count
      FROM dims WHERE value IS NOT NULL GROUP BY dimension, value`.execute(db),
  ]);
  const t = totals.rows[0];
  return {
    visitors: Number(t.visitors),
    sessions: Number(t.sessions),
    pageviews: Number(t.pageviews),
    bounces: Number(t.bounces),
    durationSum: Number(t.duration_sum),
    durationCount: Number(t.duration_count),
    days: days.rows.map((r) => ({
      date: String(r.date),
      visitors: Number(r.visitors),
      pageviews: Number(r.pageviews),
    })),
    values: toValues(values.rows),
  };
}

/** Counts from daily_stats for the UTC days `fromDay` to `toDay` (inclusive). */
export async function readDaily(
  db: Kysely<Database>,
  siteId: string,
  fromDay: string,
  toDay: string,
): Promise<Part> {
  const where = sql`site_id = ${siteId} AND source = 'trackr' AND day >= ${fromDay} AND day <= ${toDay}`;
  const [days, values] = await Promise.all([
    sql<Row>`
      SELECT day, visitors, sessions, pageviews, bounces, duration_sum, duration_count
      FROM daily_stats WHERE ${where} AND dimension = 'total' ORDER BY day`.execute(
      db,
    ),
    sql<Row>`
      SELECT dimension, value, SUM(visitors) AS visitors, SUM(pageviews) AS pageviews,
        SUM(duration_sum) AS duration_sum, SUM(duration_count) AS duration_count
      FROM daily_stats WHERE ${where} AND dimension NOT IN ('total', 'event')
      GROUP BY dimension, value`.execute(db),
  ]);
  const sum = (key: string) =>
    days.rows.reduce((n, r) => n + Number(r[key]), 0);
  return {
    visitors: sum("visitors"),
    sessions: sum("sessions"),
    pageviews: sum("pageviews"),
    bounces: sum("bounces"),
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
  await sql`
    INSERT INTO daily_stats (site_id, day, dimension, value, source, visitors, sessions,
                             pageviews, bounces, events, duration_sum, duration_count)
    WITH ${pageviewCtes(h, siteId, window)}, dims AS (${dimensionRows(h)})
    SELECT ${siteId}, ${day}, 'total', '', 'trackr',
      (SELECT COUNT(DISTINCT vk) FROM pv),
      (SELECT COUNT(*) FROM sess),
      (SELECT COUNT(*) FROM pv),
      (SELECT COUNT(*) FROM sess WHERE pages = 1),
      (SELECT COUNT(*) FROM events WHERE site_id = ${siteId} AND ${window} AND type = 'event'),
      (SELECT COALESCE(SUM(eng), 0) FROM pv),
      (SELECT COUNT(eng) FROM pv)
    UNION ALL
    SELECT ${siteId}, ${day}, dimension, value, 'trackr', COUNT(DISTINCT vk), 0, COUNT(*), 0, 0,
      COALESCE(SUM(eng), 0), COUNT(eng)
    FROM dims WHERE value IS NOT NULL GROUP BY dimension, value
    UNION ALL
    SELECT ${siteId}, ${day}, 'event', name, 'trackr', COUNT(DISTINCT session_id), 0, 0, 0, COUNT(*), 0, 0
    FROM events
    WHERE site_id = ${siteId} AND ${window} AND type = 'event' AND name IS NOT NULL
    GROUP BY name`.execute(db);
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
