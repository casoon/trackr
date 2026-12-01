import { type Kysely, sql } from "kysely";
import { DAY_MS, dayOf } from "./daily.js";
import { type Flavor, helpers } from "./dialect.js";
import { SHOP_FUNNEL, type StoredRules } from "./rules.js";
import type { Database } from "./schema.js";
import type { Range } from "./store.js";

// Scope uses an exclusive end. Both databases expose identical funnel-step rows from rules.
export function scope(
  siteId: string,
  from: number,
  until: number,
  archive = false,
) {
  return sql`scope AS (
    SELECT CAST(${siteId} AS TEXT) AS site_id, CAST(${from} AS BIGINT) AS starts, CAST(${until} AS BIGINT) AS ends
    ${
      archive
        ? sql`WHERE NOT EXISTS (
      SELECT 1 FROM business_archive WHERE site_id = ${siteId} AND day = ${dayOf(from)}
    )`
        : sql``
    }
  )`;
}

// Keep these two queries in sync with the SQL functions in the Postgres migration.
export const FUNNEL_CTES = `
  steps AS (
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
  )`;

const FUNNEL_COUNTS = `
  SELECT s.funnel_id, s.revision, s.step_index, COUNT(*) AS sessions
  FROM step_indices s JOIN reached r ON r.funnel_id = s.funnel_id AND r.revision = s.revision
    AND s.step_index < r.progress
  GROUP BY s.funnel_id, s.revision, s.step_index`;

const RULE_ROWS = `
  visits AS (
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
  )`;
const RULE_COUNTS = `
  SELECT dimension, value,
    SUM(CASE WHEN type = 'pageview' THEN 1 ELSE 0 END) AS pageviews,
    SUM(is_key_event) AS key_events,
    SUM(CASE WHEN type = 'pageview' THEN COALESCE(interest_score, 0) ELSE 0 END) AS interest_sum,
    COUNT(CASE WHEN type = 'pageview' THEN interest_score END) AS interest_count
  FROM combined GROUP BY dimension, value`;

interface FunnelCount {
  funnel_id: string;
  revision: string;
  step_index: number;
  sessions: number | string;
}

interface RuleCount {
  dimension: string;
  value: string;
  pageviews: number | string;
  key_events: number | string;
  interest_sum: number | string;
  interest_count: number | string;
}

