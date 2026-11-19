import type { SessionUser, TrackrStore } from "@casoon/trackr-store";
import { d1Store } from "@casoon/trackr-store/d1";
import { postgresStore } from "@casoon/trackr-store/postgres";
import type { DemoEnv } from "./demo";

export type Bindings = DemoEnv & {
  /** Cloudflare D1, used when no Hyperdrive binding is configured */
  DB?: D1Database;
  /** Hyperdrive in front of a Postgres; takes precedence over DB */
  HYPERDRIVE?: Hyperdrive;
  /** Node server: one long-lived store with its own pool; takes precedence over both */
  STORE?: TrackrStore;
};

/** Hono environment of every route: the bindings, the request's store and the signed-in user. */
export type AppEnv = {
  Bindings: Bindings;
  Variables: { store: TrackrStore; user: SessionUser | null };
};

/** The database behind the routes: Postgres through Hyperdrive if bound, otherwise D1. */
export function openStore(env: Bindings): TrackrStore {
  if (env.HYPERDRIVE) return postgresStore(env.HYPERDRIVE.connectionString);
  if (env.DB) return d1Store(env.DB);
  throw new Error("No database binding: configure HYPERDRIVE or DB");
}
