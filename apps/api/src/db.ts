import type { TrackrStore } from "@casoon/trackr-store";
import { d1Store } from "@casoon/trackr-store/d1";
import type { DemoEnv } from "./demo";

export type Bindings = DemoEnv & {
  DB: D1Database;
};

/** The database behind every route: @casoon/trackr-store on the D1 binding. */
export function storeFor(env: Bindings): TrackrStore {
  return d1Store(env.DB);
}
