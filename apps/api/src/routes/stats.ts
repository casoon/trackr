import { Hono } from "hono";
import { mayRead } from "../auth";
import type { AppEnv } from "../db";
import { compareStats, comparisonRange } from "./comparison";

const stats = new Hono<AppEnv>();

// Stats endpoint with full aggregation
stats.get("/:siteId", async (c) => {
  try {
    const store = c.var.store;
    const siteId = c.req.param("siteId");
    if (!mayRead(c, siteId)) {
      return c.json({ error: "Not found" }, 404);
    }
    const from = Number.parseInt(c.req.query("from") || "0", 10);
    const to = Number.parseInt(c.req.query("to") || String(Date.now()), 10);

    const site = await store.getSite(siteId);

    if (!site) {
      return c.json({ error: "Invalid siteId" }, 403);
    }

    const range = { from, to };
    const previousRange = comparisonRange(range, c.req.query("compare"));
    const now = Date.now();
    const current = await store.stats(siteId, range, now);
    let response: typeof current & { comparison?: object } = current;
    if (previousRange) {
      const previous = await store.stats(siteId, previousRange, now);
      const { live: _live, ...overview } = previous.overview;
      response = {
        ...compareStats(current, previous, from - previousRange.from),
        comparison: { ...previousRange, ...previous, overview },
      };
    }

    return c.json(response, {
      headers: {
        "Cache-Control": "private, max-age=60",
      },
    });
  } catch (error) {
    console.error("Stats error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default stats;
