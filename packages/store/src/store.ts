import { channelGroup } from "@casoon/trackr/server";
import { type Kysely, type RawBuilder, sql } from "kysely";
import {
  DAY_MS,
  type Dimension,
  dayOf,
  type ImportRow,
  importDaily,
  maintain,
  NOT_ENGAGED,
  type Part,
  readDaily,
  readRaw,
  rollup,
  sessionCtes,
  splitSource,
  splitUtm,
} from "./daily.js";
import { type Flavor, helpers } from "./dialect.js";
import {
  maintainEcommerce,
  readEcommerce,
  rollupEcommerce,
  sessionSource,
} from "./ecommerce.js";
import type { Database, EcommerceEventsTable, Role } from "./schema.js";

// Aggregate rows: drivers return counts as number (SQLite) or string (Postgres bigint),
// so every value goes through Number() before it leaves the store.
// biome-ignore lint/suspicious/noExplicitAny: aggregate rows, converted with Number() below
type Row = Record<string, any>;

export interface Site {
  id: string;
  name: string;
  /** Primary domain */
  domain: string;
  /** `domain` followed by the further domains in `site_domains` */
  domains: string[];
  retention_days: number;
  /** SHA-256 hex of the forwarding secrets */
  secret_hashes: string[];
  created_at: string;
}

/** A portal account as the login reads it. */
export interface User {
  id: string;
  email: string;
  role: Role;
  password_hash: string;
}

/** The account behind a valid session, with the sites a viewer may see. */
export interface SessionUser {
  id: string;
  email: string;
  role: Role;
  /** Assigned sites (`user_sites`); admins see every site regardless */
  site_ids: string[];
}

/** A portal account as the admin area lists it. */
export interface UserSummary {
  id: string;
  email: string;
  role: Role;
  site_ids: string[];
  created_at: string;
}

/** A forwarding secret as the admin area lists it: only its hash is stored. */
export interface SecretSummary {
  secret_hash: string;
  created_at: string;
}

export interface NewEvent {
  site_id: string;
  type: "pageview" | "event" | "engagement";
  name?: string | null;
  url: string;
  referrer?: string | null;
  props?: Record<string, unknown>;
  /** Unix milliseconds */
  ts: number;
  session_id?: string | null;
}

export type NewEcommerceEvent = {
  site_id: string;
  event_type: EcommerceEventsTable["event_type"];
  ts: number;
  props?: Record<string, unknown>;
} & Partial<
  Pick<
    EcommerceEventsTable,
    | "product_id"
    | "product_name"
    | "product_category"
    | "product_price"
    | "quantity"
    | "currency"
    | "cart_value"
    | "order_id"
    | "revenue"
    | "source"
    | "coupon"
    | "discount"
  >
>;

export interface Range {
  from: number;
  to: number;
}

/** Everything the API reads from and writes to the database. */
export interface TrackrStore {
  getSite(siteId: string): Promise<Site | null>;
  /** Sites ordered by name; with `ids`, only those. */
  listSites(
    ids?: string[],
  ): Promise<{ id: string; name: string; domain: string }[]>;
  /** The account with this email (compared in lower case). */
  getUserByEmail(email: string): Promise<User | null>;
  /** Stores a session and deletes expired ones. */
  createSession(session: {
    id_hash: string;
    user_id: string;
    expires_at: number;
  }): Promise<void>;
  /** The account of an unexpired session, with the session's expiry. */
  getSessionUser(
    idHash: string,
    now?: number,
  ): Promise<(SessionUser & { expires_at: number }) | null>;
  /** Moves the expiry of a session (sliding sign-in). */
  renewSession(idHash: string, expiresAt: number): Promise<void>;
  deleteSession(idHash: string): Promise<void>;
  /** Ends every session of an account. */
  deleteUserSessions(userId: string): Promise<void>;
  /** Failed sign-ins per key since `since` (Unix milliseconds). */
  countLoginFailures(keys: string[], since: number): Promise<number[]>;
  /** Records a failed sign-in under each key and deletes rows older than a day. */
  recordLoginFailure(keys: string[], now?: number): Promise<void>;
  clearLoginFailures(key: string): Promise<void>;

