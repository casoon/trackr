import { createSecret, hashSecret } from "@casoon/trackr/server";
import {
  parseSiteRules,
  type Role,
  siteRulePreset,
} from "@casoon/trackr-store";
import { Hono } from "hono";
import { sameOrigin } from "../auth";
import type { AppEnv } from "../db";
import { createPassword, hashPassword } from "../password";
import { costsAdmin } from "./costs";
import { gscAdmin } from "./search-console";

/**
 * Admin area: sites with their domains, forwarding secrets and short links, and accounts. Admins
 * only; changes only from the portal's own pages. Secrets and new passwords are
 * answered once and stored as hashes.
 */
const admin = new Hono<AppEnv>();

admin.use("*", async (c, next) => {
  if (c.var.user?.role !== "admin") return c.json({ error: "Not found" }, 404);
  c.header("Cache-Control", "private, no-store");
  await next();
});
admin.on(["POST", "PATCH", "DELETE"], "*", sameOrigin);
admin.route("/sites/:id/gsc", gscAdmin);
admin.route("/sites/:id/costs", costsAdmin);

/** A bare host name: lower case, without scheme, port or path. */
function hostName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[:/].*$/, "");
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(
    host,
  )
    ? host
    : null;
}

function text(value: unknown, max = 200): string | null {
  return typeof value === "string" && value.trim() && value.length <= max
    ? value.trim()
    : null;
}

function retention(value: unknown): number | null {
  return Number.isInteger(value) &&
    (value as number) >= 1 &&
    (value as number) <= 3650
    ? (value as number)
    : null;
}

function role(value: unknown): Role | null {
  return value === "admin" || value === "viewer" ? value : null;
}

async function body(c: { req: { json(): Promise<unknown> } }) {
  return ((await c.req.json().catch(() => null)) ?? {}) as Record<
    string,
    unknown
  >;
}

// ─── Sites ──────────────────────────────────────────────────────────────────

admin.get("/sites", async (c) => {
  const store = c.var.store;
  const sites = await store.listSites();
  const details = await Promise.all(
    sites.map(async ({ id }) => {
      const [site, secrets, links, gsc] = await Promise.all([
        store.getSite(id),
        store.listSecrets(id),
        store.listLinks(id),
        store.gscPublicConfig(id),
      ]);
      return (
        site && {
          id: site.id,
          name: site.name,
          domain: site.domain,
          domains: site.domains.slice(1),
          retention_days: site.retention_days,
          secrets,
          links,
          gsc,
          demo: site.id === c.env.DEMO_SITE_ID,
        }
      );
    }),
  );
  return c.json(details.filter(Boolean));
});

admin.post("/sites", async (c) => {
  const input = await body(c);
  const name = text(input.name);
  const domain = hostName(input.domain);
  const days =
    input.retention_days === undefined
      ? undefined
      : retention(input.retention_days);
  if (!name || !domain || days === null) {
    return c.json(
      { error: "Name and a domain like example.com required" },
      400,
    );
  }
  const preset =
    input.preset === undefined ? undefined : siteRulePreset(input.preset);
  if (input.preset !== undefined && !preset)
    return c.json({ error: "Unknown rule preset" }, 400);
  const id = crypto.randomUUID();
  try {
    await c.var.store.createSite({ id, name, domain, retention_days: days });
  } catch {
    return c.json({ error: "A site with this domain exists" }, 409);
  }
  if (preset) {
    try {
      await c.var.store.setSiteRules(id, preset);
    } catch (error) {
      await c.var.store.deleteSite(id);
      throw error;
    }
  }
  return c.json({ id }, 201);
});

admin.get("/sites/:id/rules", async (c) => {
  const id = c.req.param("id");
  const store = c.var.store;
  if (!(await store.getSite(id))) return c.json({ error: "Not found" }, 404);
  return c.json(await store.getSiteRules(id));
});

admin.patch("/sites/:id/rules", async (c) => {
  const input = await body(c);
  const rules =
    input.preset === undefined
      ? parseSiteRules(input)
      : siteRulePreset(input.preset);
  if (!rules) return c.json({ error: "Invalid site rules or preset" }, 400);
  const id = c.req.param("id");
  const store = c.var.store;
  if (!(await store.getSite(id))) return c.json({ error: "Not found" }, 404);
  await store.setSiteRules(id, rules);
  return c.json(await store.getSiteRules(id));
});

admin.patch("/sites/:id", async (c) => {
  const input = await body(c);
  const changes: { name?: string; retention_days?: number } = {};
  if (input.name !== undefined) {
    const name = text(input.name);
    if (!name) return c.json({ error: "Invalid name" }, 400);
    changes.name = name;
  }
  if (input.retention_days !== undefined) {
    const days = retention(input.retention_days);
    if (days === null)
      return c.json({ error: "Retention: 1 to 3650 days" }, 400);
    changes.retention_days = days;
  }
  await c.var.store.updateSite(c.req.param("id"), changes);
  return c.body(null, 204);
});

