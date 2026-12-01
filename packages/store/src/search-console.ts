import { type CompiledQuery, type Kysely, type RawBuilder, sql } from "kysely";
import type { Flavor } from "./dialect.js";
import type { Database, SiteGscConfigTable } from "./schema.js";

export type GscConfig = Omit<SiteGscConfigTable, "lease_until"> & {
  lease_until: number;
};
export type GscPublicConfig = Pick<
  GscConfig,
  | "property_url"
  | "enabled"
  | "start_day"
  | "last_synced_day"
  | "last_attempt_at"
  | "sync_error"
>;

export type GscQueryType =
  | "brand"
  | "regional"
  | "commercial"
  | "informational"
  | "other";
export interface GscQueryRule {
  type: GscQueryType;
  terms: string[];
  priority: number;
}

export interface GscThresholds {
  potential_impressions: number;
  quick_win_impressions: number;
}

export const GSC_THRESHOLDS: GscThresholds = {
  potential_impressions: 50,
  quick_win_impressions: 100,
};

export interface GscMetrics {
  clicks: number;
  impressions: number;
  position_sum: number;
}

export interface GscDay {
  day: string;
  total: GscMetrics;
  queries: (GscMetrics & {
    query: string;
    country: string;
    device: string;
    query_type: GscQueryType;
  })[];
  pages: (GscMetrics & { page: string; host: string })[];
}

export interface GscReportOptions {
  from: string;
  to: string;
  limit: number;
  host?: string;
  country?: string;
  device?: string;
  thresholds: GscThresholds;
  quickWinCtrBelow?: number;
}

interface Aggregate {
  clicks: string | number | null;
  impressions: string | number | null;
  position_sum: string | number | null;
}

function metrics(row: Aggregate | undefined) {
  const clicks = Number(row?.clicks ?? 0);
  const impressions = Number(row?.impressions ?? 0);
  return {
    clicks,
    impressions,
    ctr: impressions ? (100 * clicks) / impressions : null,
    position: impressions ? Number(row?.position_sum ?? 0) / impressions : null,
  };
}

const SUMS = sql`SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position_sum) AS position_sum`;

const CONFIG_PUBLIC = [
  "property_url",
  "enabled",
  "start_day",
  "last_synced_day",
  "last_attempt_at",
  "sync_error",
] as const;

/** Batch rows below the D1 value size limit, including multi-byte strings. */
function* packRows(rows: readonly object[]) {
  let chunk: string[] = [];
  let size = 0;
  for (const [row_index, data] of rows.entries()) {
    const value = JSON.stringify({ row_index, ...data });
    if (
      chunk.length &&
      (chunk.length === 500 || size + value.length > 250_000)
    ) {
      yield `[${chunk.join(",")}]`;
      chunk = [];
      size = 0;
    }
    chunk.push(value);
    size += value.length;
  }
  if (chunk.length) yield `[${chunk.join(",")}]`;
}

