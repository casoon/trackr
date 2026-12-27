import type { SessionUser, TrackrStore } from "@casoon/trackr-store";
import { d1Store } from "@casoon/trackr-store/d1";
import { postgresStore } from "@casoon/trackr-store/postgres";
import type { RenderChart } from "@trackr/shared/charts";
import type { DemoEnv } from "./demo";

export type Bindings = DemoEnv & {
  /** Cloudflare D1, used when no Hyperdrive binding is configured */
  DB?: D1Database;
  /** Hyperdrive in front of a Postgres; takes precedence over DB */
  HYPERDRIVE?: Hyperdrive;
  /** Node server: one long-lived store with its own pool; takes precedence over both */
  STORE?: TrackrStore;
  /** What to do with Global Privacy Control (`Sec-GPC: 1`): `count` (default), `drop` or `off` */
  TRACKR_GPC?: string;
  /** Base64 AES-256 key for stored Search Console credentials. */
  GSC_ENCRYPTION_KEY?: string;
  CHART_RENDERER?: RenderChart;
};

/** The settings the Node server passes on from its environment variables. */
export function bindingsFromEnv(
  env: Record<string, string | undefined>,
): Pick<Bindings, "DEMO_SITE_ID" | "GSC_ENCRYPTION_KEY" | "TRACKR_GPC"> {
  return {
    DEMO_SITE_ID: env.DEMO_SITE_ID || undefined,
    GSC_ENCRYPTION_KEY: env.GSC_ENCRYPTION_KEY,
    TRACKR_GPC: env.TRACKR_GPC,
  };
}

/** The `TRACKR_GPC` setting as the library's `respectGpc`. */
export function gpcMode(env: Bindings): "count" | "drop" | false {
  const value = env.TRACKR_GPC?.trim().toLowerCase();
  return value === "drop" ? "drop" : value === "off" ? false : "count";
}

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
