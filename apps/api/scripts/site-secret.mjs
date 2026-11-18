// Creates a forwarding secret for a site: prints the secret (give it to the forwarding
// server, e.g. as a Worker secret) and the SQL that stores only its hash.
//   pnpm site-secret <siteId>
import { createSecret, hashSecret } from "@casoon/trackr/server";

const siteId = process.argv[2];
if (!siteId || !/^[\w-]+$/.test(siteId)) {
  console.error("usage: pnpm site-secret <siteId>");
  process.exit(1);
}

const secret = createSecret();
const hash = await hashSecret(secret);
const now = new Date().toISOString();

console.log(
  `Secret (shown once, store it with the forwarding server):\n\n  ${secret}\n`,
);
console.log(
  "SQL for the portal database (D1: wrangler d1 execute DB --remote --command …):\n",
);
console.log(
  `  INSERT INTO site_secrets (site_id, secret_hash, created_at) VALUES ('${siteId}', '${hash}', '${now}');\n`,
);
