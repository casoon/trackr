// Applies the Postgres migrations to the database in DATABASE_URL:
//   DATABASE_URL=postgres://… pnpm --filter @casoon/trackr-store migrate:postgres
// Cloudflare D1 uses `wrangler d1 migrations apply` instead (see apps/api).
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { migrate } from "./migrate.ts";
import type { Database } from "./schema.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}

const db = new Kysely<Database>({
  dialect: new PostgresDialect({
    pool: new pg.Pool({ connectionString: url }),
  }),
});
try {
  const applied = await migrate(db, "postgres");
  console.log(
    applied.length ? `Applied: ${applied.join(", ")}` : "Already up to date.",
  );
} finally {
  await db.destroy();
}
