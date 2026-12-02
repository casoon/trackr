import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";
import { getPlatformProxy } from "wrangler";
import app from "../src/index";
import { hashPassword } from "../src/password";
import { TEST_PERSIST_DIR } from "./globalSetup";

export const DEMO_SITE_ID = "2addac0b-14f6-4118-8bf5-36389b2c0c6f";

let proxy: Awaited<
  ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>
> | null = null;

beforeAll(async () => {
  // Local bindings only: the D1 binding has no `remote` flag, and the state
  // directory is the one the migrations were applied to in globalSetup
  // (`--persist-to` writes to <dir>/v3, getPlatformProxy reads the path as given).
  proxy = await getPlatformProxy<{ DB: D1Database }>({
    persist: { path: join(TEST_PERSIST_DIR, "v3") },
  });
});

afterAll(async () => {
  await proxy?.dispose();
  proxy = null;
});

async function cleanDb() {
  const db = getTestDb();
  // Keep the demo site row from seeds/demo_site.sql, drop everything else
  await db.batch([
    db.prepare("DELETE FROM links"),
    db.prepare("DELETE FROM events"),
    db.prepare("DELETE FROM ecommerce_events"),
    db.prepare("DELETE FROM daily_ecommerce"),
    db.prepare("DELETE FROM campaign_costs"),
    db.prepare("DELETE FROM salts"),
    db.prepare("DELETE FROM site_domains"),
    db.prepare("DELETE FROM daily_stats"),
    db.prepare("DELETE FROM dashboard_daily"),
    db.prepare("DELETE FROM dashboard_days"),
    db.prepare("DELETE FROM daily_bots"),
    db.prepare("DELETE FROM business_archive"),
    db.prepare("DELETE FROM business_daily"),
    db.prepare("DELETE FROM funnel_daily"),
    db.prepare("DELETE FROM site_rules"),
    db.prepare("DELETE FROM site_gsc_config"),
    db.prepare("DELETE FROM gsc_site_daily"),
    db.prepare("DELETE FROM gsc_query_daily"),
    db.prepare("DELETE FROM gsc_page_daily"),
    db.prepare("DELETE FROM site_secrets"),
    db.prepare("DELETE FROM sessions"),
    db.prepare("DELETE FROM login_failures"),
    db.prepare("DELETE FROM user_sites"),
    db.prepare("DELETE FROM users"),
    db.prepare("DELETE FROM sites WHERE id != ?").bind(DEMO_SITE_ID),
  ]);
}

beforeEach(cleanDb);
afterEach(cleanDb);

export function getTestDb(): D1Database {
  if (!proxy) throw new Error("Local D1 not initialised");
  return proxy.env.DB;
}

export function demoEnv() {
  return { DB: getTestDb(), DEMO_SITE_ID };
}

type SiteRow = { id: string; name: string; domain: string; created_at: string };

export async function createDemoSite(): Promise<SiteRow> {
  const site = await getTestDb()
    .prepare("SELECT * FROM sites WHERE id = ?")
    .bind(DEMO_SITE_ID)
    .first<SiteRow>();
  if (!site)
    throw new Error("Demo site missing: seeds/demo_site.sql not applied");
  return site;
}

export async function createOtherSite(
  domain = "other.example.com",
): Promise<SiteRow> {
  const site = await getTestDb()
    .prepare(
      "INSERT INTO sites (id, name, domain) VALUES (?, 'Other', ?) RETURNING *",
    )
    .bind(crypto.randomUUID(), domain)
    .first<SiteRow>();
  if (!site) throw new Error("Insert failed");
  return site;
}

// ─── Accounts ───

export const ORIGIN = "http://localhost";
export const PASSWORD = "correct horse battery staple";

export async function createUser(
  email: string,
  role: "admin" | "viewer",
  siteIds: string[] = [],
) {
  const id = crypto.randomUUID();
  const db = getTestDb();
  await db
    .prepare(
      "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(
      id,
      email,
      await hashPassword(PASSWORD),
      role,
      new Date().toISOString(),
    )
    .run();
  for (const siteId of siteIds) {
    await db
      .prepare("INSERT INTO user_sites (user_id, site_id) VALUES (?, ?)")
      .bind(id, siteId)
      .run();
  }
  return id;
}

export function login(email: string, password = PASSWORD, origin = ORIGIN) {
  return app.fetch(
    new Request(`${ORIGIN}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ email, password }),
    }),
    demoEnv(),
  );
}

/** Signs in and returns the cookie header for further requests. */
export async function session(email: string): Promise<string> {
  const res = await login(email);
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie") ?? "";
  return cookie.split(";")[0];
}

export function get(path: string, cookie?: string) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      headers: cookie ? { Cookie: cookie } : {},
    }),
    demoEnv(),
  );
}
