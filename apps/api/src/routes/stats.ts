import { Hono } from "hono";
import { type Bindings, getSiteById } from "../db";
import { isDemoSite } from "../demo";
import { getStats } from "../stats";

const stats = new Hono<{ Bindings: Bindings }>();

// Stats endpoint with full aggregation
stats.get("/:siteId", async (c) => {
  try {
    const db = c.env.DB;
    const siteId = c.req.param("siteId");
    if (!isDemoSite(c.env, siteId)) {
      return c.json({ error: "Not found" }, 404);
    }
    const from = Number.parseInt(c.req.query("from") || "0", 10);
    const to = Number.parseInt(c.req.query("to") || String(Date.now()), 10);

    const site = await getSiteById(db, siteId);

    if (!site) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    const statsData = await getStats(db, siteId, from, to);

    return c.json(statsData, {
      headers: {
        "Cache-Control": "public, max-age=60",
      },
    });
  } catch (error) {
    console.error("Stats error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default stats;
