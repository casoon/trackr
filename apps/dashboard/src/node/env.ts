import { fileURLToPath } from "node:url";

/** The Postgres migrations, copied next to the bundle by `pnpm build:node`. */
export const MIGRATIONS_DIR = fileURLToPath(
  new URL("./migrations/postgres/", import.meta.url),
);

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is not set.`);
    process.exit(1);
  }
  return value;
}
