// @ts-check
import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import cloudflare from "@astrojs/cloudflare";

// https://astro.build/config
export default defineConfig({
  trailingSlash: 'always',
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
