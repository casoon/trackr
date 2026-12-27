import { defineConfig } from "tsup";

export default defineConfig([
  // ESM library build (Node.js / bundler usage)
  {
    entry: [
      "src/index.ts",
      "src/client/index.ts",
      "src/client/interactions.ts",
      "src/server/index.ts",
      "src/storage/postgres.ts",
      "src/storage/api.ts",
      "src/storage/ga4.ts",
      "src/storage/multi.ts",
      "src/storage/webhook.ts",
      "src/storage/batch.ts",
      "src/server/pixel.ts",
      "src/astro/index.ts",
      "src/astro/endpoint.ts",
      "src/zaraz/index.ts",
    ],
    // The first two are resolved by Astro and the integration's Vite plugin in the
    // site's build. tsup would bundle pg, as it is an optional dependency, and the
    // bundled CommonJS code cannot load Node's built-in modules.
    external: ["astro:env/server", "virtual:trackr/config", "pg"],
    format: ["esm"],
    dts: true,
    clean: true,
    sourcemap: true,
    minify: false,
    target: "es2022",
  },
  // Zaraz Managed Component as one self-contained file, for
  // `npx managed-component-to-cloudflare-worker zaraz.js trackr` (listed in "files")
  {
    entry: { zaraz: "src/zaraz/index.ts" },
    format: ["esm"],
    outDir: ".",
    splitting: false,
    sourcemap: false,
    dts: false,
    target: "es2022",
  },
  // IIFE browser script — window.trackr.init() / window.trackr.track()
  // Output: script.js (listed in package.json "files")
  {
    entry: { script: "src/client/index.ts" },
    format: ["iife"],
    globalName: "trackr",
    outDir: ".",
    minify: true,
    sourcemap: false,
    target: "es2019",
    dts: false,
    outExtension: () => ({ js: ".js" }),
  },
]);
