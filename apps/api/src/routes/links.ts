import { type Context, Hono } from "hono";
import { type Bindings, getSiteById } from "../db";
import { isDemoSite } from "../demo";

const links = new Hono<{ Bindings: Bindings }>();

/**
 * GET /links/:siteId
 * Returns all links of the demo site with click counts.
 *
 * GET /l/:code   (mounted at root in index.ts)
 * Redirects to the target URL and records a click event.
 *
 * Links are created with SQL by the owner; there is no write endpoint.
 */

links.get("/:siteId", async (c) => {
  try {
    const db = c.env.DB;
    const siteId = c.req.param("siteId");
    if (!isDemoSite(c.env, siteId)) {
      return c.json({ error: "Not found" }, 404);
    }

    const site = await getSiteById(db, siteId);
    if (!site) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    const { results: rows } = await db
      .prepare(
        `SELECT l.code, l.url, l.created_at, COUNT(e.id) as clicks
         FROM links l
         LEFT JOIN events e ON json_extract(e.props, '$.link_code') = l.code
         WHERE l.site_id = ?
         GROUP BY l.code, l.url, l.created_at
         ORDER BY l.created_at DESC`,
      )
      .bind(siteId)
      .all<{ code: string; url: string; created_at: string; clicks: number }>();

    return c.json(
      rows.map((r) => ({
        code: r.code,
        url: r.url,
        created_at: r.created_at,
        clicks: Number(r.clicks),
      })),
    );
  } catch (error) {
    console.error("Links list error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

/**
 * Redirect handler — mount this at GET /l/:code in index.ts
 */
export async function handleLinkRedirect(
  c: Context<{ Bindings: Bindings }>,
): Promise<Response> {
  const db = c.env.DB;
  const code = c.req.param("code");
  const demoSiteId = c.env.DEMO_SITE_ID;

  if (!demoSiteId || !code) {
    return new Response("Not found", { status: 404 });
  }

  const link = await db
    .prepare("SELECT site_id, url FROM links WHERE code = ? AND site_id = ?")
    .bind(code, demoSiteId)
    .first<{ site_id: string; url: string }>();

  if (!link) {
    return new Response("Not found", { status: 404 });
  }

  // Record click as a custom event
  try {
    await db
      .prepare(
        `INSERT INTO events (site_id, type, name, url, props, ts)
         VALUES (?, 'event', 'link_click', ?, ?, ?)`,
      )
      .bind(
        link.site_id,
        link.url,
        JSON.stringify({ link_code: code, link_url: link.url }),
        Date.now(),
      )
      .run();
  } catch {
    // Don't break the redirect on tracking failure
  }

  return Response.redirect(link.url, 302);
}

export default links;
