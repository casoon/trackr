// Creates a portal account or resets its password: prints a new password (shown once)
// and the SQL that stores only its hash. An existing email keeps its role and sites.
//   pnpm user <email> [admin|viewer]
import { createPassword, hashPassword } from "../src/password.ts";

const [email, role = "admin"] = process.argv.slice(2);
if (!email?.includes("@") || !["admin", "viewer"].includes(role)) {
  console.error("usage: pnpm user <email> [admin|viewer]");
  process.exit(1);
}

const normalized = email.trim().toLowerCase().replaceAll("'", "''");
const password = createPassword();
const hash = await hashPassword(password);
const now = new Date().toISOString();

console.log(`Password for ${email} (shown once):\n\n  ${password}\n`);
console.log(
  "SQL for the portal database (D1: wrangler d1 execute DB --remote --command …):\n",
);
console.log(
  `  INSERT INTO users (id, email, password_hash, role, created_at) VALUES ('${crypto.randomUUID()}', '${normalized}', '${hash}', '${role}', '${now}') ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash;\n`,
);
if (role === "viewer") {
  console.log(
    "A viewer sees the sites assigned to it:\n\n  INSERT INTO user_sites (user_id, site_id) SELECT id, '<siteId>' FROM users WHERE email = '" +
      normalized +
      "';\n",
  );
}
