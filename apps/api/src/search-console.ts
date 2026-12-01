import type {
  GscDay,
  GscMetrics,
  GscQueryRule,
  GscQueryType,
  TrackrStore,
} from "@casoon/trackr-store";
import {
  googleServiceAccountToken,
  importServiceAccountKey,
  type ServiceAccountKey,
} from "./google-auth";

const API = "https://www.googleapis.com/webmasters/v3/sites";
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const ROW_LIMIT = 25_000;
const MAX_ROWS = 50_000;
const DAY_MS = 86_400_000;
const MAX_DAYS_PER_SYNC = 7;
const PACIFIC = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

type Credential = Omit<ServiceAccountKey, "token_uri">;
type FailureCode =
  | "credentials"
  | "google_access"
  | "google_quota"
  | "google_unavailable"
  | "google_response"
  | "storage";

class GscError extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
  }
}

export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function validDay(day: unknown): day is string {
  return (
    typeof day === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}

export function latestGscDay(now: number): string {
  const fields = Object.fromEntries(
    PACIFIC.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return shiftDay(`${fields.year}-${fields.month}-${fields.day}`, -3);
}

export function parseGscProperty(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1000) return null;
  const property = value.trim();
  if (/^sc-domain:[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(property))
    return property.toLowerCase();
  if (!URL.canParse(property)) return null;
  const url = new URL(property);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.hostname.includes(".")
  )
    return null;
  return url.href.length <= 1000 ? url.href : null;
}

export async function parseGscCredential(
  value: unknown,
): Promise<Credential | null> {
  if (!value || typeof value !== "object") return null;
  const { client_email, private_key, private_key_id } =
    value as Partial<Credential>;
  if (
    typeof client_email !== "string" ||
    client_email.length > 254 ||
    !/^[a-z0-9_.+-]+@[a-z0-9.-]+\.gserviceaccount\.com$/i.test(client_email) ||
    typeof private_key !== "string" ||
    private_key.length > 8000 ||
    !private_key.trim().startsWith("-----BEGIN PRIVATE KEY-----") ||
    (private_key_id !== undefined &&
      (typeof private_key_id !== "string" ||
        !/^[a-f0-9]{1,128}$/i.test(private_key_id)))
  ) {
    return null;
  }
  try {
    await importServiceAccountKey(private_key);
    return { client_email, private_key, private_key_id };
  } catch {
    return null;
  }
}

const bytes = (value: string) =>
  Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0));
const base64 = (value: Uint8Array) =>
  btoa(Array.from(value, (n) => String.fromCharCode(n)).join(""));
const encoder = new TextEncoder();

export async function gscKey(
  secret: string | undefined,
): Promise<CryptoKey | null> {
  try {
    const raw = bytes(secret?.trim() ?? "");
    if (raw.length !== 32) return null;
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
  } catch {
    return null;
  }
}

function context(siteId: string, property: string) {
  return encoder.encode(JSON.stringify(["gsc-v1", siteId, property]));
}

export async function encryptGscCredential(
  key: CryptoKey,
  siteId: string,
  property: string,
  credential: Credential,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: context(siteId, property) },
    key,
    encoder.encode(JSON.stringify(credential)),
  );
  return `v1.${base64(iv)}.${base64(new Uint8Array(ciphertext))}`;
}

async function decryptCredential(
  key: CryptoKey,
  siteId: string,
  property: string,
  encrypted: string,
): Promise<Credential> {
  try {
    const [version, iv, data] = encrypted.split(".");
    if (version !== "v1") throw new Error("Unsupported credential version");
    const clear = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes(iv),
        additionalData: context(siteId, property),
      },
      key,
      bytes(data),
    );
    return JSON.parse(new TextDecoder().decode(clear)) as Credential;
  } catch {
    throw new GscError("credentials");
  }
}

