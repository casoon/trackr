import { Hono } from "hono";
import { mayRead } from "../auth";
import { dashboardCapabilities, reportRange } from "../dashboard-data";
import type { AppEnv } from "../db";
import { canReadSearchConsole } from "./dashboard";

const sites = new Hono<AppEnv>();

/**
 * GET /sites — the sites the request may read: every site for an admin, the assigned
 * ones for a viewer, and the public demo site (if configured) for everyone.
 */
sites.get("/", async (c) => {
  const store = c.var.store;
  const user = c.var.user;
  const demo = c.env.DEMO_SITE_ID;

  const list =
    user?.role === "admin"
      ? await store.listSites()
      : await store.listSites([
          ...(user?.site_ids ?? []),
          ...(demo && !user?.site_ids.includes(demo) ? [demo] : []),
        ]);
  return c.json(
    list.map((site) => ({ ...site, demo: site.id === demo })),
    { headers: { "Cache-Control": "private, no-store" } },
  );
});

sites.get("/:siteId/capabilities", async (c) => {
  const siteId = c.req.param("siteId");
  if (!mayRead(c, siteId)) return c.json({ error: "Not found" }, 404);
  const site = await c.var.store.getSite(siteId);
  if (!site) return c.json({ error: "Not found" }, 404);
  const now = Date.now();
  const range = reportRange(c.req.query(), "overview", now);
  if (!range) return c.json({ error: "Invalid date range" }, 400);
  return c.json(
    await dashboardCapabilities(
      c.var.store,
      site,
      range,
      canReadSearchConsole(c, siteId),
      now,
    ),
    { headers: { "Cache-Control": "private, max-age=60", Vary: "Cookie" } },
  );
});

export default sites;
