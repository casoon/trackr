// The tracking route the integration injects: forwards the browser's event to the portal.

import { getSecret } from "astro:env/server";
import config from "virtual:trackr/config";
import type { APIRoute } from "astro";
import { createForwarder } from "../server/forward.js";

export const prerender = false;

let forward: ((request: Request) => Promise<Response>) | null = null;

export const POST: APIRoute = ({ request }) => {
  if (!forward) {
    const secret = getSecret(config.secretEnv);
    if (!secret) {
      console.error(
        `[trackr] ${config.secretEnv} is not set; events are not forwarded`,
      );
      return new Response("Forwarding secret missing", { status: 500 });
    }
    forward = createForwarder({
      endpoint: config.endpoint,
      secret,
      siteId: config.siteId,
    });
  }
  return forward(request);
};
