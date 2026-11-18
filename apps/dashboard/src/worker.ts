// Worker entry of the portal: /api/* and /l/* (short links) go to the trackr API,
// everything else to Astro. The nightly cron runs the API's maintenance.
import { handle } from "@astrojs/cloudflare/handler";
import api, { type Bindings } from "@trackr/api";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      url.pathname = url.pathname.slice("/api".length) || "/";
      return api.fetch(new Request(url, request), env, ctx);
    }
    if (url.pathname.startsWith("/l/")) {
      return api.fetch(request, env, ctx);
    }
    return handle(request, env, ctx);
  },
  scheduled: api.scheduled,
} satisfies ExportedHandler<Bindings>;