admin.delete("/sites/:id", async (c) => {
  await c.var.store.deleteSite(c.req.param("id"));
  return c.body(null, 204);
});

admin.post("/sites/:id/domains", async (c) => {
  const domain = hostName((await body(c)).domain);
  if (!domain)
    return c.json({ error: "A domain like example.com required" }, 400);
  await c.var.store.addDomain(c.req.param("id"), domain);
  return c.body(null, 204);
});

admin.delete("/sites/:id/domains/:domain", async (c) => {
  await c.var.store.removeDomain(c.req.param("id"), c.req.param("domain"));
  return c.body(null, 204);
});

/** Creates a forwarding secret; the answer is the only place it appears. */
admin.post("/sites/:id/secrets", async (c) => {
  const site = await c.var.store.getSite(c.req.param("id"));
  if (!site) return c.json({ error: "Not found" }, 404);
  const secret = createSecret();
  await c.var.store.addSecret(site.id, await hashSecret(secret));
  return c.json({ secret }, 201);
});

admin.delete("/sites/:id/secrets/:hash", async (c) => {
  await c.var.store.removeSecret(c.req.param("id"), c.req.param("hash"));
  return c.body(null, 204);
});

// ─── Links ──────────────────────────────────────────────────────────────────

/** A target URL: http or https, absolute. */
function targetUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function linkCode(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value)
    ? value
    : null;
}

/** A random code of 7 characters from [A-Za-z0-9]. */
function randomCode(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  return [...crypto.getRandomValues(new Uint8Array(7))]
    .map((b) => chars[b % chars.length])
    .join("");
}

/** Creates a short link `/l/<code>`; without `code` a random one. */
admin.post("/sites/:id/links", async (c) => {
  const input = await body(c);
  const url = targetUrl(input.url);
  const code =
    input.code === undefined || input.code === ""
      ? randomCode()
      : linkCode(input.code);
  if (!url || !code) {
    return c.json(
      {
        error: "An http(s) URL and a code of letters, digits, - or _ required",
      },
      400,
    );
  }
  const site = await c.var.store.getSite(c.req.param("id"));
  if (!site) return c.json({ error: "Not found" }, 404);
  try {
    await c.var.store.createLink({ code, site_id: site.id, url });
  } catch {
    return c.json({ error: "This code is taken" }, 409);
  }
  return c.json({ code }, 201);
});

admin.delete("/sites/:id/links/:code", async (c) => {
  await c.var.store.deleteLink(c.req.param("id"), c.req.param("code"));
  return c.body(null, 204);
});

// ─── Accounts ───────────────────────────────────────────────────────────────

admin.get("/users", async (c) => c.json(await c.var.store.listUsers()));

function siteIds(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === "string")
    ? value
    : null;
}

/** Creates an account; the answer carries its password, once. */
admin.post("/users", async (c) => {
  const input = await body(c);
  const email = text(input.email);
  const userRole = role(input.role);
  const sites = input.site_ids === undefined ? [] : siteIds(input.site_ids);
  if (!email?.includes("@") || !userRole || !sites) {
    return c.json({ error: "Email and role (admin or viewer) required" }, 400);
  }
  const id = crypto.randomUUID();
  const password = createPassword();
  try {
    await c.var.store.createUser({
      id,
      email,
      role: userRole,
      password_hash: await hashPassword(password),
    });
  } catch {
    return c.json({ error: "An account with this email exists" }, 409);
  }
  if (sites.length > 0) await c.var.store.updateUser(id, { site_ids: sites });
  return c.json({ id, password }, 201);
});

/** Changes role or sites; `reset_password: true` answers with a new password. */
admin.patch("/users/:id", async (c) => {
  const input = await body(c);
  const id = c.req.param("id");
  const changes: { role?: Role; site_ids?: string[]; password_hash?: string } =
    {};
  if (input.role !== undefined) {
    const userRole = role(input.role);
    if (!userRole) return c.json({ error: "Role: admin or viewer" }, 400);
    if (id === c.var.user?.id && userRole !== "admin") {
      return c.json({ error: "You cannot remove your own admin role" }, 400);
    }
    changes.role = userRole;
  }
  if (input.site_ids !== undefined) {
    const sites = siteIds(input.site_ids);
    if (!sites) return c.json({ error: "site_ids: list of site ids" }, 400);
    changes.site_ids = sites;
  }
  let password: string | undefined;
  if (input.reset_password === true) {
    password = createPassword();
    changes.password_hash = await hashPassword(password);
  }
  await c.var.store.updateUser(id, changes);
  return password ? c.json({ password }) : c.body(null, 204);
});

admin.delete("/users/:id", async (c) => {
  const id = c.req.param("id");
  if (id === c.var.user?.id) {
    return c.json({ error: "You cannot delete your own account" }, 400);
  }
  await c.var.store.deleteUser(id);
  return c.body(null, 204);
});

export default admin;