  // Admin area
  createSite(site: {
    id: string;
    name: string;
    domain: string;
    retention_days?: number;
  }): Promise<void>;
  updateSite(
    siteId: string,
    changes: { name?: string; domain?: string; retention_days?: number },
  ): Promise<void>;
  /** Deletes the site with its events, totals, links, domains, secrets and assignments. */
  deleteSite(siteId: string): Promise<void>;
  addDomain(siteId: string, domain: string): Promise<void>;
  removeDomain(siteId: string, domain: string): Promise<void>;
  listSecrets(siteId: string): Promise<SecretSummary[]>;
  addSecret(siteId: string, secretHash: string): Promise<void>;
  removeSecret(siteId: string, secretHash: string): Promise<void>;
  listUsers(): Promise<UserSummary[]>;
  createUser(user: {
    id: string;
    email: string;
    role: Role;
    password_hash: string;
  }): Promise<void>;
  /** Changes role, password or assigned sites; a new password ends all sessions. */
  updateUser(
    userId: string,
    changes: { role?: Role; password_hash?: string; site_ids?: string[] },
  ): Promise<void>;
  /** Deletes the account with its sessions and assignments. */
  deleteUser(userId: string): Promise<void>;
  insertEvent(event: NewEvent): Promise<void>;
  insertEcommerceEvent(event: NewEcommerceEvent): Promise<void>;
  /**
   * Counts a pageview of a visitor who sent Global Privacy Control straight into the
   * day's totals (daily_stats, source 'gpc'): the page path and a count, no row per
   * visit and no identifier of any kind.
   */
  countView(siteId: string, url: string, ts: number): Promise<void>;
  /**
   * The secret salt of a site for a UTC day (`YYYY-MM-DD`), created on first use.
   * Creating one deletes the salts of all days before it. Fits `HandlerConfig.salt`.
   */
  salt(siteId: string, day: string): Promise<string>;
  /** The link behind a code; codes are unique across sites. */
  getLink(code: string): Promise<{ site_id: string; url: string } | null>;
  /** Fails if the code exists. */
  createLink(link: {
    code: string;
    site_id: string;
    url: string;
  }): Promise<void>;
  deleteLink(siteId: string, code: string): Promise<void>;
  listLinks(
    siteId: string,
  ): Promise<
    { code: string; url: string; created_at: string; clicks: number }[]
  >;
  stats(siteId: string, range: Range, now?: number): Promise<Stats>;
  behavior(siteId: string, range: Range): Promise<Behavior>;
  ecommerce(siteId: string, range: Range, now?: number): Promise<Ecommerce>;
  /**
   * Source of the visit (referrer and UTM, tab-separated) of a session ID's latest session
   * up to `ts`; null when the session ID has no pageview.
   */
  sessionSource(
    siteId: string,
    sessionId: string,
    ts: number,
  ): Promise<string | null>;
  /**
   * Recomputes the daily totals (visits and e-commerce) of a site for a UTC day
   * (`YYYY-MM-DD`) from raw events.
   */
  rollup(siteId: string, day: string): Promise<void>;
  /**
   * Replaces the daily totals of an import `source` (such as 'ga4') for the UTC days
   * `fromDay` to `toDay`; days with trackr data of their own are skipped.
   */
  importDaily(
    siteId: string,
    source: string,
    fromDay: string,
    toDay: string,
    rows: ImportRow[],
  ): Promise<{ imported: string[]; skipped: string[] }>;
  /**
   * Nightly job: rolls up yesterday for every site, then rolls up and deletes raw events
   * and e-commerce events older than the site's `retention_days`. Returns the number of
   * deleted events (without e-commerce events).
   */
  maintain(now?: number): Promise<number>;
  /** Releases the connection; call once the request is done. */
  close(): Promise<void>;
}

