import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type { Database } from "./schema.js";
import { createStore, type TrackrStore } from "./store.js";

/**
 * Store on a Postgres connection string, with one connection that opens on the first
 * query. Meant for one store per request behind a pooler such as Cloudflare Hyperdrive
 * (`env.HYPERDRIVE.connectionString`); call `close()` when the request is done.
 */
export function postgresStore(connectionString: string): TrackrStore {
  return createStore(
    new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new pg.Pool({ connectionString, max: 1 }),
      }),
    }),
    "postgres",
  );
}
