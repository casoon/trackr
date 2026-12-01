import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";
import type { Database } from "./schema.js";
import { createStore, type TrackrStore } from "./store.js";

/** Store on a Cloudflare D1 binding. Cheap to create, so one per request is fine. */
export function d1Store(database: D1Database): TrackrStore {
  return createStore(
    new Kysely<Database>({ dialect: new D1Dialect({ database }) }),
    "sqlite",
    database,
  );
}
