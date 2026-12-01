// Astro integration: one line in astro.config.mjs puts the client script and a tracking
// route on the site's own domain. The route forwards each event to a trackr portal
// (`createForwarder`), so the browser never talks to another domain.

import type { AstroIntegration } from "astro";
import type { AutoTrackOptions } from "../client/interactions.js";
import type { TrackrRouteConfig } from "./config.js";

export interface TrackrAstroOptions {
  /** Site id in the portal. */
  siteId: string;
  /** Collect endpoint of the portal, e.g. `https://trackr.example.com/api/collect`. */
  endpoint: string;
  /** Route on the site that receives the browser's events. Default `/api/m`. */
  route?: string;
  /** Environment variable holding the site's forwarding secret. Default `TRACKR_FORWARD_SECRET`. */
  secretEnv?: string;
  /** Log every event in the browser console. */
  debug?: boolean;
  /** Optional interactions to observe in the browser. */
  autoTrack?: AutoTrackOptions;
}

const VIRTUAL_CONFIG = "virtual:trackr/config";

export default function trackr(options: TrackrAstroOptions): AstroIntegration {
  return {
    name: "@casoon/trackr",
    hooks: {
      "astro:config:setup": ({
        config,
        injectRoute,
        injectScript,
        updateConfig,
      }) => {
        const pattern = `/${(options.route ?? "/api/m").replace(/^\/+|\/+$/g, "")}`;
        if (pattern.split("/").some((part) => part.startsWith("_"))) {
          throw new Error(
            `[trackr] route "${pattern}": Astro ignores path segments starting with "_"`,
          );
        }
        // With `trailingSlash: "always"` a POST to the path without slash is redirected
        const url = config.trailingSlash === "always" ? `${pattern}/` : pattern;

        const routeConfig: TrackrRouteConfig = {
          endpoint: options.endpoint,
          siteId: options.siteId,
          secretEnv: options.secretEnv ?? "TRACKR_FORWARD_SECRET",
        };
        updateConfig({
          vite: {
            plugins: [
              {
                name: "trackr:config",
                resolveId: (id) =>
                  id === VIRTUAL_CONFIG ? `\0${VIRTUAL_CONFIG}` : undefined,
                load: (id) =>
                  id === `\0${VIRTUAL_CONFIG}`
                    ? `export default ${JSON.stringify(routeConfig)};`
                    : undefined,
              },
            ],
            // The route imports virtual modules, so Vite has to process the package
            ssr: { noExternal: ["@casoon/trackr"] },
          },
        });

        injectRoute({
          pattern,
          entrypoint: new URL("./endpoint.js", import.meta.url),
          prerender: false,
        });
        injectScript(
          "page",
          `import { init${options.autoTrack ? ", track" : ""} } from "@casoon/trackr/client";\ninit(${JSON.stringify(
            {
              endpoint: url,
              ...(options.debug && { debug: true }),
            },
          )});${
            options.autoTrack
              ? `\nimport { observeInteractions } from "@casoon/trackr/client/interactions";\nobserveInteractions(track, ${JSON.stringify(options.autoTrack)});`
              : ""
          }`,
        );
      },
      "astro:config:done": ({ config }) => {
        if (!config.adapter) {
          throw new Error(
            "[trackr] the tracking route runs on request and needs an adapter, e.g. @astrojs/cloudflare",
          );
        }
      },
    },
  };
}
