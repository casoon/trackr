// @ts-check

import cloudflare from "@astrojs/cloudflare";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

// https://astro.build/config
export default defineConfig({
  trailingSlash: "always",
  output: "server",
  // Former site-management URLs: the dashboard only shows the demo site now.
  redirects: {
    "/sites": "/",
    "/dashboard/[siteId]": "/",
  },
  site: "http://localhost:4321",
  adapter: cloudflare({
    platformProxy: {
      enabled: true,
    },
  }),
  vite: {
    plugins: [tailwindcss()],
  },
});