export type Stats = Awaited<ReturnType<typeof readStats>>;
export type Behavior = Awaited<ReturnType<typeof readBehavior>>;
export type Ecommerce = Awaited<ReturnType<typeof readEcommerce>>;

export function createStore(db: Kysely<Database>, flavor: Flavor): TrackrStore {
  return {
    async close() {
      await db.destroy();
    },

    async getSite(siteId) {
      const site = await db
        .selectFrom("sites")
        .select(["id", "name", "domain", "retention_days", "created_at"])
        .where("id", "=", siteId)
        .executeTakeFirst();
      if (!site) return null;
      const [more, secrets] = await Promise.all([
        db
          .selectFrom("site_domains")
          .select("domain")
          .where("site_id", "=", siteId)
          .orderBy("domain")
          .execute(),
        db
          .selectFrom("site_secrets")
          .select("secret_hash")
          .where("site_id", "=", siteId)
          .orderBy("secret_hash")
          .execute(),
      ]);
      return {
        ...site,
        retention_days: Number(site.retention_days),
        domains: [site.domain, ...more.map((r) => r.domain)],
        secret_hashes: secrets.map((r) => r.secret_hash),
      };
    },

    async listSites(ids) {
      if (ids?.length === 0) return [];
      let query = db
        .selectFrom("sites")
        .select(["id", "name", "domain"])
        .orderBy("name")
        .orderBy("id");
      if (ids) query = query.where("id", "in", ids);
      return query.execute();
    },

    async getUserByEmail(email) {
      const user = await db
        .selectFrom("users")
        .select(["id", "email", "role", "password_hash"])
        .where("email", "=", email.trim().toLowerCase())
        .executeTakeFirst();
      return user ?? null;
    },

    async createSession(session) {
      await db
        .deleteFrom("sessions")
        .where("expires_at", "<=", Date.now())
        .execute();
      await db
        .insertInto("sessions")
        .values({ ...session, created_at: new Date().toISOString() })
        .execute();
    },

    async getSessionUser(idHash, now = Date.now()) {
      const user = await db
        .selectFrom("sessions")
        .innerJoin("users", "users.id", "sessions.user_id")
        .select([
          "users.id",
          "users.email",
          "users.role",
          "sessions.expires_at",
        ])
        .where("sessions.id_hash", "=", idHash)
        .where("sessions.expires_at", ">", now)
        .executeTakeFirst();
      if (!user) return null;
      const sites = await db
        .selectFrom("user_sites")
        .select("site_id")
        .where("user_id", "=", user.id)
        .orderBy("site_id")
        .execute();
      return {
        ...user,
        expires_at: Number(user.expires_at),
        site_ids: sites.map((r) => r.site_id),
      };
    },

    async renewSession(idHash, expiresAt) {
      await db
        .updateTable("sessions")
        .set({ expires_at: expiresAt })
        .where("id_hash", "=", idHash)
        .execute();
    },

    async deleteSession(idHash) {
      await db.deleteFrom("sessions").where("id_hash", "=", idHash).execute();
    },

    async deleteUserSessions(userId) {
      await db.deleteFrom("sessions").where("user_id", "=", userId).execute();
    },

    async countLoginFailures(keys, since) {
      if (keys.length === 0) return [];
      const rows = await db
        .selectFrom("login_failures")
        .select(["key", (eb) => eb.fn.countAll().as("n")])
        .where("key", "in", keys)
        .where("ts", ">=", since)
        .groupBy("key")
        .execute();
      return keys.map((key) => Number(rows.find((r) => r.key === key)?.n ?? 0));
    },

    async recordLoginFailure(keys, now = Date.now()) {
      await db
        .deleteFrom("login_failures")
        .where("ts", "<", now - DAY_MS)
        .execute();
      if (keys.length === 0) return;
      await db
        .insertInto("login_failures")
        .values(keys.map((key) => ({ key, ts: now })))
        .execute();
    },

    async clearLoginFailures(key) {
      await db.deleteFrom("login_failures").where("key", "=", key).execute();
    },

    async createSite(site) {
      await db
        .insertInto("sites")
        .values({
          id: site.id,
          name: site.name,
          domain: site.domain,
          ...(site.retention_days !== undefined && {
            retention_days: site.retention_days,
          }),
          created_at: new Date().toISOString(),
        })
        .execute();
    },

    async updateSite(siteId, changes) {
      if (Object.keys(changes).length === 0) return;
      await db
        .updateTable("sites")
        .set(changes)
        .where("id", "=", siteId)
        .execute();
    },

    async deleteSite(siteId) {
      // Explicit, so it also holds where SQLite does not enforce foreign keys
      for (const table of [
        "events",
        "ecommerce_events",
        "links",
        "daily_stats",
        "daily_ecommerce",
        "site_domains",
        "site_secrets",
        "salts",
        "user_sites",
      ] as const) {
        await db.deleteFrom(table).where("site_id", "=", siteId).execute();
      }
      await db.deleteFrom("sites").where("id", "=", siteId).execute();
    },

    async addDomain(siteId, domain) {
      await db
        .insertInto("site_domains")
        .values({ site_id: siteId, domain })
        .onConflict((oc) => oc.doNothing())
        .execute();
    },

    async removeDomain(siteId, domain) {
      await db
        .deleteFrom("site_domains")
        .where("site_id", "=", siteId)
        .where("domain", "=", domain)
        .execute();
    },

    async listSecrets(siteId) {
      return db
        .selectFrom("site_secrets")
        .select(["secret_hash", "created_at"])
        .where("site_id", "=", siteId)
        .orderBy("created_at")
        .execute();
    },

    async addSecret(siteId, secretHash) {
      await db
        .insertInto("site_secrets")
        .values({
          site_id: siteId,
          secret_hash: secretHash,
          created_at: new Date().toISOString(),
        })
        .execute();
    },

    async removeSecret(siteId, secretHash) {
      await db
        .deleteFrom("site_secrets")
        .where("site_id", "=", siteId)
        .where("secret_hash", "=", secretHash)
        .execute();
    },

    async listUsers() {
      const [users, assignments] = await Promise.all([
        db
          .selectFrom("users")
          .select(["id", "email", "role", "created_at"])
          .orderBy("email")
          .execute(),
        db
          .selectFrom("user_sites")
          .select(["user_id", "site_id"])
          .orderBy("site_id")
          .execute(),
      ]);
      return users.map((user) => ({
        ...user,
        site_ids: assignments
          .filter((a) => a.user_id === user.id)
          .map((a) => a.site_id),
      }));
    },

    async createUser(user) {
      await db
        .insertInto("users")
        .values({
          ...user,
          email: user.email.trim().toLowerCase(),
          created_at: new Date().toISOString(),
        })
        .execute();
    },

    async updateUser(userId, changes) {
      const { site_ids, ...columns } = changes;
      if (Object.keys(columns).length > 0) {
        await db
          .updateTable("users")
          .set(columns)
          .where("id", "=", userId)
          .execute();
      }
      if (columns.password_hash) {
        await db.deleteFrom("sessions").where("user_id", "=", userId).execute();
      }
      if (site_ids) {
        await db
          .deleteFrom("user_sites")
          .where("user_id", "=", userId)
          .execute();
        if (site_ids.length > 0) {
          await db
            .insertInto("user_sites")
            .values(site_ids.map((site_id) => ({ user_id: userId, site_id })))
            .execute();
        }
      }
    },

    async deleteUser(userId) {
      await db.deleteFrom("sessions").where("user_id", "=", userId).execute();
      await db.deleteFrom("user_sites").where("user_id", "=", userId).execute();
      await db.deleteFrom("users").where("id", "=", userId).execute();
    },

    async insertEvent(event) {
      await db
        .insertInto("events")
        .values({
          site_id: event.site_id,
          type: event.type,
          name: event.name || null,
          url: event.url,
          referrer: event.referrer || null,
          props: JSON.stringify(event.props || {}),
          ts: event.ts,
          session_id: event.session_id || null,
        })
        .execute();
    },

    async insertEcommerceEvent(e) {
      // Whether a purchase completes a cart, kept on the row so the count of abandoned
      // carts does not depend on cart events that retention may have deleted
      const fromCart =
        e.event_type === "purchase" && e.order_id
          ? (await db
              .selectFrom("ecommerce_events")
              .select("id")
              .where("site_id", "=", e.site_id)
              .where("event_type", "=", "add_to_cart")
              .where("order_id", "=", e.order_id)
              .limit(1)
              .executeTakeFirst())
            ? 1
            : 0
          : null;
      await db
        .insertInto("ecommerce_events")
        .values({
          site_id: e.site_id,
          event_type: e.event_type,
          product_id: e.product_id || null,
          product_name: e.product_name || null,
          product_category: e.product_category || null,
          product_price: e.product_price || null,
          quantity: e.quantity || 1,
          currency: e.currency || "EUR",
          cart_value: e.cart_value || null,
          order_id: e.order_id || null,
          revenue: e.revenue || null,
          source: e.source ?? null,
          coupon: e.coupon || null,
          discount: e.discount || null,
          from_cart: fromCart,
          props: JSON.stringify(e.props || {}),
          ts: e.ts,
        })
        .execute();
    },

    async countView(siteId, url, ts) {
      const day = dayOf(ts);
      for (const [dimension, value] of [
        ["total", ""],
        ["page", url],
      ] as const) {
        await db
          .insertInto("daily_stats")
          .values({
            site_id: siteId,
            day,
            dimension,
            value,
            source: "gpc",
            pageviews: 1,
          })
          .onConflict((oc) =>
            oc
              .columns(["site_id", "day", "dimension", "value", "source"])
              .doUpdateSet((eb) => ({
                pageviews: eb("daily_stats.pageviews", "+", 1),
              })),
          )
          .execute();
      }
    },

    async salt(siteId, day) {
      const created = await db
        .insertInto("salts")
        .values({ site_id: siteId, day, salt: randomHex(32) })
        .onConflict((oc) => oc.columns(["site_id", "day"]).doNothing())
        .executeTakeFirst();
      if (Number(created.numInsertedOrUpdatedRows ?? 0) > 0) {
        await db.deleteFrom("salts").where("day", "<", day).execute();
      }
      const row = await db
        .selectFrom("salts")
        .select("salt")
        .where("site_id", "=", siteId)
        .where("day", "=", day)
        .executeTakeFirstOrThrow();
      return row.salt;
    },

    async getLink(code) {
      const link = await db
        .selectFrom("links")
        .select(["site_id", "url"])
        .where("code", "=", code)
        .executeTakeFirst();
      return link ?? null;
    },

    async createLink(link) {
      await db
        .insertInto("links")
        .values({ ...link, created_at: new Date().toISOString() })
        .execute();
    },

    async deleteLink(siteId, code) {
      await db
        .deleteFrom("links")
        .where("site_id", "=", siteId)
        .where("code", "=", code)
        .execute();
    },

    async listLinks(siteId) {
      const h = helpers(flavor);
      const { rows } = await sql<Row>`
        SELECT l.code, l.url, l.created_at, COUNT(e.id) as clicks
        FROM links l
        LEFT JOIN events e ON ${h.jsonText("e.props", "link_code")} = l.code
        WHERE l.site_id = ${siteId}
        GROUP BY l.code, l.url, l.created_at
        ORDER BY l.created_at DESC
      `.execute(db);
      return rows.map((r) => ({
        code: r.code,
        url: r.url,
        created_at: r.created_at,
        clicks: Number(r.clicks),
      }));
    },

    stats: (siteId, range, now = Date.now()) =>
      readStats(db, flavor, siteId, range, now),
    behavior: (siteId, range) => readBehavior(db, flavor, siteId, range),
    ecommerce: (siteId, range, now = Date.now()) =>
      readEcommerce(db, flavor, siteId, range, now),
    sessionSource: (siteId, sessionId, ts) =>
      sessionSource(db, siteId, sessionId, ts),
    rollup: async (siteId, day) => {
      await rollup(db, flavor, siteId, day);
      await rollupEcommerce(db, flavor, siteId, day);
    },
    importDaily: (siteId, source, fromDay, toDay, rows) =>
      importDaily(db, flavor, siteId, source, fromDay, toDay, rows),
    maintain: async (now = Date.now()) => {
      const deleted = await maintain(db, flavor, now);
      await maintainEcommerce(db, flavor, now);
      return deleted;
    },
  };
}

