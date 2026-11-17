import { Hono } from "hono";
import { getBehaviorStats } from "../behavior";
import { type Bindings, getSiteById } from "../db";
import { isDemoSite } from "../demo";

const behavior = new Hono<{ Bindings: Bindings }>();

// Behavior analytics endpoint
behavior.get("/:siteId", async (c) => {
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

    const behaviorData = await getBehaviorStats(db, siteId, from, to);

    return c.json(behaviorData, {
      headers: {
        "Cache-Control": "public, max-age=60",
      },
    });
  } catch (error) {
    console.error("Behavior error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default behavior;
