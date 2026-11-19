import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "./db";
import { isDemoSite } from "./demo";

/** Login cookie: a random token; the database keeps only its SHA-256. */
export const SESSION_COOKIE = "trackr_session";
export const SESSION_DAYS = 30;

export function createSessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;

/** Starts a session for the account and sets its cookie. */
export async function startSession(
  c: Context<AppEnv>,
  userId: string,
): Promise<void> {
  const token = createSessionToken();
  await c.var.store.createSession({
    id_hash: await hashToken(token),
    user_id: userId,
    expires_at: Date.now() + SESSION_MS,
  });
  setSessionCookie(c, token);
}

function setSessionCookie(c: Context<AppEnv>, token: string): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_MS / 1000,
  });
}

/**
 * Sets `c.var.user` from the login cookie, or `null` without a valid session. A session
 * in use is renewed once less than half of its time is left, so it ends only after
 * SESSION_DAYS without a visit.
 */
export const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  const idHash = token && (await hashToken(token));
  const found = idHash ? await c.var.store.getSessionUser(idHash) : null;
  if (!found || !token || !idHash) {
    c.set("user", null);
    return next();
  }
  const { expires_at, ...user } = found;
  c.set("user", user);
  await next();
  const now = Date.now();
  // Not after a logout, which deleted the session and the cookie
  if (expires_at - now < SESSION_MS / 2 && c.var.user) {
    await c.var.store.renewSession(idHash, now + SESSION_MS);
    setSessionCookie(c, token);
  }
};

/**
 * Login and logout change state with a cookie, so they only answer requests from the
 * portal's own pages: the browser's `Origin` must be the request's origin.
 */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.header("Origin") !== new URL(c.req.url).origin) {
    return c.json({ error: "Forbidden" }, 403);
  }
  await next();
};

/** Whether the request may read a site: the public demo site, or one of the user's. */
export function mayRead(c: Context<AppEnv>, siteId: string): boolean {
  if (isDemoSite(c.env, siteId)) return true;
  const user = c.var.user;
  if (!user) return false;
  return user.role === "admin" || user.site_ids.includes(siteId);
}
