import type { HandlerConfig, StorageAdapter } from "@casoon/trackr";
import type { TrackrStore } from "@casoon/trackr-store";
import type { Bindings } from "./db";
import { isDemoSite } from "./demo";

/** Stores library events in the store's `events` table, details in `props`. */
function storage(store: TrackrStore): StorageAdapter {
  return {
    async save(event) {
      await store.insertEvent({
        site_id: event.siteId ?? "",
        type: event.type,
        name: event.name,
        url: event.url,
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
  };
}

/**
 * Configuration of the library's handlers (`/collect`, `/pixel.gif`) on the request's
 * store: daily salts, sites with their domains and forwarding secrets. Only the demo
 * site is accepted.
 */
export function handlerConfig(
  store: TrackrStore,
  env: Bindings,
): HandlerConfig {
  return {
    storage: storage(store),
    salt: (siteId, day) => store.salt(siteId, day),
    resolveSite: async (siteId) => {
      if (!isDemoSite(env, siteId)) return null;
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
