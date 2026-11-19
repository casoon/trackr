// Applies the Postgres migrations to the database in DATABASE_URL:
//   DATABASE_URL=postgres://… pnpm --filter @casoon/trackr-store migrate:postgres
// Cloudflare D1 uses `wrangler d1 migrations apply` instead (see apps/api).
import { migratePostgres } from "./migrate.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}

const applied = await migratePostgres(url);
console.log(
  applied.length ? `Applied: ${applied.join(", ")}` : "Already up to date.",
);
