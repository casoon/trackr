// @ts-check

import cloudflare from "@astrojs/cloudflare";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

// https://astro.build/config
export default defineConfig({
  // "ignore": the worker entry (src/worker.ts) serves /api/* and /l/* without a slash.
  trailingSlash: "ignore",
  output: "server",
  // Former site-management URLs: the dashboard only shows the demo site now.
  redirects: {
    "/sites": "/",
    "/dashboard/[siteId]": "/",
  },
  site: "http://localhost:4321",
  // The dashboard uses neither sessions nor images: no KV namespace, no Images binding.
  session: false,
  adapter: cloudflare({ imageService: "passthrough" }),
  vite: {
    plugins: [tailwindcss()],
  },
});
