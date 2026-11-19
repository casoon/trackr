import { defineConfig } from "tsup";

// The Node server and its CLI as one self-contained folder (dist-node/): bundled with
// every dependency; `pnpm build:node` copies the pages and the Postgres migrations next
// to them.
export default defineConfig({
  entry: { server: "src/node/server.ts", cli: "src/node/cli.ts" },
  outDir: "dist-node",
  format: "esm",
  platform: "node",
  target: "node24",
  clean: true,
  noExternal: [/.*/],
  // pg loads its optional native binding only on request
  external: ["pg-native"],
  // pg is CommonJS and requires Node built-ins
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
