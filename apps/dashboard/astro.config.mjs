// @ts-check

import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

// The pages are static: they load their data from /api in the browser. The Cloudflare
// worker (src/worker.ts) and the Node server (src/node/server.ts) serve this build and
// the API under /api (src/portal.ts).
export default defineConfig({
  output: "static",
  site: "http://localhost:4321",
  vite: {
    plugins: [tailwindcss()],
    // `pnpm dev`: the API comes from the worker (`pnpm dev:worker`, port 8787).
    server: {
      proxy: {
        "/api": "http://localhost:8787",
        "/l/": "http://localhost:8787",
      },
    },
  },
});
