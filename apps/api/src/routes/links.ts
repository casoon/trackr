import { type Context, Hono } from "hono";
import { mayRead } from "../auth";
import type { AppEnv } from "../db";

const links = new Hono<AppEnv>();

/**
 * GET /links/:siteId
 * Returns the links of a site the request may read, with click counts.
 *
 * GET /l/:code   (mounted at root in index.ts)
 * Redirects to the target URL and records a click event.
 *
 * Links are created with SQL by the owner; there is no write endpoint.
 */

links.get("/:siteId", async (c) => {
  try {
    const store = c.var.store;
    const siteId = c.req.param("siteId");
    if (!mayRead(c, siteId)) {
      return c.json({ error: "Not found" }, 404);
    }

    const site = await store.getSite(siteId);
    if (!site) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    return c.json(await store.listLinks(siteId));
  } catch (error) {
    console.error("Links list error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

/**
 * Redirect handler — mount this at GET /l/:code in index.ts
 */
export async function handleLinkRedirect(
  c: Context<AppEnv>,
): Promise<Response> {
  const store = c.var.store;
  const code = c.req.param("code");
  const demoSiteId = c.env.DEMO_SITE_ID;

  if (!demoSiteId || !code) {
    return new Response("Not found", { status: 404 });
  }

  const link = await store.getLink(code, demoSiteId);

  if (!link) {
    return new Response("Not found", { status: 404 });
  }

  // Record click as a custom event
  try {
    await store.insertEvent({
      site_id: link.site_id,
      type: "event",
      name: "link_click",
      url: link.url,
      props: { link_code: code, link_url: link.url },
      ts: Date.now(),
    });
  } catch {
    // Don't break the redirect on tracking failure
  }

  return Response.redirect(link.url, 302);
}

export default links;