const DEFAULT_RULES: GscQueryRule[] = [
  {
    type: "regional",
    priority: 30,
    terms: [
      "rostock",
      "schwerin",
      "mecklenburg",
      "vorpommern",
      "mv",
      "ostsee",
      "warnemünde",
      "wismar",
      "greifswald",
      "stralsund",
      "neubrandenburg",
      "satow",
      "bad doberan",
    ],
  },
  {
    type: "commercial",
    priority: 20,
    terms: [
      "agentur",
      "erstellen lassen",
      "entwickeln lassen",
      "kosten",
      "preis",
      "angebot",
      "beratung",
      "dienstleister",
      "freelancer",
      "entwickler",
      "webdesign",
      "webentwicklung",
      "softwareentwicklung",
      "seo",
      "shop",
      "relaunch",
      "pflege",
      "wartung",
      "check",
      "audit",
    ],
  },
  {
    type: "informational",
    priority: 10,
    terms: [
      "was ist",
      "wie",
      "warum",
      "vergleich",
      "vs",
      "unterschied",
      "anleitung",
      "beispiel",
      "guide",
      "ratgeber",
      "vorteile",
      "nachteile",
      "tipps",
      "erklärung",
      "definition",
      "best practices",
    ],
  },
];

function words(value: string): string {
  return ` ${value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
}

export function queryClassifier(
  domain: string,
  configured?: GscQueryRule[],
): (query: string) => GscQueryType {
  const brand = domain.split(".").at(-2);
  const defaults: GscQueryRule[] = brand
    ? [{ type: "brand", priority: 40, terms: [brand] }, ...DEFAULT_RULES]
    : DEFAULT_RULES;
  const rules = [...(configured ?? defaults)]
    .sort((a, b) => b.priority - a.priority)
    .map(({ type, terms }) => ({ type, terms: terms.map(words) }));
  return (query) => {
    const normalized = words(query);
    return (
      rules.find(({ terms }) => terms.some((term) => normalized.includes(term)))
        ?.type ?? "other"
    );
  };
}

interface GoogleRow extends GscMetrics {
  keys: string[];
}

function parseGoogleRows(payload: unknown, dimensions: number): GoogleRow[] {
  if (!payload || typeof payload !== "object")
    throw new GscError("google_response");
  const rows = (payload as { rows?: unknown }).rows ?? [];
  if (!Array.isArray(rows) || rows.length > ROW_LIMIT)
    throw new GscError("google_response");
  return rows.map((item) => {
    if (!item || typeof item !== "object")
      throw new GscError("google_response");
    const {
      keys = [],
      clicks,
      impressions,
      position,
    } = item as {
      keys?: string[];
      clicks: number;
      impressions: number;
      position: number;
    };
    if (
      !Array.isArray(keys) ||
      keys.length !== dimensions ||
      keys.some(
        (key) =>
          typeof key !== "string" || key.length > 4096 || key.includes("\0"),
      ) ||
      !Number.isSafeInteger(clicks) ||
      clicks < 0 ||
      !Number.isSafeInteger(impressions) ||
      impressions < 0 ||
      !Number.isFinite(position) ||
      position < 0 ||
      !Number.isFinite(position * impressions)
    ) {
      throw new GscError("google_response");
    }
    return { keys, clicks, impressions, position_sum: position * impressions };
  });
}

function requestWithinLimits(
  fetchFn: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
) {
  return fetchFn(input, {
    ...init,
    signal: AbortSignal.timeout(25_000),
    redirect: "error",
  });
}

async function queryRows(
  fetchFn: typeof fetch,
  token: string,
  property: string,
  day: string,
  dimensions: string[],
): Promise<GoogleRow[]> {
  const rows = new Map<string, GoogleRow>();
  for (let offset = 0; offset < MAX_ROWS; offset += ROW_LIMIT) {
    let response: Response;
    try {
      response = await requestWithinLimits(
        fetchFn,
        `${API}/${encodeURIComponent(property)}/searchAnalytics/query`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            startDate: day,
            endDate: day,
            dimensions,
            type: "web",
            dataState: "final",
            aggregationType: dimensions.includes("page")
              ? "byPage"
              : "byProperty",
            rowLimit: dimensions.length ? ROW_LIMIT : 1,
            startRow: offset,
          }),
        },
      );
    } catch {
      throw new GscError("google_unavailable");
    }
    if (!response.ok) {
      throw new GscError(
        response.status === 429
          ? "google_quota"
          : response.status === 401 ||
              response.status === 403 ||
              response.status === 404
            ? "google_access"
            : response.status >= 500
              ? "google_unavailable"
              : "google_response",
      );
    }
    const page = parseGoogleRows(
      await response.json().catch(() => null),
      dimensions.length,
    );
    for (const row of page) rows.set(JSON.stringify(row.keys), row);
    if (page.length < ROW_LIMIT || !dimensions.length) break;
  }
  return [...rows.values()];
}

function withoutKeys({
  clicks,
  impressions,
  position_sum,
}: GscMetrics): GscMetrics {
  return { clicks, impressions, position_sum };
}

export async function fetchGscDay(
  fetchFn: typeof fetch,
  token: string,
  property: string,
  day: string,
  classify: (query: string) => GscQueryType,
): Promise<GscDay> {
  const [totals, queries, pages] = await Promise.all([
    queryRows(fetchFn, token, property, day, []),
    queryRows(fetchFn, token, property, day, ["query", "country", "device"]),
    queryRows(fetchFn, token, property, day, ["page"]),
  ]);
  return {
    day,
    total: totals[0]
      ? withoutKeys(totals[0])
      : { clicks: 0, impressions: 0, position_sum: 0 },
    queries: queries.map(({ keys: [query, country, device], ...metrics }) => ({
      query,
      country,
      device,
      query_type: classify(query),
      ...metrics,
    })),
    pages: pages.map(({ keys: [page], ...metrics }) => {
      if (!URL.canParse(page)) throw new GscError("google_response");
      const url = new URL(page);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        !url.hostname ||
        url.username ||
        url.password
      ) {
        throw new GscError("google_response");
      }
      return { page, host: url.hostname, ...metrics };
    }),
  };
}

export async function syncGscSite(
  store: TrackrStore,
  siteId: string,
  key: CryptoKey,
  now = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<{ days: number; status: "busy" | "ok" | "changed" | FailureCode }> {
  const config = await store.claimGsc(siteId, now);
  if (!config) return { days: 0, status: "busy" };
  let days = 0;
  let status: "ok" | "changed" | FailureCode = "ok";
  try {
    const through = latestGscDay(now);
    const refresh = shiftDay(through, -2);
    let from = config.last_synced_day
      ? shiftDay(config.last_synced_day, 1)
      : config.start_day;
    if (config.last_synced_day && from > refresh) from = refresh;
    if (config.start_day > from) from = config.start_day;
    if (from <= through) {
      const site = await store.getSite(siteId);
      if (!site) throw new GscError("storage");
      const rules = await store.getSiteRules(siteId);
      const classify = queryClassifier(site.domain, rules.query_types);
      const credential = await decryptCredential(
        key,
        siteId,
        config.property_url,
        config.credentials_enc,
      );
      let token: string;
      try {
        token = await googleServiceAccountToken(
          credential,
          SCOPE,
          (input, init) => requestWithinLimits(fetchFn, input, init ?? {}),
        );
      } catch {
        throw new GscError("google_access");
      }
      for (
        let day = from;
        day <= through && days < MAX_DAYS_PER_SYNC;
        day = shiftDay(day, 1)
      ) {
        const snapshot = await fetchGscDay(
          fetchFn,
          token,
          config.property_url,
          day,
          classify,
        );
        if (!(await store.publishGscDay(config, snapshot))) {
          status = "changed";
          break;
        }
        days++;
      }
    }
  } catch (error) {
    status = error instanceof GscError ? error.code : "storage";
  } finally {
    await store.finishGsc(
      config,
      status === "ok" || status === "changed" ? null : status,
    );
  }
  return { days, status };
}

export async function syncSearchConsole(
  store: TrackrStore,
  secret: string | undefined,
  now: number,
) {
  const key = await gscKey(secret);
  if (!key) {
    if (secret) console.error("trackr search console: invalid encryption key");
    return;
  }
  for (const siteId of await store.gscEnabledSites()) {
    try {
      const { status } = await syncGscSite(store, siteId, key, now);
      if (status !== "ok" && status !== "busy")
        console.error("trackr search console:", siteId, status);
    } catch {
      console.error("trackr search console:", siteId, "storage");
    }
  }
}
