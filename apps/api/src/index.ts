import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Bindings } from "./db";
import behavior from "./routes/behavior";
import collect from "./routes/collect";
import ecommerce from "./routes/ecommerce";
import links, { handleLinkRedirect } from "./routes/links";
import pixel from "./routes/pixel";
import stats from "./routes/stats";

const app = new Hono<{ Bindings: Bindings }>();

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

export default app;
export type AppType = typeof app;
