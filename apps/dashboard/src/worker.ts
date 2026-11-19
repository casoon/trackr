// Worker entry of the portal on Cloudflare: static pages from the assets binding, the API
// under /api and short links under /l (src/portal.ts). The nightly cron runs the API's
// maintenance.
import api, { type Bindings } from "@trackr/api";
import { portalFetch } from "./portal";

type Env = Bindings & { ASSETS: Fetcher };

export default {
  fetch: (request, env, ctx) =>
    portalFetch(request, env, ctx, (req) => env.ASSETS.fetch(req)),
  scheduled: api.scheduled,
} satisfies ExportedHandler<Env>;
