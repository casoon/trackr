import { getClientIp } from "@casoon/trackr/server";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import { hashToken, SESSION_COOKIE, sameOrigin, startSession } from "../auth";
import type { AppEnv } from "../db";
import { verifyPassword } from "../password";

// Checked when the email is unknown, so both cases take the same time.
const UNKNOWN_USER_HASH =
  "pbkdf2-sha256$100000$Dr1/zVgj4rMvFk8b5r1MoQ==$6oLy8eLW+VYPGeDbc0oCplR0t2bFuD65y9AR90s2Oeo=";

/** Login throttle: failed sign-ins within the window, per email and per IP. */
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_EMAIL = 5;
const MAX_FAILURES_PER_IP = 20;

const auth = new Hono<AppEnv>();

auth.use("/login", sameOrigin);
auth.use("/logout", sameOrigin);
auth.use("/logout-all", sameOrigin);

/**
 * Throttle keys of a sign-in: the hashed email, and the IP hashed with the day's
 * secret salt (the IP itself is never stored).
 */
async function throttleKeys(
  c: Context<AppEnv>,
  email: string,
): Promise<{ email: string; ip: string | null }> {
  const ip = getClientIp(c.req.raw);
  const day = new Date().toISOString().slice(0, 10);
  return {
    email: `email:${await hashToken(email.trim().toLowerCase())}`,
    ip: ip
      ? `ip:${await hashToken(`${await c.var.store.salt("login", day)}${ip}`)}`
      : null,
  };
}

/** POST /auth/login { email, password } — sets the session cookie. */
auth.post("/login", async (c) => {
  const body = await c.req.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email || !password) {
    return c.json({ error: "Email and password required" }, 400);
  }

  const store = c.var.store;
  const keys = await throttleKeys(c, email);
  const throttled = keys.ip ? [keys.email, keys.ip] : [keys.email];
  const [byEmail, byIp = 0] = await store.countLoginFailures(
    throttled,
    Date.now() - FAILURE_WINDOW_MS,
  );
  if (byEmail >= MAX_FAILURES_PER_EMAIL || byIp >= MAX_FAILURES_PER_IP) {
    c.header("Retry-After", String(FAILURE_WINDOW_MS / 1000));
    return c.json(
      { error: "Too many failed sign-ins, try again in 15 minutes" },
      429,
    );
  }

  const user = await store.getUserByEmail(email);
  const valid = await verifyPassword(
    password,
    user?.password_hash ?? UNKNOWN_USER_HASH,
  );
  if (!user || !valid) {
    await store.recordLoginFailure(throttled);
    return c.json({ error: "Invalid email or password" }, 401);
  }

  await store.clearLoginFailures(keys.email);
  await startSession(c, user.id);
  return c.json({ email: user.email, role: user.role });
});

/** POST /auth/logout — ends the session. */
auth.post("/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.var.store.deleteSession(await hashToken(token));
  c.set("user", null);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.body(null, 204);
});

/** POST /auth/logout-all — ends every session of the signed-in account. */
auth.post("/logout-all", async (c) => {
  const user = c.var.user;
  if (!user) return c.json({ error: "Not signed in" }, 401);
  await c.var.store.deleteUserSessions(user.id);
  c.set("user", null);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.body(null, 204);
});

/** GET /auth/me — the signed-in account, or 401. */
auth.get("/me", (c) => {
  const user = c.var.user;
  if (!user) return c.json({ error: "Not signed in" }, 401);
  return c.json({ email: user.email, role: user.role });
});

export default auth;