export function gscStore(
  db: Kysely<Database>,
  flavor: Flavor,
  d1?: D1Database,
) {
  const atomic = async (queries: RawBuilder<unknown>[]) => {
    if (d1) {
      const statements = queries.map((query) => {
        const { sql: text, parameters }: CompiledQuery = query.compile(db);
        return d1.prepare(text).bind(...parameters);
      });
      const results = await d1.batch(statements);
      return (results[0].meta.changes ?? 0) > 0;
    }
    return db.transaction().execute(async (tx) => {
      const result = await queries[0].execute(tx);
      if (!result.numAffectedRows) return false;
      for (const query of queries.slice(1)) await query.execute(tx);
      return true;
    });
  };

  return {
    gscConfig: (siteId: string) =>
      db
        .selectFrom("site_gsc_config")
        .selectAll()
        .where("site_id", "=", siteId)
        .executeTakeFirst(),
    gscPublicConfig: (siteId: string) =>
      db
        .selectFrom("site_gsc_config")
        .select(CONFIG_PUBLIC)
        .where("site_id", "=", siteId)
        .executeTakeFirst(),
    gscEnabledSites: async () =>
      (
        await db
          .selectFrom("site_gsc_config")
          .select("site_id")
          .where("enabled", "=", 1)
          .orderBy("site_id")
          .execute()
      ).map(({ site_id }) => site_id),

    async saveGscConfig(
      config: Pick<
        GscConfig,
        "site_id" | "property_url" | "credentials_enc" | "enabled" | "start_day"
      >,
      expectedVersion?: string,
    ) {
      const { site_id, ...fields } = config;
      const changes = {
        ...fields,
        version: crypto.randomUUID(),
        lease_token: null,
        lease_until: 0,
        sync_error: null,
        updated_at: new Date().toISOString(),
      };
      if (!expectedVersion) {
        const result = await db
          .insertInto("site_gsc_config")
          .values({
            site_id,
            ...changes,
            last_synced_day: null,
            last_attempt_at: null,
          })
          .onConflict((oc) => oc.column("site_id").doNothing())
          .executeTakeFirst();
        return result.numInsertedOrUpdatedRows === 1n;
      }
      const result = await db
        .updateTable("site_gsc_config")
        .set(({ eb }) => ({
          ...changes,
          last_synced_day: eb
            .case()
            .when(
              eb.or([
                eb("property_url", "!=", fields.property_url),
                eb("start_day", ">", fields.start_day),
              ]),
            )
            .then(null)
            .else(eb.ref("last_synced_day"))
            .end(),
          last_attempt_at: eb
            .case()
            .when("property_url", "!=", fields.property_url)
            .then(null)
            .else(eb.ref("last_attempt_at"))
            .end(),
        }))
        .where("site_id", "=", site_id)
        .where("version", "=", expectedVersion)
        .executeTakeFirst();
      return result.numUpdatedRows === 1n;
    },

    async claimGsc(siteId: string, now: number) {
      const token = crypto.randomUUID();
      return db
        .updateTable("site_gsc_config")
        .set({
          lease_token: token,
          lease_until: now + 15 * 60_000,
          last_attempt_at: new Date(now).toISOString(),
        })
        .where("site_id", "=", siteId)
        .where("enabled", "=", 1)
        .where("lease_until", "<=", now)
        .returningAll()
        .executeTakeFirst();
    },

    async finishGsc(config: GscConfig, error: string | null) {
      await db
        .updateTable("site_gsc_config")
        .set({
          lease_token: null,
          lease_until: 0,
          sync_error: error,
        })
        .where("site_id", "=", config.site_id)
        .where("version", "=", config.version)
        .where("lease_token", "=", config.lease_token)
        .execute();
    },

    async publishGscDay(config: GscConfig, data: GscDay) {
      const {
        site_id: siteId,
        property_url: property,
        lease_token: token,
        version,
      } = config;
      const { day, total } = data;
      const claimed = sql`EXISTS (SELECT 1 FROM site_gsc_config
        WHERE site_id = ${siteId} AND version = ${version} AND lease_token = ${token}
          AND enabled = 1)`;
      // The first statement locks the config row on Postgres for the full transaction.
      // D1 executes the same statements as a single atomic batch.
      const queries: RawBuilder<unknown>[] = [
        sql`UPDATE site_gsc_config SET last_synced_day = CASE
          WHEN last_synced_day IS NULL OR last_synced_day < ${day} THEN ${day} ELSE last_synced_day END
          WHERE site_id = ${siteId} AND version = ${version} AND lease_token = ${token} AND enabled = 1`,
        sql`DELETE FROM gsc_query_daily WHERE site_id = ${siteId} AND property_url = ${property} AND day = ${day} AND ${claimed}`,
        sql`DELETE FROM gsc_page_daily WHERE site_id = ${siteId} AND property_url = ${property} AND day = ${day} AND ${claimed}`,
        sql`INSERT INTO gsc_site_daily (site_id, property_url, day, search_type, clicks, impressions, position_sum)
          SELECT ${siteId}, ${property}, ${day}, 'web', ${total.clicks}, ${total.impressions}, ${total.position_sum}
          WHERE ${claimed}
          ON CONFLICT (site_id, property_url, search_type, day) DO UPDATE SET
            clicks = excluded.clicks, impressions = excluded.impressions, position_sum = excluded.position_sum`,
      ];
      // Bounded JSON values avoid D1's placeholder limit and bulky SQL strings.
      for (const item of [
        {
          table: "gsc_query_daily",
          rows: data.queries,
          fields: ["query", "country", "device", "query_type"],
        },
        { table: "gsc_page_daily", rows: data.pages, fields: ["page", "host"] },
      ] as const) {
        const fields = [
          "row_index",
          ...item.fields,
          "clicks",
          "impressions",
          "position_sum",
        ];
        const columnTypes = (field: string) =>
          field === "position_sum"
            ? "double precision"
            : field === "clicks" ||
                field === "impressions" ||
                field === "row_index"
              ? "bigint"
              : "text";
        for (const payload of packRows(item.rows)) {
          const columns = sql.join(fields.map((name) => sql.ref(name)));
          const values =
            flavor === "postgres"
              ? columns
              : sql.join(
                  fields.map(
                    (name) => sql`json_extract(value, ${`$.${name}`})`,
                  ),
                );
          const source =
            flavor === "postgres"
              ? sql`jsonb_to_recordset(CAST(${payload} AS jsonb)) AS r(${sql.join(fields.map((name) => sql`${sql.ref(name)} ${sql.raw(columnTypes(name))}`))})`
              : sql`json_each(${payload})`;
          queries.push(sql`INSERT INTO ${sql.table(item.table)} (site_id, property_url, day, ${columns})
            SELECT ${siteId}, ${property}, ${day}, ${values} FROM ${source} WHERE ${claimed}`);
        }
      }
      return atomic(queries);
    },

    async seo(siteId: string, property: string, options: GscReportOptions) {
      const { from, to, limit, host, country, device, thresholds } = options;
      const days = sql`site_id = ${siteId} AND property_url = ${property} AND day >= ${from} AND day <= ${to}`;
      const totals = sql`FROM gsc_site_daily WHERE ${days} AND search_type = 'web'`;
      const queryFilter = sql`WHERE ${days}
        ${country ? sql`AND country = ${country}` : sql``}
        ${device ? sql`AND device = ${device}` : sql``}`;
      const ranked = sql`WITH selected AS (
          SELECT * FROM gsc_query_daily ${queryFilter}
        ), counts AS (
          SELECT query, ${SUMS} FROM selected GROUP BY query
        ), latest AS (
          SELECT query, query_type, ROW_NUMBER() OVER (PARTITION BY query ORDER BY day DESC) AS ordinal
          FROM selected
        ), ranked AS (
          SELECT c.*, l.query_type FROM counts c JOIN latest l ON l.query = c.query AND l.ordinal = 1
        )`;
      type QueryRow = Aggregate & { query: string; query_type: GscQueryType };
      const candidates = (
        min: number,
        maxPosition: number,
        ctrBelow?: number,
      ) =>
        sql<QueryRow>`
        ${ranked}
        SELECT * FROM ranked WHERE impressions >= ${min}
          AND position_sum >= 4 * impressions AND position_sum <= ${maxPosition} * impressions
          ${ctrBelow === undefined ? sql`` : sql`AND clicks * 100.0 < ${ctrBelow} * impressions`}
        ORDER BY impressions DESC, position_sum * 1.0 / impressions, query LIMIT ${limit}`.execute(
          db,
        );
      const [
        overview,
        timeseries,
        queries,
        pages,
        types,
        potential,
        quickWins,
      ] = await Promise.all([
        sql<Aggregate>`SELECT ${SUMS} ${totals}`.execute(db),
        sql<
          Aggregate & { day: string }
        >`SELECT day, clicks, impressions, position_sum ${totals} ORDER BY day`.execute(
          db,
        ),
        sql<QueryRow>`${ranked} SELECT * FROM ranked ORDER BY clicks DESC, impressions DESC, query LIMIT ${limit}`.execute(
          db,
        ),
        sql<Aggregate & { page: string; host: string }>`
          SELECT page, host, ${SUMS} FROM gsc_page_daily WHERE ${days}
          ${host ? sql`AND host = ${host}` : sql``}
          GROUP BY page, host ORDER BY clicks DESC, impressions DESC, page LIMIT ${limit}`.execute(
          db,
        ),
        sql<Aggregate & { query_type: GscQueryType }>`
          ${ranked} SELECT query_type, ${SUMS} FROM ranked
          GROUP BY query_type ORDER BY impressions DESC, query_type`.execute(
          db,
        ),
        candidates(thresholds.potential_impressions, 20),
        candidates(
          thresholds.quick_win_impressions,
          15,
          options.quickWinCtrBelow,
        ),
      ]);
      const queryRows = (rows: QueryRow[]) =>
        rows.map((row) => ({
          query: row.query,
          query_type: row.query_type,
          ...metrics(row),
        }));
      return {
        overview: metrics(overview.rows[0]),
        timeseries: timeseries.rows.map((row) => ({
          day: row.day,
          ...metrics(row),
        })),
        top_queries: queryRows(queries.rows),
        top_pages: pages.rows.map((row) => ({
          page: row.page,
          host: row.host,
          ...metrics(row),
        })),
        query_types: types.rows.map((row) => ({
          query_type: row.query_type,
          ...metrics(row),
        })),
        seo_potential: queryRows(potential.rows),
        quick_wins: queryRows(quickWins.rows),
      };
    },
  };
}

export type GscStore = ReturnType<typeof gscStore>;
