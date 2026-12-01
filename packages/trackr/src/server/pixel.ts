import type { HandlerConfig, TrackrEvent } from "../types.js";
import { handleBot } from "./bot.js";
import {
  clientFromRequest,
  enrich,
  eventHost,
  handleGpc,
  pageUrlHost,
  resolveSite,
} from "./context.js";
import { applyPrivacy, resolvePrivacyConfig } from "./privacy.js";

/**
 * Creates a handler for pixel tracking — returns a 1×1 transparent GIF
 * and records a pageview event based on query parameters.
 *
 * Use this for tracking email opens, external embeds, or any context
 * where JavaScript is unavailable.
 *
 * Query parameters:
 *   url   — the page/context being tracked (required)
 *   ref   — referrer (optional)
 *   siteId — site id (required when `resolveSite` is configured; no origin check here)
 *
 * Usage:
 *   import { createPixelHandler } from "@casoon/trackr/server/pixel";
 *   import { postgres } from "@casoon/trackr/storage/postgres";
 *
 *   const pixel = createPixelHandler({
 *     storage: postgres(process.env.DATABASE_URL),
 *     privacy: { anonymizeIp: true, stripPii: true },
 *     botFilter: true,
 *   });
 *
 *   // In your route handler (Hono, Cloudflare Workers, etc.):
 *   app.get("/pixel.gif", (req) => pixel(req));
 */

// Minimal 1×1 transparent GIF (35 bytes)
const TRANSPARENT_GIF = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
  0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x21, 0xf9, 0x04, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02,
  0x44, 0x01, 0x00, 0x3b,
]);

// Built per request: Workers refuse a Response created at module scope.
function gifResponse(): Response {
  return new Response(TRANSPARENT_GIF, {
    status: 200,
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
    },
  });
}

export function createPixelHandler(
  config: HandlerConfig,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    try {
      const reqUrl = new URL(request.url);
      const trackedUrl = reqUrl.searchParams.get("url");

      if (!trackedUrl || trackedUrl.length > 2048) {
        return gifResponse();
      }

      const site = await resolveSite(
        config,
        reqUrl.searchParams.get("siteId") ?? undefined,
        request,
        false,
      );
      if (site === null) {
        return gifResponse();
      }

      const host = eventHost(pageUrlHost(trackedUrl), site);
      const client = clientFromRequest(request, config);
      if (await handleBot(config, client, site?.id ?? "", host, request)) {
        return gifResponse();
      }
      const privacy = resolvePrivacyConfig(config.privacy);
      let event: TrackrEvent = applyPrivacy(
        {
          type: "pageview",
          url: trackedUrl,
          ...(host && { host }),
          referrer: reqUrl.searchParams.get("ref")?.slice(0, 2048) ?? undefined,
          props: { pixel: true },
          ts: Date.now(),
          ...(site && { siteId: site.id }),
        },
        privacy,
      );
      if (await handleGpc(config, client, event)) return gifResponse();
      event = await enrich(event, client, config, Boolean(privacy.anonymizeIp));

      await config.storage.save(event);
    } catch {
      // Always return the GIF — never let tracking errors break the response
    }

    return gifResponse();
  };
}
