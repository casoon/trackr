// The portal as a Node server (Docker image): the static pages from the Astro build,
// the API under /api, short links under /l, and the nightly maintenance. Postgres only.
//
//   DATABASE_URL  postgres://… (required)
//   PUBLIC_URL    https://trackr.example.com — the address users open; set it behind a
//                 TLS-terminating proxy so cookies are Secure and the origin check matches
//   PORT          default 3000
//   DEMO_SITE_ID  a site anyone may read without signing in (optional)
//   TRACKR_GPC    count (default), drop or off: visitors with Global Privacy Control
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type ChartRenderer, createRenderer } from "@casoon/chartlet/wasm";
import { migratePostgres } from "@casoon/trackr-store/migrate";
import { postgresStore } from "@casoon/trackr-store/postgres";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Bindings, bindingsFromEnv, runMaintenance } from "@trackr/api";
import { Hono } from "hono";
import { portalFetch } from "../portal";
import { MIGRATIONS_DIR, requireEnv } from "./env";

const databaseUrl = requireEnv("DATABASE_URL");
const publicUrl = process.env.PUBLIC_URL
  ? new URL(process.env.PUBLIC_URL)
  : null;
const port = Number(process.env.PORT ?? 3000);

const applied = await migratePostgres(databaseUrl, MIGRATIONS_DIR);
if (applied.length)
  console.log(`trackr: migrations applied: ${applied.join(", ")}`);

const store = postgresStore(databaseUrl, { max: 10 });
let chartlet: ChartRenderer | undefined;
const env: Bindings = {
  STORE: store,
  ...bindingsFromEnv(process.env),
  CHART_RENDERER: (spec, options) => {
    chartlet ??= createRenderer(
      new WebAssembly.Module(
        new Uint8Array(
          readFileSync(new URL("./chartlet.wasm", import.meta.url)),
        ),
      ),
    );
    return chartlet.renderChart(spec, options).content;
  },
};

// The Astro build, copied next to this file by `pnpm build:node`.
// Pages revalidate on every visit; the hashed files under /_astro/ never change.
const assets = new Hono().use(
  "*",
  async (c, next) => {
    await next();
    c.header(
      "Cache-Control",
      c.req.path.startsWith("/_astro/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    );
  },
  serveStatic({
    root: fileURLToPath(new URL("./public/", import.meta.url)),
    rewriteRequestPath: (path) =>
      path.endsWith("/") || /\.[a-z0-9]+$/i.test(path) ? path : `${path}/`,
  }),
);

const server = serve({ port, fetch: handle }, () =>
  console.log(`trackr: listening on port ${port}`),
);

function handle(request: Request): Response | Promise<Response> {
  if (publicUrl) {
    const { pathname, search } = new URL(request.url);
    request = new Request(new URL(pathname + search, publicUrl), request);
  }
  return portalFetch(request, env, undefined, (req) => assets.fetch(req));
}

/** Daily totals and retention, every night at 02:15 UTC like the Cloudflare cron. */
function scheduleMaintenance(): void {
  const next = new Date();
  next.setUTCHours(2, 15, 0, 0);
  if (next.getTime() <= Date.now()) next.setUTCDate(next.getUTCDate() + 1);
  setTimeout(async () => {
    try {
      await runMaintenance(env, Date.now());
    } catch (error) {
      console.error("trackr maintain failed:", error);
    }
    scheduleMaintenance();
  }, next.getTime() - Date.now()).unref();
}
scheduleMaintenance();

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close();
    store.close().finally(() => process.exit(0));
  });
}
