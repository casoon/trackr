import type { HandlerConfig, TrackrEvent } from "../types.js";
import { isBot } from "./bot.js";
import { enrich, resolveSite } from "./context.js";
import { applyPrivacy, resolvePrivacyConfig } from "./privacy.js";
import { validateEvent } from "./validate.js";

interface RawEvent {
  type: "pageview" | "event";
  url: string;
  ts: number;
  siteId?: string;
  name?: string;
  referrer?: string;
  utm?: Record<string, string>;
  props?: Record<string, string | number | boolean>;
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export function createHandler(
  config: HandlerConfig,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    if (config.botFilter && isBot(request)) {
      return new Response("OK");
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json(
        {
          error: "Invalid event",
          details: [{ field: "body", message: "Invalid JSON" }],
        },
        400,
      );
    }

    const errors = validateEvent(body, {
      requireSiteId: Boolean(config.resolveSite),
    });
    if (errors.length > 0) {
      return json({ error: "Invalid event", details: errors }, 400);
    }
    const raw = body as RawEvent;

    try {
      const site = await resolveSite(config, raw.siteId, request, true);
      if (site === null) {
        return json({ error: "Unknown site or origin not allowed" }, 403);
      }

      const privacy = resolvePrivacyConfig(config.privacy);
      let event: TrackrEvent = applyPrivacy(
        {
          type: raw.type,
          name: raw.name,
          url: raw.url,
          referrer: raw.referrer,
          utm: raw.utm,
          props: raw.props,
          ts: raw.ts,
          ...(site && { siteId: site.id }),
        },
        privacy,
      );
      event = await enrich(
        event,
        request,
        config,
        Boolean(privacy.anonymizeIp),
      );

      await config.storage.save(event);
      return new Response("OK");
    } catch {
      return new Response("Error", { status: 500 });
    }
  };
}

export { isBot } from "./bot.js";
export { getClientIp, getCountry, hostAllowed } from "./context.js";
export {
  anonymizeIp,
  applyPrivacy,
  createSessionId,
  resolvePrivacyConfig,
  sanitizeProps,
  stripPii,
} from "./privacy.js";
export { memorySalt, randomSalt } from "./salt.js";
export { detectBrowser, detectDevice, detectOs } from "./ua.js";
export {
  type ValidateOptions,
  type ValidationError,
  validateEvent,
} from "./validate.js";
