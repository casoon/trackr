import { describe, expect, it } from "vitest";
import app from "../src/index";
import {
  createDemoSite,
  createOtherSite,
  createUser,
  DEMO_SITE_ID,
  demoEnv,
  get,
  getTestDb,
  login,
  ORIGIN,
  PASSWORD,
  session,
} from "./setup";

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

  it("blocks an email after five failed sign-ins, even with the right password", async () => {
    await createUser("admin@example.com", "admin");
    for (let i = 0; i < 5; i++) {
      expect((await login("admin@example.com", "wrong")).status).toBe(401);
    }
    const blocked = await login("admin@example.com");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("900");

    // Only hashes are stored, never the email
    const { results } = await getTestDb()
      .prepare("SELECT key FROM login_failures")
      .all<{ key: string }>();
    expect(results.length).toBeGreaterThan(0);
    for (const { key } of results) expect(key).toMatch(/^email:[0-9a-f]{64}$/);
  });

  it("blocks an IP after twenty failed sign-ins across emails", async () => {
    await createUser("admin@example.com", "admin");
    const from = (email: string, password = "wrong") =>
      app.fetch(
        new Request(`${ORIGIN}/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            "CF-Connecting-IP": "203.0.113.7",
          },
          body: JSON.stringify({ email, password }),
        }),
        demoEnv(),
      );
    for (let i = 0; i < 20; i++) {
      expect((await from(`user${i}@example.com`)).status).toBe(401);
    }
    expect((await from("admin@example.com", PASSWORD)).status).toBe(429);
    // Another IP still signs in
    expect((await login("admin@example.com")).status).toBe(200);

    const { results } = await getTestDb()
      .prepare("SELECT DISTINCT key FROM login_failures WHERE key LIKE 'ip:%'")
      .all<{ key: string }>();
    expect(results).toHaveLength(1);
    expect(results[0].key).toMatch(/^ip:[0-9a-f]{64}$/);
    expect(results[0].key).not.toContain("203.0.113.7");
  });

  it("forgets failed sign-ins of an email after a successful one", async () => {
    await createUser("admin@example.com", "admin");
    for (let i = 0; i < 4; i++) await login("admin@example.com", "wrong");
    expect((await login("admin@example.com")).status).toBe(200);
    for (let i = 0; i < 4; i++) await login("admin@example.com", "wrong");
    expect((await login("admin@example.com")).status).toBe(200);
  });

  it("renews a session that is past half its time", async () => {
    await createUser("admin@example.com", "admin");
    const cookie = await session("admin@example.com");
    const db = getTestDb();

    // Fresh session: no new cookie
    expect(
      (await get("/auth/me", cookie)).headers.get("set-cookie"),
    ).toBeNull();

    const soon = Date.now() + 24 * 60 * 60 * 1000;
    await db.prepare("UPDATE sessions SET expires_at = ?").bind(soon).run();
    const res = await get("/auth/me", cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain(cookie);
    const row = await db
      .prepare("SELECT expires_at FROM sessions")
      .first<{ expires_at: number }>();
    expect(row?.expires_at).toBeGreaterThan(soon + 28 * 24 * 60 * 60 * 1000);
  });

  it("ends every session of the account on logout-all", async () => {
    await createUser("admin@example.com", "admin");
    const first = await session("admin@example.com");
    const second = await session("admin@example.com");
    const res = await app.fetch(
      new Request(`${ORIGIN}/auth/logout-all`, {
        method: "POST",
        headers: { Cookie: first, Origin: ORIGIN },
      }),
      demoEnv(),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await get("/auth/me", first)).status).toBe(401);
    expect((await get("/auth/me", second)).status).toBe(401);
  });
});
