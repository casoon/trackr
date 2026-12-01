import { GSC_THRESHOLDS } from "@casoon/trackr-store";
import { Hono } from "hono";
import type { AppEnv } from "../db";
import {
  encryptGscCredential,
  gscKey,
  latestGscDay,
  parseGscCredential,
  parseGscProperty,
  shiftDay,
  syncGscSite,
  validDay,
} from "../search-console";
import { compareFields, compareRows, comparisonRange } from "./comparison";

export const gscAdmin = new Hono<AppEnv>();
export const seo = new Hono<AppEnv>();

gscAdmin.get("/", async (c) => {
  const siteId = c.req.param("id") ?? "";
  if (!(await c.var.store.getSite(siteId)))
    return c.json({ error: "Not found" }, 404);
  return c.json((await c.var.store.gscPublicConfig(siteId)) ?? null);
});

gscAdmin.patch("/", async (c) => {
  const siteId = c.req.param("id") ?? "";
  const store = c.var.store;
  if (!(await store.getSite(siteId)))
    return c.json({ error: "Not found" }, 404);
  const data = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return c.json({ error: "Invalid configuration" }, 400);
  }
  const previous = await store.gscConfig(siteId);
  const property =
    data.property_url === undefined
      ? previous?.property_url
      : parseGscProperty(data.property_url);
  if (!property)
    return c.json({ error: "Enter a Search Console property" }, 400);

  const now = Date.now();
  const through = latestGscDay(now);
  const sameProperty = property === previous?.property_url;
  const start =
    data.start_day ??
    (sameProperty ? previous.start_day : shiftDay(through, -2));
  const unchangedStart = sameProperty && start === previous.start_day;
  if (
    !validDay(start) ||
    start > through ||
    (!unchangedStart && start < shiftDay(through, -490))
  ) {
    return c.json(
      {
        error: "Start day must be within the finalized Search Console history",
      },
      400,
    );
  }
  if (data.enabled !== undefined && typeof data.enabled !== "boolean") {
    return c.json({ error: "Enabled must be a boolean" }, 400);
  }

  let credentials = sameProperty ? previous.credentials_enc : undefined;
  if (data.service_account !== undefined) {
    const key = await gscKey(c.env.GSC_ENCRYPTION_KEY);
    if (!key)
      return c.json(
        { error: "Search Console encryption key is unavailable" },
        503,
      );
    const account = await parseGscCredential(data.service_account);
    if (!account)
      return c.json({ error: "Invalid Google service-account key" }, 400);
    credentials = await encryptGscCredential(key, siteId, property, account);
  }
  if (!credentials)
    return c.json(
      { error: "A service-account key is required for this property" },
      400,
    );
  const saved = await store.saveGscConfig(
    {
      site_id: siteId,
      property_url: property,
      credentials_enc: credentials,
      start_day: start,
      enabled:
        data.enabled === undefined
          ? (previous?.enabled ?? 1)
          : Number(data.enabled),
    },
    previous?.version,
  );
  if (!saved)
    return c.json({ error: "Configuration changed during the request" }, 409);
  return c.json(await store.gscPublicConfig(siteId));
});

gscAdmin.post("/sync", async (c) => {
  const siteId = c.req.param("id") ?? "";
  const { store } = c.var;
  const config = await store.gscPublicConfig(siteId);
  if (!config?.enabled)
    return c.json({ error: "No enabled Search Console connection" }, 404);
  const key = await gscKey(c.env.GSC_ENCRYPTION_KEY);
  if (!key)
    return c.json(
      { error: "Search Console encryption key is unavailable" },
      503,
    );
  const result = await syncGscSite(store, siteId, key);
  if (result.status === "busy" || result.status === "changed")
    return c.json(
      {
        ...result,
        error: "Search Console configuration changed or a sync is running",
      },
      409,
    );
  if (result.status !== "ok") {
    return c.json(
      { ...result, error: `Search Console sync failed: ${result.status}` },
      502,
    );
  }
  return c.json(result);
});

function reportDay(input: string): string | null {
  if (validDay(input)) return input;
  if (!/^\d+$/.test(input)) return null;
  const date = new Date(Number(input));
  return Number.isFinite(date.getTime()) && date.getUTCFullYear() <= 9999
    ? date.toISOString().slice(0, 10)
    : null;
}

seo.get("/:siteId", async (c) => {
  const siteId = c.req.param("siteId");
  const { store, user } = c.var;
  // Search Console terms are restricted to explicit site access, even for the public demo.
  if (!user || (user.role !== "admin" && !user.site_ids.includes(siteId))) {
    return c.json({ error: "Not found" }, 404);
  }
  const config = await store.gscPublicConfig(siteId);
  if (!config)
    return c.json({ error: "Search Console is not configured" }, 404);
  const to = reportDay(c.req.query("to") ?? latestGscDay(Date.now()));
  const from = to && reportDay(c.req.query("from") ?? shiftDay(to, -29));
  const limit = Number(c.req.query("limit") ?? 20);
  const host = c.req.query("host")?.trim().toLowerCase();
  const country = c.req.query("country")?.trim().toLowerCase();
  const device = c.req.query("device")?.trim().toUpperCase();
  if (
    !from ||
    !to ||
    from > to ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    (host && !/^[a-z0-9.-]{1,253}$/.test(host)) ||
    (country && !/^[a-z]{3}$/.test(country)) ||
    (device && !["DESKTOP", "MOBILE", "TABLET"].includes(device))
  ) {
    return c.json({ error: "Invalid Search Console report parameters" }, 400);
  }
  const rules = await store.getSiteRules(siteId);
  const thresholds = rules.seo_thresholds ?? GSC_THRESHOLDS;
  const options = { from, to, limit, host, country, device, thresholds };
  const read = (start: string, end: string) =>
    store.seo(siteId, config.property_url, {
      ...options,
      from: start,
      to: end,
    });
  const headers = { "Cache-Control": "private, max-age=60" };
  const current = await read(from, to);
  const range = comparisonRange(
    { from: Date.parse(from), to: Date.parse(to) + 86_400_000 - 1 },
    c.req.query("compare"),
  );
  const report = {
    ...current,
    config,
    from,
    to,
    thresholds,
    time_zone: "America/Los_Angeles",
  };
  if (!range) return c.json(report, { headers });
  const previousFrom = new Date(range.from).toISOString().slice(0, 10);
  const previousTo = new Date(range.to).toISOString().slice(0, 10);
  if (!validDay(previousFrom) || !validDay(previousTo))
    return c.json(report, { headers });
  const previous = await read(previousFrom, previousTo);
  const shift = Math.round((Date.parse(from) - range.from) / 86_400_000);
  return c.json(
    {
      ...report,
      overview: compareFields(current.overview, previous.overview),
      timeseries: compareRows(
        current.timeseries,
        previous.timeseries,
        (row) => row.day,
        (row) => shiftDay(row.day, shift),
      ),
      top_queries: compareRows(
        current.top_queries,
        previous.top_queries,
        (row) => row.query,
      ),
      top_pages: compareRows(
        current.top_pages,
        previous.top_pages,
        (row) => row.page,
      ),
      query_types: compareRows(
        current.query_types,
        previous.query_types,
        (row) => row.query_type,
      ),
      seo_potential: compareRows(
        current.seo_potential,
        previous.seo_potential,
        (row) => row.query,
      ),
      quick_wins: compareRows(
        current.quick_wins,
        previous.quick_wins,
        (row) => row.query,
      ),
      comparison: { from: previousFrom, to: previousTo, ...previous },
    },
    { headers },
  );
});
