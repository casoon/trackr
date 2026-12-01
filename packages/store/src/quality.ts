import { type Kysely, sql } from "kysely";
import { DAY_MS, dayOf, qualityRows, sessionCtes } from "./daily.js";
import { type Flavor, helpers } from "./dialect.js";
import type { Database } from "./schema.js";
import type { Range } from "./store.js";

interface QualityRow {
  day: string;
  value: string;
  sessions: number | string;
  pageviews: number | string;
  bounces: number | string;
  events: number | string;
  duration_sum: number | string;
}

function totals() {
  return {
    sessions: 0,
    pageviews: 0,
    non_engaged_sessions: 0,
    single_page_zero_seconds: 0,
    duration_seconds: 0,
  };
}

function add(target: ReturnType<typeof totals>, row: QualityRow) {
  target.sessions += Number(row.sessions);
  target.pageviews += Number(row.pageviews);
  target.non_engaged_sessions += Number(row.bounces);
  target.single_page_zero_seconds += Number(row.events);
  target.duration_seconds += Number(row.duration_sum);
}

export async function readQuality(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  range: Range,
  cutoff: number,
) {
  const { from, to } = range;
  const rawFrom = Math.max(from, cutoff);
  const firstDay = Math.floor(rawFrom / DAY_MS) * DAY_MS;
  const [history, raw, bots] = await Promise.all([
    from < cutoff
      ? db
          .selectFrom("daily_stats")
          .select([
            "day",
            "value",
            "sessions",
            "pageviews",
            "bounces",
            "events",
            "duration_sum",
          ])
          .where("site_id", "=", siteId)
          .where("source", "=", "trackr")
          .where("dimension", "=", "quality")
          .where("day", ">=", dayOf(from))
          .where("day", "<=", dayOf(Math.min(to, cutoff - 1)))
          .execute()
      : [],
    rawFrom <= to
      ? sql<QualityRow>`
          WITH ${sessionCtes(helpers(flavor), siteId, sql`ts >= ${firstDay} AND ts <= ${to}`, true)}
          ${qualityRows(flavor, rawFrom)}`
          .execute(db)
          .then(({ rows }) => rows)
      : [],
    db
      .selectFrom("daily_bots")
      .select(["day", "host", "bot_category", "bot_name", "hits"])
      .where("site_id", "=", siteId)
      .where("day", ">=", dayOf(from))
      .where("day", "<=", dayOf(to))
      .orderBy(["day", "bot_category", "bot_name", "host"])
      .execute(),
  ]);

  const summary = totals();
  const days = new Map<string, ReturnType<typeof totals>>();
  const breakdown = [...history, ...raw].map((row) => {
    add(summary, row);
    const daily = days.get(row.day) ?? totals();
    add(daily, row);
    days.set(row.day, daily);

    const [host, country, referrer, source, medium] = JSON.parse(row.value) as [
      string | null,
      string | null,
      string | null,
      string | null,
      string | null,
    ];
    const counts = totals();
    add(counts, row);
    return { day: row.day, host, country, referrer, source, medium, ...counts };
  });

  const { sessions, pageviews, non_engaged_sessions, duration_seconds } =
    summary;
  return {
    overview: {
      ...summary,
      bounce_rate: sessions
        ? Number(((100 * non_engaged_sessions) / sessions).toFixed(1))
        : 0,
      views_per_session: sessions
        ? Number((pageviews / sessions).toFixed(2))
        : 0,
      avg_session_duration: sessions
        ? Math.round(duration_seconds / sessions)
        : 0,
      bot_hits: bots.reduce((total, row) => total + Number(row.hits), 0),
    },
    timeseries: [...days]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, counts]) => ({ day, ...counts })),
    breakdown,
    bots: bots.map(({ host, hits, ...row }) => ({
      ...row,
      host: host || null,
      hits: Number(hits),
    })),
  };
}
