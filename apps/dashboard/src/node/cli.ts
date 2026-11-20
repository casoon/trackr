// Setup commands of the Node server (Docker image: `trackr <command>`), on DATABASE_URL:
//   trackr migrate          applies the Postgres migrations (the server also does at start)
//   trackr admin <email>    creates an admin, or gives an existing account a new password
//                           and the admin role; prints the password once
//   trackr import ga4 --site <id> --property <id> --from <YYYY-MM-DD> [--to <YYYY-MM-DD>]
//                     --key <service-account.json | ->
//                           imports daily totals from GA4 (docs/guides/ga4-import.md)
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { migratePostgres } from "@casoon/trackr-store/migrate";
import { postgresStore } from "@casoon/trackr-store/postgres";
import { fetchGa4Daily } from "@trackr/api/ga4-import";
import { createPassword, hashPassword } from "@trackr/api/password";
import { MIGRATIONS_DIR, requireEnv } from "./env";

const [command, arg] = process.argv.slice(2);

if (command === "migrate") {
  const applied = await migratePostgres(
    requireEnv("DATABASE_URL"),
    MIGRATIONS_DIR,
  );
  console.log(
    applied.length ? `Applied: ${applied.join(", ")}` : "Already up to date.",
  );
} else if (command === "admin" && arg?.includes("@")) {
  const url = requireEnv("DATABASE_URL");
  await migratePostgres(url, MIGRATIONS_DIR);
  const store = postgresStore(url);
  try {
    const password = createPassword();
    const password_hash = await hashPassword(password);
    const user = await store.getUserByEmail(arg);
    if (user) {
      await store.updateUser(user.id, { role: "admin", password_hash });
    } else {
      await store.createUser({
        id: crypto.randomUUID(),
        email: arg,
        role: "admin",
        password_hash,
      });
    }
    console.log(
      `${user ? "New password" : "Admin account"} for ${arg} (shown once):\n\n  ${password}\n`,
    );
  } finally {
    await store.close();
  }
} else if (command === "import" && arg === "ga4") {
  await importGa4(process.argv.slice(4));
} else {
  console.error(
    "usage: trackr migrate | trackr admin <email> | trackr import ga4 --site … --property … --from … --key …",
  );
  process.exit(1);
}

async function importGa4(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      site: { type: "string" },
      property: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      key: { type: "string" },
    },
  });
  const day = /^\d{4}-\d{2}-\d{2}$/;
  // GA4's numbers of today are incomplete: the last day is yesterday at most
  const yesterday = new Date(Date.now() - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const from = values.from ?? "";
  const to = values.to && values.to < yesterday ? values.to : yesterday;
  if (
    !values.site ||
    !values.property ||
    !values.key ||
    !day.test(from) ||
    (values.to && !day.test(values.to)) ||
    from > to
  ) {
    console.error(
      "usage: trackr import ga4 --site <id> --property <id> --from <YYYY-MM-DD> [--to <YYYY-MM-DD>] --key <service-account.json | ->",
    );
    process.exit(1);
  }
  const key = JSON.parse(
    readFileSync(values.key === "-" ? 0 : values.key, "utf8"),
  );

  const url = requireEnv("DATABASE_URL");
  await migratePostgres(url, MIGRATIONS_DIR);
  const store = postgresStore(url);
  try {
    if (!(await store.getSite(values.site))) {
      console.error(`No site with id ${values.site}.`);
      process.exit(1);
    }
    const { rows, warnings } = await fetchGa4Daily({
      key,
      property: values.property,
      from,
      to,
    });
    const { imported, skipped } = await store.importDaily(
      values.site,
      "ga4",
      from,
      to,
      rows,
    );
    console.log(
      `Imported ${imported.length} days from GA4 (${from} to ${to}).`,
    );
    if (skipped.length) {
      console.log(
        `Skipped ${skipped.length} days with trackr data of their own: ${skipped[0]} to ${skipped.at(-1)}.`,
      );
    }
    for (const w of warnings) console.log(`Note: ${w}`);
  } finally {
    await store.close();
  }
}
