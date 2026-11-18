import { describe, expect, it } from "vitest";
import app from "../src/index";
import { hashPassword } from "../src/password";
import {
  createDemoSite,
  createOtherSite,
  DEMO_SITE_ID,
  demoEnv,
  getTestDb,
} from "./setup";

const ORIGIN = "http://localhost";
const PASSWORD = "correct horse battery staple";

async function createUser(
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
}

function login(email: string, password = PASSWORD, origin = ORIGIN) {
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
async function session(email: string): Promise<string> {
  const res = await login(email);
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie") ?? "";
  return cookie.split(";")[0];
}

function get(path: string, cookie?: string) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      headers: cookie ? { Cookie: cookie } : {},
    }),
    demoEnv(),
  );
}

describe("Accounts", () => {
  it("refuses a wrong password and an unknown email alike", async () => {
    await createUser("admin@example.com", "admin");
    const wrong = await login("admin@example.com", "wrong");
    const unknown = await login("nobody@example.com");
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.json()).toEqual(await unknown.json());
    expect(wrong.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a login from another origin", async () => {
    await createUser("admin@example.com", "admin");
    const res = await login("admin@example.com", PASSWORD, "https://evil.com");
    expect(res.status).toBe(403);
  });

  it("sets an HttpOnly session cookie and stores only its hash", async () => {
    await createUser("admin@example.com", "admin");
    const res = await login("Admin@Example.com");
    expect(await res.json()).toEqual({
      email: "admin@example.com",
      role: "admin",
    });
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^trackr_session=[\w-]{43};/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");

    const token = cookie.split(";")[0].split("=")[1];
    const { results } = await getTestDb()
      .prepare("SELECT id_hash FROM sessions")
      .all<{ id_hash: string }>();
    expect(results).toHaveLength(1);
    expect(results[0].id_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(results[0].id_hash).not.toBe(token);

    const me = await get("/auth/me", cookie.split(";")[0]);
    expect(await me.json()).toEqual({
      email: "admin@example.com",
      role: "admin",
    });
  });

  it("shows a viewer only the assigned sites and the demo site", async () => {
    await createDemoSite();
    const assigned = await createOtherSite();
    const foreign = await createOtherSite("foreign.example.com");
    await createUser("viewer@example.com", "viewer", [assigned.id]);
    const cookie = await session("viewer@example.com");

    expect((await get(`/stats/${assigned.id}`, cookie)).status).toBe(200);
    expect((await get(`/stats/${foreign.id}`, cookie)).status).toBe(404);
    expect((await get(`/stats/${DEMO_SITE_ID}`, cookie)).status).toBe(200);
    const sites = (await (await get("/sites", cookie)).json()) as {
      id: string;
      demo: boolean;
    }[];
    expect(sites.map((s) => s.id).sort()).toEqual(
      [assigned.id, DEMO_SITE_ID].sort(),
    );
    expect(sites.find((s) => s.id === DEMO_SITE_ID)?.demo).toBe(true);
  });

  it("shows an admin every site", async () => {
    await createDemoSite();
    const other = await createOtherSite();
    await createUser("admin@example.com", "admin");
    const cookie = await session("admin@example.com");

    expect((await get(`/behavior/${other.id}`, cookie)).status).toBe(200);
    const sites = (await (await get("/sites", cookie)).json()) as {
      id: string;
    }[];
    expect(sites).toHaveLength(2);
  });

  it("shows only the demo site without a session", async () => {
    await createDemoSite();
    await createOtherSite();
    const res = await get("/sites");
    expect(await res.json()).toEqual([
      expect.objectContaining({ id: DEMO_SITE_ID, demo: true }),
    ]);
    expect((await get("/auth/me")).status).toBe(401);
  });

  it("ends the session on logout", async () => {
    const other = await createOtherSite();
    await createUser("admin@example.com", "admin");
    const cookie = await session("admin@example.com");
    const res = await app.fetch(
      new Request(`${ORIGIN}/auth/logout`, {
        method: "POST",
        headers: { Cookie: cookie, Origin: ORIGIN },
      }),
      demoEnv(),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await get(`/stats/${other.id}`, cookie)).status).toBe(404);
  });
});
