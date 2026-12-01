import { Hono } from "hono";
import { mayRead } from "../auth";
import type { AppEnv } from "../db";

const quality = new Hono<AppEnv>();

quality.get("/:siteId", async (c) => {
  const siteId = c.req.param("siteId");
  if (!mayRead(c, siteId)) return c.json({ error: "Not found" }, 404);

  const now = Date.now();
  const from = Number.parseInt(c.req.query("from") ?? "0", 10);
  const to = Number.parseInt(c.req.query("to") ?? String(now), 10);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) {
    return c.json({ error: "Invalid date range" }, 400);
  }

  const store = c.var.store;
  if (!(await store.getSite(siteId))) {
    return c.json({ error: "Invalid siteId" }, 403);
  }

  return c.json(await store.quality(siteId, { from, to }, now), {
    headers: { "Cache-Control": "private, max-age=60" },
  });
});

export default quality;
