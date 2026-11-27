import type { HandlerConfig, SiteInfo, TrackrEvent } from "../types.js";
import { isBot, isBotUserAgent } from "./bot.js";
import {
  type ClientInfo,
  clientFromBody,
  clientFromRequest,
  enrich,
  handleGpc,
  resolveSite,
} from "./context.js";
import { secretMatches } from "./forward.js";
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
  client?: { ip?: string; ua?: string; country?: string; gpc?: string };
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
      // Forwarded by a server: the secret replaces the origin check and vouches for `client`
      const authorization = request.headers.get("authorization");
      let site: SiteInfo | null | undefined;
      let client: ClientInfo;
      if (authorization !== null) {
        site = await forwardedSite(config, raw.siteId, authorization);
        if (!site) {
          return json({ error: "Unknown site or invalid secret" }, 403);
        }
        client = clientFromBody(raw.client);
        if (config.botFilter && isBotUserAgent(client.ua)) {
          return new Response("OK");
        }
      } else {
        if (config.botFilter && isBot(request)) {
          return new Response("OK");
        }
        site = await resolveSite(config, raw.siteId, request, true);
        if (site === null) {
          return json({ error: "Unknown site or origin not allowed" }, 403);
        }
        client = clientFromRequest(request, config);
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
      if (await handleGpc(config, client, event)) return new Response("OK");
      event = await enrich(event, client, config, Boolean(privacy.anonymizeIp));

      await config.storage.save(event);
      return new Response("OK");
    } catch {
      return new Response("Error", { status: 500 });
    }
  };
}

async function forwardedSite(
  config: HandlerConfig,
  siteId: string | undefined,
  authorization: string,
): Promise<SiteInfo | null> {
  const secret = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
  if (!secret || !siteId || !config.resolveSite) return null;
  const site = await config.resolveSite(siteId);
  if (!site || !(await secretMatches(secret, site.forwardSecrets ?? []))) {
    return null;
  }
  return site;
}

export { isBot, isBotUserAgent } from "./bot.js";
export {
  type ChannelGroup,
  type ChannelInput,
  channelGroup,
} from "./channel.js";
export {
  type ClientInfo,
  getClientIp,
  getCountry,
  hasGpc,
  hostAllowed,
  requestHost,
} from "./context.js";
export {
  createForwarder,
  createSecret,
  type ForwarderConfig,
  hashSecret,
  secretMatches,
} from "./forward.js";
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
