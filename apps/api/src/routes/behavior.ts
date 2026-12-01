import { rawDataStart } from "@casoon/trackr-store";
import { Hono } from "hono";
import { mayRead } from "../auth";
import type { AppEnv } from "../db";
import { compareBehavior, comparisonRange } from "./comparison";

const behavior = new Hono<AppEnv>();

// Behavior analytics endpoint
behavior.get("/:siteId", async (c) => {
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
    const current = await store.behavior(siteId, range);
    let response: typeof current & { comparison?: object } = current;
    if (previousRange) {
      const cutoff = rawDataStart(Date.now(), site.retention_days);
      if (range.from < cutoff || previousRange.from < cutoff) {
        response = {
          ...current,
          comparison: { ...previousRange, available: false },
        };
      } else {
        const previous = await store.behavior(siteId, previousRange);
        response = {
          ...compareBehavior(current, previous),
          comparison: { ...previousRange, ...previous, available: true },
        };
      }
    }

    return c.json(response, {
      headers: {
        "Cache-Control": "private, max-age=60",
      },
    });
  } catch (error) {
    console.error("Behavior error:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default behavior;
