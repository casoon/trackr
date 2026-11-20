// Daily totals from a GA4 property, in the shape of daily_stats (source 'ga4'). Uses the
// Google Analytics Data API over REST with a service-account key: the key signs a JWT
// (RS256, WebCrypto), which is exchanged for an access token. The key is only used for
// the request and never stored. Mapping and its limits: docs/guides/ga4-import.md.
import type { ImportRow } from "@casoon/trackr-store";

/** The fields of a service-account key file that the import needs. */
export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  private_key_id?: string;
  token_uri?: string;
}

export interface Ga4ImportOptions {
  key: ServiceAccountKey;
  /** Numeric GA4 property ID */
  property: string;
  /** First and last day, `YYYY-MM-DD` (in the property's time zone) */
  from: string;
  to: string;
  fetch?: typeof fetch;
}

export interface Ga4ImportResult {
  rows: ImportRow[];
  /** Thresholding, sampling or an "(other)" row in a report */
  warnings: string[];
}

const API = "https://analyticsdata.googleapis.com/v1beta";
const SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const PAGE_SIZE = 100_000;
const NOT_SET = new Set(["(not set)", "(other)", ""]);

// Events GA4 records by itself; trackr counts pageviews and engagement on its own and
// only custom events as events.
const AUTOMATIC_EVENTS = new Set([
  "page_view",
  "session_start",
  "first_visit",
  "user_engagement",
]);

const OS_NAMES: Record<string, string> = {
  Macintosh: "macOS",
  "Chrome OS": "ChromeOS",
};

interface Report {
  dimensions: string[];
  metrics: string[];
  /** daily_stats rows of one report row; values are [dimension values…, metric values…] */
  map: (dims: string[], m: number[]) => Omit<ImportRow, "day"> | null;
}

const REPORTS: Record<string, Report> = {
  total: {
    dimensions: [],
    metrics: [
      "totalUsers",
      "sessions",
      "screenPageViews",
      "engagedSessions",
      "userEngagementDuration",
    ],
    map: (_, [users, sessions, views, engaged, seconds]) => ({
      dimension: "total",
      value: "",
      visitors: users,
      sessions,
      pageviews: views,
      bounces: sessions - engaged,
      duration_sum: seconds,
      duration_count: sessions,
    }),
  },
  page: {
    dimensions: ["pagePathPlusQueryString"],
    metrics: ["totalUsers", "screenPageViews", "userEngagementDuration"],
    map: ([path], [users, views, seconds]) =>
      views > 0 && !NOT_SET.has(path)
        ? {
            dimension: "page",
            value: path,
            visitors: users,
            pageviews: views,
            duration_sum: seconds,
            duration_count: views,
          }
        : null,
  },
  referrer: {
    dimensions: ["pageReferrer"],
    metrics: ["totalUsers", "screenPageViews"],
    map: ([url], [users, views]) =>
      views > 0
        ? {
            dimension: "referrer",
            value: hostOf(url) ?? "direct",
            visitors: users,
            pageviews: views,
          }
        : null,
  },
  country: {
    dimensions: ["countryId"],
    metrics: ["totalUsers", "screenPageViews"],
    map: ([id], [users, views]) =>
      views > 0 && !NOT_SET.has(id)
        ? { dimension: "country", value: id, visitors: users, pageviews: views }
        : null,
  },
  device: {
    dimensions: ["deviceCategory"],
    metrics: ["totalUsers", "screenPageViews"],
    map: ([device], [users, views]) =>
      views > 0
        ? {
            dimension: "device",
            value: ["desktop", "mobile", "tablet"].includes(device)
              ? device
              : "unknown",
            visitors: users,
            pageviews: views,
          }
        : null,
  },
  browser: {
    dimensions: ["browser"],
    metrics: ["totalUsers", "screenPageViews"],
    map: ([browser], [users, views]) =>
      views > 0
        ? {
            dimension: "browser",
            value: NOT_SET.has(browser) ? "Other" : browser,
            visitors: users,
            pageviews: views,
          }
        : null,
  },
  os: {
    dimensions: ["operatingSystem"],
    metrics: ["totalUsers", "screenPageViews"],
    map: ([os], [users, views]) =>
      views > 0
        ? {
            dimension: "os",
            value: NOT_SET.has(os) ? "Other" : (OS_NAMES[os] ?? os),
            visitors: users,
            pageviews: views,
          }
        : null,
  },
  utm: {
    dimensions: [
      "sessionManualSource",
      "sessionManualMedium",
      "sessionManualCampaignName",
    ],
    metrics: ["totalUsers", "screenPageViews"],
    map: ([source, medium, campaign], [users, views]) =>
      views > 0 && !NOT_SET.has(source)
        ? {
            dimension: "utm",
            value: [source, medium, campaign]
              .map((v) => (NOT_SET.has(v) ? "" : v))
              .join("\t"),
            visitors: users,
            pageviews: views,
          }
        : null,
  },
  channel: {
    dimensions: ["sessionDefaultChannelGroup"],
    metrics: ["totalUsers", "sessions", "engagedSessions"],
    map: ([channel], [users, sessions, engaged]) =>
      sessions > 0
        ? {
            dimension: "channel",
            value: NOT_SET.has(channel) ? "Unassigned" : channel,
            visitors: users,
            sessions,
            bounces: sessions - engaged,
          }
        : null,
  },
  event: {
    dimensions: ["eventName"],
    metrics: ["totalUsers", "eventCount"],
    map: ([name], [users, count]) =>
      AUTOMATIC_EVENTS.has(name) || NOT_SET.has(name)
        ? null
        : { dimension: "event", value: name, visitors: users, events: count },
  },
};

