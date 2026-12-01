import type { HandlerConfig, StorageAdapter } from "@casoon/trackr";
import type { TrackrStore } from "@casoon/trackr-store";
import type { Bindings } from "./db";
import { gpcMode } from "./db";

/** Stores library events in the store's `events` table, details in `props`. */
function storage(store: TrackrStore): StorageAdapter {
  return {
    async save(event) {
      await store.insertEvent({
        site_id: event.siteId ?? "",
        type: event.type,
        name: event.name,
        url: event.url,
        host: event.host,
        referrer: event.referrer,
        ts: event.ts,
        session_id: event.sessionId,
        props: {
          ...event.props,
          ...(event.utm && { utm: event.utm }),
          device: { type: event.device, browser: event.browser, os: event.os },
          ...(event.country && { country: event.country }),
        },
      });
    },
    count: (view) => store.countView(view.siteId, view.url, view.ts),
  };
}

/**
 * Configuration of the library's handlers (`/collect`, `/pixel.gif`) on the request's
 * store: daily salts, sites with their domains and forwarding secrets. Every site in
 * the database is accepted from its own domains or with its secret.
 */
export function handlerConfig(
  store: TrackrStore,
  env: Bindings,
): HandlerConfig {
  return {
    storage: storage(store),
    respectGpc: gpcMode(env),
    onBot: (hit) => store.countBot(hit),
    salt: (siteId, day) => store.salt(siteId, day),
    resolveSite: async (siteId) => {
      const site = await store.getSite(siteId);
      return (
        site && {
          id: site.id,
          domains: site.domains,
          forwardSecrets: site.secret_hashes,
        }
      );
    },
  };
}
