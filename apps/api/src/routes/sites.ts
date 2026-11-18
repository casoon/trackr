import { Hono } from "hono";
import type { AppEnv } from "../db";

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

export default sites;
