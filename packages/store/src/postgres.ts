import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type { Database } from "./schema.js";
import { createStore, type TrackrStore } from "./store.js";

/**
 * Store on a Postgres connection string. By default with one connection that opens on
 * the first query: meant for one store per request behind a pooler such as Cloudflare
 * Hyperdrive (`env.HYPERDRIVE.connectionString`); call `close()` when the request is
 * done. A long-lived server passes a larger `max` and keeps the store.
 */
export function postgresStore(
  connectionString: string,
  { max = 1 }: { max?: number } = {},
): TrackrStore {
  return createStore(
    new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new pg.Pool({ connectionString, max }),
      }),
    }),
    "postgres",
  );
}
