import { Hono } from "hono";
import { cors } from "hono/cors";
import { loadUser } from "./auth";
import { type AppEnv, openStore } from "./db";
import admin from "./routes/admin";
import auth from "./routes/auth";
import behavior from "./routes/behavior";
import { funnels, intent } from "./routes/business";
import collect from "./routes/collect";
import { charts, dashboard, insights } from "./routes/dashboard";
import ecommerce from "./routes/ecommerce";
import links, { handleLinkRedirect } from "./routes/links";
import pixel from "./routes/pixel";
import quality from "./routes/quality";
import { seo } from "./routes/search-console";
import sites from "./routes/sites";
import stats from "./routes/stats";
import { syncSearchConsole } from "./search-console";

const app = new Hono<AppEnv>();

// On Cloudflare one store per request; a Postgres connection opens on the first query
// and is released when the response is ready (Hyperdrive keeps the pool, not the
// Worker). The Node server passes one long-lived store with its own pool instead.
app.use("*", async (c, next) => {
  const shared = c.env.STORE;
  const store = shared ?? openStore(c.env);
  c.set("store", store);
  try {
    await next();
  } finally {
    if (!shared) await store.close();
  }
});

// Public ingest endpoints: open CORS (the handlers check the site's domains or secret).
// `sendBeacon` always sends in credentials mode, for which browsers refuse `*`; the
// ingest routes answer with the page's origin instead. They never read the login cookie.
const ingestCors = cors({
  origin: (origin) => origin,
  credentials: true,
  allowMethods: ["POST", "OPTIONS"],
  allowHeaders: ["Content-Type"],
});
app.use("/collect/*", ingestCors);
app.use(
  "/pixel.gif/*",
  cors({ origin: "*", allowMethods: ["GET", "OPTIONS"] }),
);
app.use("/l/*", cors({ origin: "*", allowMethods: ["GET", "OPTIONS"] }));
app.use("/ecommerce/track", ingestCors);

// The signed-in user (login cookie) for the account and read routes; the dashboard
// calls them from its own origin, so they have no CORS.
for (const path of [
  "/admin/*",
  "/auth/*",
  "/sites",
  "/sites/*",
  "/dashboard/*",
  "/charts/*",
  "/insights/*",
  "/stats/*",
  "/behavior/*",
  "/intent/*",
  "/funnels/*",
  "/quality/*",
  "/seo/*",
  "/links/*",
]) {
  app.use(path, loadUser);
}
app.on("GET", "/ecommerce/:siteId", loadUser);

// Health check
app.get("/", (c) =>
  c.json({ status: "ok", service: "trackr-api", version: "1.0.0" }),
);

// Public ingest routes
app.route("/collect", collect);
app.route("/pixel.gif", pixel);
app.get("/l/:code", handleLinkRedirect);

// Accounts and the sites the request may read
app.route("/auth", auth);
app.route("/sites", sites);
app.route("/admin", admin);

// Analytics of the public demo site or of a site of the signed-in user
app.route("/ecommerce", ecommerce);
app.route("/stats", stats);
app.route("/dashboard", dashboard);
app.route("/charts", charts);
app.route("/insights", insights);
app.route("/behavior", behavior);
app.route("/intent", intent);
app.route("/funnels", funnels);
app.route("/quality", quality);
app.route("/seo", seo);
app.route("/links", links);

/**
 * Nightly cron (wrangler.toml `[triggers]`): daily totals for yesterday, then daily totals
 * and deletion of raw events older than each site's retention.
 */
export async function runMaintenance(
  env: AppEnv["Bindings"],
  now: number,
): Promise<void> {
  const store = env.STORE ?? openStore(env);
  try {
    try {
      const deleted = await store.maintain(now);
      console.log(`trackr maintain: ${deleted} raw events deleted`);
    } finally {
      await syncSearchConsole(store, env.GSC_ENCRYPTION_KEY, now);
    }
  } finally {
    if (!env.STORE) await store.close();
  }
}

async function scheduled(
  controller: ScheduledController,
  env: AppEnv["Bindings"],
): Promise<void> {
  await runMaintenance(env, controller.scheduledTime);
}

export default { fetch: app.fetch, scheduled };
export type AppType = typeof app;
export { type Bindings, bindingsFromEnv } from "./db";