/** Fetches the daily totals of a GA4 property and maps them to daily_stats rows. */
export async function fetchGa4Daily(
  options: Ga4ImportOptions,
): Promise<Ga4ImportResult> {
  const fetchFn = options.fetch ?? fetch;
  const token = await accessToken(options.key, fetchFn);
  const warnings: string[] = [];
  // Rows of one day and dimension value can repeat (referrer hosts, mapped names): summed
  const merged = new Map<string, ImportRow>();
  for (const [name, report] of Object.entries(REPORTS)) {
    for await (const { dims, metrics } of runReport(
      options,
      report,
      token,
      fetchFn,
      (w) => warnings.push(`${name}: ${w}`),
    )) {
      const row = report.map(dims.slice(1), metrics);
      if (!row) continue;
      const day = `${dims[0].slice(0, 4)}-${dims[0].slice(4, 6)}-${dims[0].slice(6, 8)}`;
      const key = `${day}\n${row.dimension}\n${row.value}`;
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, { day, ...row });
        continue;
      }
      for (const k of COUNTS) {
        if (row[k] !== undefined) existing[k] = (existing[k] ?? 0) + row[k];
      }
    }
  }
  const rows = [...merged.values()];
  // The day's custom events, from the event report
  const totals = new Map(
    rows.filter((r) => r.dimension === "total").map((r) => [r.day, r]),
  );
  for (const r of rows) {
    const total = totals.get(r.day);
    if (r.dimension === "event" && total) {
      total.events = (total.events ?? 0) + (r.events ?? 0);
    }
  }
  return { rows, warnings };
}

const COUNTS = [
  "visitors",
  "sessions",
  "pageviews",
  "bounces",
  "events",
  "duration_sum",
  "duration_count",
] as const;

/** Rows of one report with `date` as first dimension, page by page. */
async function* runReport(
  { property, from, to }: Ga4ImportOptions,
  report: Report,
  token: string,
  fetchFn: typeof fetch,
  warn: (message: string) => void,
): AsyncGenerator<{ dims: string[]; metrics: number[] }> {
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const res = await fetchFn(
      `${API}/properties/${encodeURIComponent(property)}:runReport`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          dateRanges: [{ startDate: from, endDate: to }],
          dimensions: ["date", ...report.dimensions].map((name) => ({ name })),
          metrics: report.metrics.map((name) => ({ name })),
          limit: PAGE_SIZE,
          offset,
        }),
      },
    );
    if (!res.ok) {
      throw new Error(`GA4 Data API: ${res.status} ${await errorMessage(res)}`);
    }
    const data = (await res.json()) as {
      rows?: {
        dimensionValues: { value: string }[];
        metricValues: { value: string }[];
      }[];
      rowCount?: number;
      metadata?: {
        subjectToThresholding?: boolean;
        dataLossFromOtherRow?: boolean;
        samplingMetadatas?: unknown[];
      };
    };
    if (offset === 0) {
      if (data.metadata?.subjectToThresholding)
        warn("small numbers withheld (thresholding)");
      if (data.metadata?.dataLossFromOtherRow)
        warn('rare values grouped as "(other)"');
      if (data.metadata?.samplingMetadatas?.length) warn("sampled");
    }
    for (const row of data.rows ?? []) {
      yield {
        dims: row.dimensionValues.map((v) => v.value),
        metrics: row.metricValues.map((v) => Math.round(Number(v.value))),
      };
    }
    if (offset + PAGE_SIZE >= (data.rowCount ?? 0)) return;
  }
}

/** Exchanges a JWT signed with the service account's key for an access token. */
async function accessToken(
  key: ServiceAccountKey,
  fetchFn: typeof fetch,
): Promise<string> {
  const tokenUri = key.token_uri ?? "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: key.private_key_id };
  const claims = {
    iss: key.client_email,
    scope: SCOPE,
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signingKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(key.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    signingKey,
    new TextEncoder().encode(unsigned),
  );
  const res = await fetchFn(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${base64url(new Uint8Array(signature))}`,
    }),
  });
  if (!res.ok) {
    throw new Error(`Google sign-in: ${res.status} ${await errorMessage(res)}`);
  }
  return ((await res.json()) as { access_token: string }).access_token;
}

async function errorMessage(res: Response): Promise<string> {
  const text = await res.text();
  try {
    // Token errors: { error, error_description }; Data API errors: { error: { message } }
    const { error, error_description } = JSON.parse(text);
    return (
      (typeof error === "string"
        ? (error_description ?? error)
        : error?.message) ?? text
    );
  } catch {
    return text;
  }
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----[^-]+-----|\s/g, "");
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0)).buffer;
}

function base64url(input: string | Uint8Array): string {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