export async function rollupBusiness(
  db: Kysely<Database>,
  siteId: string,
  day: string,
  archive = false,
): Promise<void> {
  const from = Date.parse(`${day}T00:00:00Z`);
  const window = scope(siteId, from, from + DAY_MS, archive);
  await sql`
    WITH ${window}, ${sql.raw(RULE_ROWS)}, result AS (${sql.raw(RULE_COUNTS)})
    INSERT INTO business_daily (site_id, day, dimension, value, pageviews, key_events, interest_sum, interest_count)
    SELECT ${siteId}, ${day}, dimension, value, pageviews, key_events, interest_sum, interest_count
    FROM result WHERE TRUE
    ON CONFLICT (site_id, day, dimension, value) DO UPDATE SET
      pageviews = excluded.pageviews, key_events = excluded.key_events,
      interest_sum = excluded.interest_sum, interest_count = excluded.interest_count`.execute(
    db,
  );
  await sql`
    WITH RECURSIVE ${window}, ${sql.raw(FUNNEL_CTES)}, result AS (${sql.raw(FUNNEL_COUNTS)})
    INSERT INTO funnel_daily (site_id, day, funnel_id, revision, step_index, sessions)
    SELECT ${siteId}, ${day}, funnel_id, revision, step_index, sessions
    FROM result WHERE TRUE
    ON CONFLICT (site_id, day, funnel_id, revision, step_index) DO UPDATE SET sessions = excluded.sessions`.execute(
    db,
  );
  if (archive) {
    await db
      .insertInto("business_archive")
      .values({ site_id: siteId, day })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
}

// Includes UTC days with shop-only events.
async function daysWithActivity(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  from: number,
  until: number,
) {
  const day = helpers(flavor).day("ts");
  const { rows } = await sql<{ day: string }>`
    SELECT ${day} AS day FROM events WHERE site_id = ${siteId} AND ts >= ${from} AND ts < ${until}
    UNION
    SELECT ${day} AS day FROM ecommerce_events WHERE site_id = ${siteId} AND ts >= ${from} AND ts < ${until}`.execute(
    db,
  );
  return rows.map((row) => row.day);
}

export async function maintainBusinessSqlite(
  db: Kysely<Database>,
  now: number,
) {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const sites = await db
    .selectFrom("sites")
    .select(["id", "retention_days"])
    .execute();
  for (const site of sites) {
    const cutoff = today - site.retention_days * DAY_MS;
    await rollupBusiness(db, site.id, dayOf(today - DAY_MS));
    for (const day of await daysWithActivity(
      db,
      "sqlite",
      site.id,
      0,
      cutoff,
    )) {
      await rollupBusiness(db, site.id, day, true);
    }
  }
}

export async function readFunnels(
  db: Kysely<Database>,
  siteId: string,
  range: Range,
  cutoff: number,
  rules: StoredRules,
) {
  const from = Math.floor(range.from / DAY_MS) * DAY_MS;
  const until = (Math.floor(range.to / DAY_MS) + 1) * DAY_MS;
  const [history, summaries, activeShop, archivedShop] = await Promise.all([
    from < cutoff
      ? db
          .selectFrom("funnel_daily")
          .select(["funnel_id", "revision", "step_index", "sessions"])
          .where("site_id", "=", siteId)
          .where("day", ">=", dayOf(from))
          .where("day", "<", dayOf(Math.min(until, cutoff)))
          .execute()
      : [],
    until > cutoff
      ? sql<FunnelCount>`
      WITH RECURSIVE ${scope(siteId, Math.max(from, cutoff), until)}, ${sql.raw(FUNNEL_CTES)}
      ${sql.raw(FUNNEL_COUNTS)}`
          .execute(db)
          .then((result) => result.rows)
      : [],
    until > cutoff
      ? db
          .selectFrom("ecommerce_events")
          .select("id")
          .where("site_id", "=", siteId)
          .where("ts", ">=", Math.max(from, cutoff))
          .where("ts", "<", until)
          .executeTakeFirst()
      : null,
    from < cutoff
      ? db
          .selectFrom("daily_ecommerce")
          .select("day")
          .where("site_id", "=", siteId)
          .where("day", ">=", dayOf(from))
          .where("day", "<", dayOf(Math.min(until, cutoff)))
          .where("dimension", "=", "total")
          .executeTakeFirst()
      : null,
  ]);
  const counts = new Map<string, number>();
  for (const row of [...history, ...summaries]) {
    const key = `${row.funnel_id}:${row.revision}:${row.step_index}`;
    counts.set(key, (counts.get(key) ?? 0) + Number(row.sessions));
  }
  const definitions =
    activeShop || archivedShop
      ? [...rules.funnels, SHOP_FUNNEL]
      : rules.funnels;
  return definitions.map(({ id, name, steps, revision }) => {
    const values = steps.map(
      (_, index) => counts.get(`${id}:${revision}:${index}`) ?? 0,
    );
    return {
      id,
      name,
      revision,
      steps: steps.map(({ label }, index) => {
        const sessions = values[index];
        const previous = index ? values[index - 1] : sessions;
        return {
          label,
          sessions,
          conversion_rate: previous
            ? Number(((100 * sessions) / previous).toFixed(1))
            : null,
        };
      }),
    };
  });
}

export async function readBusiness(
  db: Kysely<Database>,
  siteId: string,
  range: Range,
  cutoff: number,
  rules: StoredRules,
) {
  const rawFrom = Math.max(range.from, cutoff);
  const [history, raw] = await Promise.all([
    range.from < cutoff
      ? sql<RuleCount>`
      SELECT dimension, value, SUM(pageviews) AS pageviews, SUM(key_events) AS key_events,
        SUM(interest_sum) AS interest_sum, SUM(interest_count) AS interest_count
      FROM business_daily WHERE site_id = ${siteId} AND day >= ${dayOf(range.from)}
        AND day <= ${dayOf(Math.min(range.to, cutoff - 1))}
      GROUP BY dimension, value`
          .execute(db)
          .then((r) => r.rows)
      : [],
    rawFrom <= range.to
      ? sql<RuleCount>`
      WITH ${scope(siteId, rawFrom, range.to + 1)}, ${sql.raw(RULE_ROWS)} ${sql.raw(RULE_COUNTS)}
      `
          .execute(db)
          .then((r) => r.rows)
      : [],
  ]);
  const dimensions = new Map<
    string,
    Map<
      string,
      { pageviews: number; key_events: number; sum: number; count: number }
    >
  >();
  for (const row of [...history, ...raw]) {
    const values = dimensions.get(row.dimension) ?? new Map();
    const value = values.get(row.value) ?? {
      pageviews: 0,
      key_events: 0,
      sum: 0,
      count: 0,
    };
    value.pageviews += Number(row.pageviews);
    value.key_events += Number(row.key_events);
    value.sum += Number(row.interest_sum);
    value.count += Number(row.interest_count);
    values.set(row.value, value);
    dimensions.set(row.dimension, values);
  }
  const interest = (sum: number, count: number) =>
    count ? Number((sum / count).toFixed(1)) : null;
  const rows = (dimension: string) =>
    [...(dimensions.get(dimension) ?? [])]
      .map(([name, value]) => ({
        name,
        pageviews: value.pageviews,
        key_events: value.key_events,
        interest_score: interest(value.sum, value.count),
      }))
      .sort(
        (a, b) =>
          b.pageviews - a.pageviews ||
          b.key_events - a.key_events ||
          a.name.localeCompare(b.name),
      );
  const keyRules = new Map(
    rules.key_events.map((rule) => [rule.eventName, rule]),
  );
  const keyEvents = rows("key_event").map(({ name, key_events }) => ({
    name,
    count: key_events,
    label: keyRules.get(name)?.label ?? name,
    category: keyRules.get(name)?.category ?? null,
  }));
  return {
    overview: {
      interest_score: rows("interest")[0]?.interest_score ?? null,
      key_events: keyEvents.reduce((sum, row) => sum + row.count, 0),
    },
    content_groups: rows("content_group"),
    intents: rows("intent"),
    business_pages: rows("business_page"),
    key_events: keyEvents,
  };
}
