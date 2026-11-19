// Routing of the portal, shared by the Cloudflare worker and the Node server: the API
// under /api, short links under /l, former URLs redirected, the static pages otherwise.
import api, { type Bindings } from "@trackr/api";

export function portalFetch(
  request: Request,
  env: Bindings,
  ctx: ExecutionContext | undefined,
  assets: (request: Request) => Response | Promise<Response>,
): Response | Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    url.pathname = url.pathname.slice("/api".length) || "/";
    return api.fetch(new Request(url, request), env, ctx);
  }
  if (url.pathname.startsWith("/l/")) {
    return api.fetch(request, env, ctx);
  }
  // Former site-management URLs: sites are picked in the header now.
  if (
    /^\/sites\/?$/.test(url.pathname) ||
    url.pathname.startsWith("/dashboard/")
  ) {
    return Response.redirect(new URL("/", url), 301);
  }
  return assets(request);
}
