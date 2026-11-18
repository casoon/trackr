import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
  createSessionToken,
  hashToken,
  SESSION_COOKIE,
  SESSION_DAYS,
  sameOrigin,
} from "../auth";
import type { AppEnv } from "../db";
import { verifyPassword } from "../password";

// Checked when the email is unknown, so both cases take the same time.
const UNKNOWN_USER_HASH =
  "pbkdf2-sha256$100000$Dr1/zVgj4rMvFk8b5r1MoQ==$6oLy8eLW+VYPGeDbc0oCplR0t2bFuD65y9AR90s2Oeo=";

const auth = new Hono<AppEnv>();

auth.use("/login", sameOrigin);
auth.use("/logout", sameOrigin);

/** POST /auth/login { email, password } — sets the session cookie. */
auth.post("/login", async (c) => {
  const body = await c.req.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!email || !password) {
    return c.json({ error: "Email and password required" }, 400);
  }

  const user = await c.var.store.getUserByEmail(email);
  const valid = await verifyPassword(
    password,
    user?.password_hash ?? UNKNOWN_USER_HASH,
  );
  if (!user || !valid) {
    return c.json({ error: "Invalid email or password" }, 401);
  }

  const token = createSessionToken();
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  await c.var.store.createSession({
    id_hash: await hashToken(token),
    user_id: user.id,
    expires_at: Date.now() + maxAge * 1000,
  });
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge,
  });
  return c.json({ email: user.email, role: user.role });
});

/** POST /auth/logout — ends the session. */
auth.post("/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.var.store.deleteSession(await hashToken(token));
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
