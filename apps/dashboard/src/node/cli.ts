// Setup commands of the Node server (Docker image: `trackr <command>`), on DATABASE_URL:
//   trackr migrate          applies the Postgres migrations (the server also does at start)
//   trackr admin <email>    creates an admin, or gives an existing account a new password
//                           and the admin role; prints the password once
import { migratePostgres } from "@casoon/trackr-store/migrate";
import { postgresStore } from "@casoon/trackr-store/postgres";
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
} else {
  console.error("usage: trackr migrate | trackr admin <email>");
  process.exit(1);
}
