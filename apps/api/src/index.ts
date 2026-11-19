import { Hono } from "hono";
import { cors } from "hono/cors";
import { loadUser } from "./auth";
import { type AppEnv, openStore } from "./db";
import admin from "./routes/admin";
import auth from "./routes/auth";
import behavior from "./routes/behavior";
import collect from "./routes/collect";
import ecommerce from "./routes/ecommerce";
import links, { handleLinkRedirect } from "./routes/links";
import pixel from "./routes/pixel";
import sites from "./routes/sites";
import stats from "./routes/stats";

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

// Public ingest endpoints: open CORS (the handlers check the site's domains or secret)
app.use(
  "/collect/*",
  cors({
    origin: "*",
    allowMethods: ["POST", "OPTIONS"],
    allowHeaders: ["Content-Type"],
  }),
);
app.use(
  "/pixel.gif/*",
  cors({ origin: "*", allowMethods: ["GET", "OPTIONS"] }),
);
app.use("/l/*", cors({ origin: "*", allowMethods: ["GET", "OPTIONS"] }));
app.use(
  "/ecommerce/track",
  cors({
    origin: "*",
    allowMethods: ["POST", "OPTIONS"],
    allowHeaders: ["Content-Type"],
  }),
);

// The signed-in user (login cookie) for the account and read routes; the dashboard
// calls them from its own origin, so they have no CORS.
for (const path of [
  "/admin/*",
  "/auth/*",
  "/sites",
  "/stats/*",
  "/behavior/*",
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
app.route("/behavior", behavior);
app.route("/links", links);

/**
 * Nightly cron (wrangler.toml `[triggers]`): daily totals for yesterday, then daily totals
 * and deletion of raw events older than each site's retention.
 */
async function scheduled(
  controller: ScheduledController,
  env: AppEnv["Bindings"],
): Promise<void> {
  const store = openStore(env);
  try {
    const deleted = await store.maintain(controller.scheduledTime);
    console.log(`trackr maintain: ${deleted} raw events deleted`);
  } finally {
    await store.close();
  }
}

export default { fetch: app.fetch, scheduled };
export type AppType = typeof app;
export type { Bindings } from "./db";