async function all(
  db: Kysely<Database>,
  query: RawBuilder<Row>,
): Promise<Row[]> {
  return (await query.execute(db)).rows;
}

async function readStats(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  range: Range,
  now: number,
) {
  // Days older than the site's retention come from daily_stats, the rest from raw events.
  // Imported GA4 days come from daily_stats over the whole range: the import skips days
  // with trackr data, so they never overlap.
  const site = await db
    .selectFrom("sites")
    .select(["domain", "retention_days"])
    .where("id", "=", siteId)
    .executeTakeFirst();
  const domains = await db
    .selectFrom("site_domains")
    .select("domain")
    .where("site_id", "=", siteId)
    .execute();
  const ownHosts = [site?.domain, ...domains.map((d) => d.domain)].filter(
    (d): d is string => Boolean(d),
  );
  const today0 = now - (now % DAY_MS);
  const cutoff = today0 - Number(site?.retention_days ?? 60) * DAY_MS;

  const parts: Part[] = [];
  const imported = await readDaily(
    db,
    siteId,
    dayOf(range.from),
    dayOf(range.to),
    "ga4",
  );
  if (range.from < cutoff) {
    parts.push(
      await readDaily(
        db,
        siteId,
        dayOf(range.from),
        dayOf(Math.min(range.to, cutoff - 1)),
      ),
    );
  }
  if (range.to >= cutoff) {
    parts.push(
      await readRaw(db, flavor, siteId, Math.max(range.from, cutoff), range.to),
    );
  }

  const live = await sql<Row>`
    SELECT COUNT(DISTINCT COALESCE(session_id, 'e' || CAST(id AS TEXT))) AS count
    FROM events
    WHERE site_id = ${siteId} AND ts >= ${now - 5 * 60 * 1000} AND type = 'pageview'`.execute(
    db,
  );

  const timeseries = [
    ...parts.flatMap((p) => p.days.map((d) => ({ ...d, source: "trackr" }))),
    ...imported.days.map((d) => ({ ...d, source: "ga4" })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  parts.push(imported);
  // Pageviews of visitors with Global Privacy Control, counted without an identifier:
  // only in the totals and pages, never in the time series
  const gpc = await readDaily(
    db,
    siteId,
    dayOf(range.from),
    dayOf(range.to),
    "gpc",
  );
  parts.push(gpc);

  const total = (key: keyof Omit<Part, "days" | "values">) =>
    parts.reduce((n, p) => n + p[key], 0);
  const sessions = total("sessions");
  const durationCount = total("durationCount");

  // Values per dimension, summed over the parts; sources become channel groups
  type Sums = Omit<Part["values"][number], "dimension" | "value">;
  const merged = new Map<string, Sums>();
  const add = (key: string, v: Sums) => {
    const m = merged.get(key) ?? {
      visitors: 0,
      sessions: 0,
      pageviews: 0,
      bounces: 0,
      events: 0,
      durationSum: 0,
      durationCount: 0,
    };
    for (const k of Object.keys(m) as (keyof Sums)[]) m[k] += v[k];
    merged.set(key, m);
  };
  for (const part of parts) {
    for (const { dimension, value, ...v } of part.values) {
      add(
        dimension === "source"
          ? `channel\n${channelGroup(splitSource(value), ownHosts)}`
          : `${dimension}\n${value}`,
        v,
      );
    }
  }
  const top = (dimension: Dimension | "channel" | "event", limit?: number) =>
    [...merged.entries()]
      .filter(([key]) => key.startsWith(`${dimension}\n`))
      .map(([key, m]) => ({ value: key.slice(dimension.length + 1), ...m }))
      .sort(
        (a, b) =>
          b.sessions - a.sessions ||
          b.events - a.events ||
          b.visitors - a.visitors ||
          b.pageviews - a.pageviews ||
          a.value.localeCompare(b.value),
      )
      .slice(0, limit);
  const avg = (sum: number, count: number) =>
    count > 0 ? Math.round(sum / count) : 0;

  const rate = (part: number, whole: number) =>
    whole > 0 ? Number(((part / whole) * 100).toFixed(1)) : 0;

  return {
    overview: {
      visitors: total("visitors"),
      sessions,
      pageviews: total("pageviews"),
      events: total("events"),
      engagement_rate: rate(sessions - total("bounces"), sessions),
      bounce_rate: rate(total("bounces"), sessions),
      avg_duration: avg(total("durationSum"), durationCount),
      live: Number(live.rows[0].count) || 0,
      imported_days: imported.days.length,
      gpc_views: gpc.pageviews,
    },
    timeseries,
    top_pages: top("page", 10).map((r) => ({
      url: r.value,
      visitors: r.visitors,
      pageviews: r.pageviews,
      avg_duration: avg(r.durationSum, r.durationCount),
    })),
    countries: top("country", 10).map((r) => ({
      country: r.value,
      visitors: r.visitors,
    })),
    devices: top("device").map((r) => ({
      device: r.value,
      visitors: r.visitors,
    })),
    browsers: top("browser").map((r) => ({
      browser: r.value,
      visitors: r.visitors,
    })),
    os: top("os").map((r) => ({ os: r.value, visitors: r.visitors })),
    sources: top("referrer", 10).map((r) => ({
      source: r.value,
      visitors: r.visitors,
    })),
    channels: top("channel").map((r) => ({
      channel: r.value,
      sessions: r.sessions,
      engaged_sessions: r.sessions - r.bounces,
      visitors: r.visitors,
    })),
    events: top("event", 20).map((r) => ({
      name: r.value,
      count: r.events,
      visitors: r.visitors,
    })),
    utm_campaigns: top("utm", 10).map((r) => ({
      ...splitUtm(r.value),
      visitors: r.visitors,
      pageviews: r.pageviews,
    })),
  };
}

async function readBehavior(
  db: Kysely<Database>,
  flavor: Flavor,
  siteId: string,
  range: Range,
) {
  const h = helpers(flavor);
  const ctes = sessionCtes(
    h,
    siteId,
    sql`ts >= ${range.from} AND ts <= ${range.to}`,
  );
  const scroll = h.jsonNumber("props", "scroll_depth");
  // First and last pageview of each session
  const ends = sql`
    ends AS (
      SELECT vk, sn, url,
        ROW_NUMBER() OVER (PARTITION BY vk, sn ORDER BY ts, id) AS first_rn,
        ROW_NUMBER() OVER (PARTITION BY vk, sn ORDER BY ts DESC, id DESC) AS last_rn
      FROM pv
    )`;

  const [
    entryPages,
    exitPages,
    pageFlow,
    customEvents,
    engagementRows,
    bounceRates,
  ] = await Promise.all([
    all(
      db,
      sql`
      WITH ${ctes}, ${ends}
      SELECT url, COUNT(*) AS entries, COUNT(*) * 100.0 / SUM(COUNT(*)) OVER () AS entry_rate
      FROM ends WHERE first_rn = 1
      GROUP BY url
      ORDER BY entries DESC, url
      LIMIT 10`,
    ),
    all(
      db,
      sql`
      WITH ${ctes}, ${ends}
      SELECT url, COUNT(*) AS exits, COUNT(*) * 100.0 / SUM(COUNT(*)) OVER () AS exit_rate
      FROM ends WHERE last_rn = 1
      GROUP BY url
      ORDER BY exits DESC, url
      LIMIT 10`,
    ),
    all(
      db,
      sql`
      WITH ${ctes}, steps AS (
        SELECT url AS from_page, LEAD(url) OVER (PARTITION BY vk, sn ORDER BY ts, id) AS to_page
        FROM pv
      )
      SELECT from_page, to_page, COUNT(*) AS flow_count
      FROM steps
      WHERE to_page IS NOT NULL
      GROUP BY from_page, to_page
      ORDER BY flow_count DESC, from_page, to_page
      LIMIT 20`,
    ),
    all(
      db,
      sql`
      WITH ${ctes}
      SELECT name AS event_name, COUNT(*) AS event_count, COUNT(DISTINCT vk) AS unique_triggers
      FROM numbered
      WHERE type = 'event' AND name IS NOT NULL
      GROUP BY name
      ORDER BY event_count DESC, name
      LIMIT 10`,
    ),
    all(
      db,
      sql`
      WITH ${ctes}
      SELECT
        (SELECT ROUND(AVG(${scroll})) FROM pv) AS avg_scroll_depth,
        (SELECT ROUND(AVG(seconds)) FROM sess) AS avg_engagement_time,
        (SELECT COUNT(*) FROM pv WHERE ${scroll} >= 75) AS deep_scrolls`,
    ),
    all(
      db,
      sql`
      WITH ${ctes}, ${ends}
      SELECT e.url,
        COUNT(*) AS total_sessions,
        SUM(CASE WHEN ${NOT_ENGAGED} THEN 1 ELSE 0 END) AS bounced_sessions,
        ROUND(SUM(CASE WHEN ${NOT_ENGAGED} THEN 1 ELSE 0 END) * 100.0 / COUNT(*), 1) AS bounce_rate
      FROM ends e JOIN sess s ON s.vk = e.vk AND s.sn = e.sn
      WHERE e.first_rn = 1
      GROUP BY e.url
      HAVING COUNT(*) >= 10
      ORDER BY bounce_rate DESC, e.url
      LIMIT 10`,
    ),
  ]);

  const engagement = engagementRows[0];
  return {
    entry_pages: entryPages.map((row) => ({
      url: String(row.url),
      entries: Number(row.entries),
      entry_rate: Number(Number(row.entry_rate).toFixed(1)) || 0,
    })),
    exit_pages: exitPages.map((row) => ({
      url: String(row.url),
      exits: Number(row.exits),
      exit_rate: Number(Number(row.exit_rate).toFixed(1)) || 0,
    })),
    page_flow: pageFlow.map((row) => ({
      from: String(row.from_page),
      to: String(row.to_page),
      count: Number(row.flow_count),
    })),
    custom_events: customEvents.map((row) => ({
      name: String(row.event_name),
      count: Number(row.event_count),
      unique: Number(row.unique_triggers),
    })),
    engagement: {
      avg_scroll_depth: Number(engagement?.avg_scroll_depth) || 0,
      avg_engagement_time: Number(engagement?.avg_engagement_time) || 0,
      deep_scrolls: Number(engagement?.deep_scrolls) || 0,
    },
    bounce_rates: bounceRates.map((row) => ({
      url: String(row.url),
      total_sessions: Number(row.total_sessions),
      bounced_sessions: Number(row.bounced_sessions),
      bounce_rate: Number(row.bounce_rate),
    })),
  };
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
