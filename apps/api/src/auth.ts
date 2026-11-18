import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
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

/** Sets `c.var.user` from the login cookie, or `null` without a valid session. */
export const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  c.set(
    "user",
    token ? await c.var.store.getSessionUser(await hashToken(token)) : null,
  );
  await next();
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
