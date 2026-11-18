import { Hono } from "hono";
import { cors } from "hono/cors";
import { type AppEnv, openStore } from "./db";
import behavior from "./routes/behavior";
import collect from "./routes/collect";
import ecommerce from "./routes/ecommerce";
import links, { handleLinkRedirect } from "./routes/links";
import pixel from "./routes/pixel";
import stats from "./routes/stats";

const app = new Hono<AppEnv>();

// One store per request; a Postgres connection opens on the first query and is
// released when the response is ready (Hyperdrive keeps the pool, not the Worker).
app.use("*", async (c, next) => {
  const store = openStore(c.env);
  c.set("store", store);
  try {
    await next();
  } finally {
    await store.close();
  }
});

// Public ingest endpoints: open CORS (the handlers only accept the demo site id)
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
  "/ecommerce/*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type"],
  }),
);

// Public read endpoints for the demo dashboard (demo site only, no keys)
for (const path of ["/stats/*", "/behavior/*", "/links/*"]) {
  app.use(path, cors({ origin: "*", allowMethods: ["GET", "OPTIONS"] }));
}

// Health check
app.get("/", (c) =>
  c.json({ status: "ok", service: "trackr-api", version: "1.0.0" }),
);

// Public ingest routes (demo site only)
app.route("/collect", collect);
app.route("/pixel.gif", pixel);
app.get("/l/:code", handleLinkRedirect);

// Read-only analytics routes (demo site only). There are no admin routes:
// sites and links are managed with SQL migrations, not over the API.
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
