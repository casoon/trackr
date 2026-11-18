import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { type Kysely, sql } from "kysely";
import type { Flavor } from "./dialect.js";
import type { Database } from "./schema.js";

/** Directory with the SQL migrations of one dialect. */
export function migrationsDir(flavor: Flavor): string {
  return fileURLToPath(new URL(`../migrations/${flavor}/`, import.meta.url));
}

/**
 * Applies the SQL files in `migrations/<flavor>/` that are not yet recorded in
 * `trackr_migrations`, in file-name order, each in its own transaction.
 * Cloudflare D1 uses `wrangler d1 migrations apply` on the sqlite directory instead.
 * Returns the names of the files it applied.
 */
export async function migrate(
  db: Kysely<Database>,
  flavor: Flavor,
): Promise<string[]> {
  await sql`CREATE TABLE IF NOT EXISTS trackr_migrations (name TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL)`.execute(
    db,
  );
  const done = new Set(
    (
      await sql<{ name: string }>`SELECT name FROM trackr_migrations`.execute(
        db,
      )
    ).rows.map((r) => r.name),
  );
  const dir = migrationsDir(flavor);
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const text = await readFile(dir + file, "utf8");
    await db.transaction().execute(async (trx) => {
      for (const statement of splitStatements(text)) {
        await sql.raw(statement).execute(trx);
      }
      await sql`INSERT INTO trackr_migrations (name, applied_at) VALUES (${file}, ${new Date().toISOString()})`.execute(
        trx,
      );
    });
    applied.push(file);
  }
  return applied;
}

/**
 * Splits a migration file on `;` at line ends, except inside `$$ … $$` function bodies
 * (Postgres). Comment lines are dropped.
 */
function splitStatements(text: string): string[] {
  const statements: string[] = [];
  let current: string[] = [];
  let inBody = false;
  for (const line of text.split("\n")) {
    if (!inBody && line.trimStart().startsWith("--")) continue;
    current.push(line);
    if ((line.match(/\$\$/g)?.length ?? 0) % 2 === 1) inBody = !inBody;
    if (!inBody && /;\s*$/.test(line)) {
      statements.push(current.join("\n").replace(/;\s*$/, "").trim());
      current = [];
    }
  }
  const rest = current.join("\n").trim();
  if (rest) statements.push(rest);
  return statements.filter(Boolean);
}
