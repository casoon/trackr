import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

// Tests run against a throwaway local D1 (Miniflare, SQLite on disk under
// .wrangler/). The migrations are applied with --local, so no test can reach
// the remote database.
export const TEST_PERSIST_DIR = resolve(
  import.meta.dirname,
  "../.wrangler/test-state",
);

function wrangler(args: string[]) {
  execFileSync(
    resolve(import.meta.dirname, "../node_modules/.bin/wrangler"),
    [...args, "--local", "--persist-to", TEST_PERSIST_DIR],
    {
      cwd: resolve(import.meta.dirname, ".."),
      stdio: "pipe",
      env: { ...process.env, CI: "1" },
    },
  );
}

export function setup() {
  rmSync(TEST_PERSIST_DIR, { recursive: true, force: true });
  wrangler(["d1", "migrations", "apply", "DB"]);
  wrangler(["d1", "execute", "DB", "--file", "seeds/demo_site.sql"]);
}

export function teardown() {
  rmSync(TEST_PERSIST_DIR, { recursive: true, force: true });
}
