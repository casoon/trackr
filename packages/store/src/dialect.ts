import { type RawBuilder, sql } from "kysely";

/** The two SQL dialects the store supports. */
export type Flavor = "sqlite" | "postgres";

/**
 * The few SQL fragments that differ between SQLite and Postgres. Everything else in
 * the queries is written once in the common subset of both.
 */
export interface SqlHelpers {
  /** JSON value at `path` in `column`, as text (`null` when missing). */
  jsonText(column: string, ...path: string[]): RawBuilder<string | null>;
  /** JSON value at `path` in `column`, as a floating-point number. */
  jsonNumber(column: string, ...path: string[]): RawBuilder<number | null>;
  /** JSON value at `path` in `column`, truncated to an integer (as SQLite's CAST AS INTEGER). */
  jsonInteger(column: string, ...path: string[]): RawBuilder<number | null>;
  /** UTC day `YYYY-MM-DD` of a Unix-millisecond column. */
  day(column: string): RawBuilder<string>;
}

function checkPath(path: string[]): void {
  for (const key of path) {
    if (!/^[A-Za-z0-9_]+$/.test(key))
      throw new Error(`Invalid JSON key: ${key}`);
  }
}

const sqlite: SqlHelpers = {
  jsonText(column, ...path) {
    checkPath(path);
    return sql`json_extract(${sql.ref(column)}, ${sql.lit(`$.${path.join(".")}`)})`;
  },
  jsonNumber(column, ...path) {
    checkPath(path);
    return sql`CAST(json_extract(${sql.ref(column)}, ${sql.lit(`$.${path.join(".")}`)}) AS REAL)`;
  },
  jsonInteger(column, ...path) {
    checkPath(path);
    return sql`CAST(json_extract(${sql.ref(column)}, ${sql.lit(`$.${path.join(".")}`)}) AS INTEGER)`;
  },
  day(column) {
    return sql`strftime('%Y-%m-%d', ${sql.ref(column)} / 1000, 'unixepoch')`;
  },
};

const postgres: SqlHelpers = {
  jsonText(column, ...path) {
    checkPath(path);
    return sql`(${sql.ref(column)} #>> ${sql.lit(`{${path.join(",")}}`)})`;
  },
  jsonNumber(column, ...path) {
    checkPath(path);
    return sql`CAST(${sql.ref(column)} #>> ${sql.lit(`{${path.join(",")}}`)} AS DOUBLE PRECISION)`;
  },
  jsonInteger(column, ...path) {
    checkPath(path);
    return sql`CAST(trunc(CAST(${sql.ref(column)} #>> ${sql.lit(`{${path.join(",")}}`)} AS DOUBLE PRECISION)) AS BIGINT)`;
  },
  day(column) {
    return sql`to_char(to_timestamp(${sql.ref(column)} / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  },
};

export function helpers(flavor: Flavor): SqlHelpers {
  return flavor === "sqlite" ? sqlite : postgres;
}
