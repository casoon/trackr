import type { TrackrStore } from "@casoon/trackr-store";
import { Hono } from "hono";
import { mayRead } from "../auth";
import type { AppEnv } from "../db";

function report(method: "business" | "funnels") {
  const routes = new Hono<AppEnv>();
  routes.get("/:siteId", async (c) => {
    const siteId = c.req.param("siteId");
    if (!mayRead(c, siteId)) return c.json({ error: "Not found" }, 404);
    const now = Date.now();
    const from = Number(c.req.query("from") ?? 0);
    const to = Number(c.req.query("to") ?? now);
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < 0 ||
      to < from ||
      to >= 8.64e15
    ) {
      return c.json({ error: "Invalid date range" }, 400);
    }
    const store: TrackrStore = c.var.store;
    if (!(await store.getSite(siteId)))
      return c.json({ error: "Not found" }, 404);
    return c.json(await store[method](siteId, { from, to }, now), {
      headers: { "Cache-Control": "private, max-age=60" },
    });
  });
  return routes;
}

export const intent = report("business");
export const funnels = report("funnels");
