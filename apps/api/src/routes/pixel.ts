import { Hono } from "hono";
import { type Bindings, getSiteById } from "../db";
import { isDemoSite } from "../demo";

const pixel = new Hono<{ Bindings: Bindings }>();

// Minimal 1×1 transparent GIF (43 bytes)
const TRANSPARENT_GIF = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
  0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x21, 0xf9, 0x04, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02,
  0x44, 0x01, 0x00, 0x3b,
]);

function gifResponse() {
  return new Response(TRANSPARENT_GIF, {
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
    },
  });
}

/**
 * GET /pixel.gif?siteId=…&url=…&ref=…
 *
 * Returns a 1×1 transparent GIF and records a pageview.
 * Use in emails, RSS feeds, or any context without JavaScript.
 *
 * Embed: <img src="https://your-api.workers.dev/pixel.gif?siteId=xxx&url=https://yoursite.com/newsletter" width="1" height="1" />
 */
pixel.get("/", async (c) => {
  const siteId = c.req.query("siteId");
  const trackedUrl = c.req.query("url");

  if (!siteId || !trackedUrl || !isDemoSite(c.env, siteId)) {
    return gifResponse();
  }

  try {
    const db = c.env.DB;

    const site = await getSiteById(db, siteId);
    if (!site) return gifResponse();

    const referrer = c.req.query("ref") || null;

    await db
      .prepare(
        `INSERT INTO events (site_id, type, url, referrer, props, ts)
         VALUES (?, 'pageview', ?, ?, ?, ?)`,
      )
      .bind(
        siteId,
        trackedUrl,
        referrer,
        JSON.stringify({ pixel: true }),
        Date.now(),
      )
      .run();
  } catch {
    // Always return the GIF regardless of DB errors
  }

  return gifResponse();
});

export default pixel;
