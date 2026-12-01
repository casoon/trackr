import { d1Store } from "@casoon/trackr-store/d1";
import { afterEach, describe, expect, it, vi } from "vitest";
import app, { runMaintenance } from "../src/index";
import {
  fetchGscDay,
  latestGscDay,
  queryClassifier,
  shiftDay,
} from "../src/search-console";
import {
  createUser,
  DEMO_SITE_ID,
  demoEnv,
  getTestDb,
  ORIGIN,
  session,
} from "./setup";

const SECRET = btoa("a".repeat(32));
const PROPERTY = "sc-domain:casoon.de";

async function serviceAccount() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const encoded = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  const der = btoa(Array.from(encoded, (n) => String.fromCharCode(n)).join(""));
  return {
    client_email: "trackr@test-project.iam.gserviceaccount.com",
    private_key: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----`,
    token_uri: "https://should-not-be-called.invalid/token",
  };
}

function send(path: string, cookie = "", method = "GET", body?: unknown) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        Cookie: cookie,
        Origin: ORIGIN,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...demoEnv(), GSC_ENCRYPTION_KEY: SECRET },
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("Search Console", () => {
  it("encrypts per-site settings, resumes bounded backfill and serves scoped SEO reports", async () => {
    await createUser("gsc-admin@example.com", "admin");
    const admin = await session("gsc-admin@example.com");
    await createUser("gsc-viewer@example.com", "viewer", [DEMO_SITE_ID]);
    const viewer = await session("gsc-viewer@example.com");
    await createUser("gsc-other@example.com", "viewer");
    const other = await session("gsc-other@example.com");

    const current = latestGscDay(Date.now());
    const start = shiftDay(current, -7);
    const settings = `/admin/sites/${DEMO_SITE_ID}/gsc`;
    const service_account = await serviceAccount();
    const configured = await send(settings, admin, "PATCH", {
      property_url: PROPERTY,
      start_day: start,
      service_account,
    });
    expect(configured.status).toBe(200);
    expect(await configured.json()).toMatchObject({
      property_url: PROPERTY,
      start_day: start,
      last_synced_day: null,
    });
    const visible = await (await send(settings, admin)).text();
    expect(visible).not.toMatch(
      /private_key|credentials_enc|service_account|BEGIN PRIVATE KEY/,
    );
    const stored = await getTestDb()
      .prepare("SELECT credentials_enc FROM site_gsc_config WHERE site_id = ?")
      .bind(DEMO_SITE_ID)
      .first<{ credentials_enc: string }>();
    expect(stored?.credentials_enc).toMatch(/^v1\./);
    expect(stored?.credentials_enc).not.toContain(service_account.client_email);

    const rulesPath = `/admin/sites/${DEMO_SITE_ID}/rules`;
    const originalRules = await (await send(rulesPath, admin)).json();
    expect(
      (
        await send(rulesPath, admin, "PATCH", {
          ...originalRules,
          query_types: [
            { type: "brand", terms: ["trackr"], priority: 20 },
            { type: "commercial", terms: ["webdesign"], priority: 10 },
          ],
          seo_thresholds: {
            potential_impressions: 50,
            quick_win_impressions: 115,
          },
        })
      ).status,
    ).toBe(200);

    const fetchFn = globalThis.fetch;
    let failPages = false;
    let tokens = 0;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          typeof input === "string" || input instanceof URL ? input : input.url,
        );
        if (url.origin === "https://oauth2.googleapis.com") {
          expect(url.pathname).toBe("/token");
          const jwt =
            (init?.body as URLSearchParams | undefined)
              ?.get("assertion")
              ?.split(".")[1] ?? "";
          expect(
            JSON.parse(atob(jwt.replace(/-/g, "+").replace(/_/g, "/"))),
          ).toMatchObject({
            iss: service_account.client_email,
            scope: "https://www.googleapis.com/auth/webmasters.readonly",
          });
          tokens++;
          return Response.json({ access_token: "test-token" });
        }
        if (url.origin !== "https://www.googleapis.com")
          return fetchFn(input, init);
        expect(url.pathname).toBe(
          "/webmasters/v3/sites/sc-domain%3Acasoon.de/searchAnalytics/query",
        );
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer test-token",
        );
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({
          endDate: body.startDate,
          dataState: "final",
          type: "web",
        });
        const row = (
          keys: string[],
          clicks: number,
          impressions: number,
          position: number,
        ) => ({
          keys,
          clicks,
          impressions,
          position,
        });
        if (body.dimensions[0] === "page") {
          expect(body.aggregationType).toBe("byPage");
          if (failPages)
            return new Response("private test diagnostics", { status: 500 });
          return Response.json({
            rows:
              body.startDate === current
                ? [
                    row(["https://www.casoon.de/"], 12, 140, 6),
                    row(["https://docs.casoon.de/start"], 3, 20, 9),
                  ]
                : [],
          });
        }
        expect(body.aggregationType).toBe("byProperty");
        if (body.dimensions[0] === "query") {
          expect(body.dimensions).toEqual(["query", "country", "device"]);
          return Response.json({
            rows:
              body.startDate === current
                ? [
                    row(["Trackr webdesign", "deu", "DESKTOP"], 7, 100, 6),
                    row(["Trackr webdesign", "aut", "MOBILE"], 2, 20, 12),
                    row(["webdesign Preise", "deu", "MOBILE"], 4, 70, 18),
                    row(["top query", "deu", "DESKTOP"], 3, 180, 3),
                  ]
                : [],
          });
        }
        const aggregate =
          body.startDate === current
            ? row([], 20, 300, 11)
            : body.startDate === start
              ? row([], 10, 200, 9)
              : row([], 2, 20, 5);
        return Response.json({ rows: [aggregate] });
      },
    );

    const first = await send(`${settings}/sync`, admin, "POST");
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ days: 7, status: "ok" });
    expect(await (await send(settings, admin)).json()).toMatchObject({
      last_synced_day: shiftDay(current, -1),
    });
    await runMaintenance(
      { ...demoEnv(), GSC_ENCRYPTION_KEY: SECRET },
      Date.now(),
    );
    expect(await (await send(settings, admin)).json()).toMatchObject({
      last_synced_day: current,
      sync_error: null,
    });
    expect(tokens).toBe(2);

    const path = `/seo/${DEMO_SITE_ID}?from=${current}&to=${current}`;
    expect((await send(path)).status).toBe(404);
    expect((await send(path, other)).status).toBe(404);
    const response = await send(
      `${path}&compare=previous&host=docs.casoon.de`,
      viewer,
    );
    expect(response.status).toBe(200);
    const seo = await response.json();
    expect(seo.time_zone).toBe("America/Los_Angeles");
    expect(seo.overview).toMatchObject({
      clicks: 20,
      impressions: 300,
      position: 11,
      prev: { clicks: 10, impressions: 200, position: 9 },
      delta_pct: { clicks: 100, impressions: 50 },
    });
    expect(seo.top_pages.map((row: { host: string }) => row.host)).toEqual([
      "docs.casoon.de",
    ]);
    expect(seo.top_queries[0]).toMatchObject({
      query: "Trackr webdesign",
      query_type: "brand",
      impressions: 120,
      position: 7,
    });
    expect(
      seo.seo_potential.map((row: { query: string }) => row.query),
    ).toEqual(["Trackr webdesign", "webdesign Preise"]);
    expect(seo.quick_wins.map((row: { query: string }) => row.query)).toEqual([
      "Trackr webdesign",
    ]);
    const filtered = await (
      await send(`${path}&country=AUT&device=mobile`, viewer)
    ).json();
    expect(filtered.top_queries).toMatchObject([
      { query: "Trackr webdesign", impressions: 20, position: 12 },
    ]);
    expect(filtered.overview.impressions).toBe(300);

    const direct = d1Store(getTestDb());
    const claimed = await direct.claimGsc(DEMO_SITE_ID, Date.now());
    if (!claimed) throw new Error("Sync lease was not released");
    await expect(
      direct.publishGscDay(claimed, {
        day: current,
        total: { clicks: 99, impressions: 300, position_sum: 3000 },
        queries: [],
        pages: [
          {
            page: "https://casoon.de/",
            host: "casoon.de",
            clicks: 0,
            impressions: 0,
            position_sum: Number.NaN,
          },
        ],
      }),
    ).rejects.toThrow();
    await direct.finishGsc(claimed, null);
    await direct.close();
    expect((await (await send(path, viewer)).json()).overview.clicks).toBe(20);

    failPages = true;
    const failed = await send(`${settings}/sync`, admin, "POST");
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain("private test diagnostics");
    expect(await (await send(settings, admin)).json()).toMatchObject({
      last_synced_day: current,
      sync_error: "google_unavailable",
    });
    expect((await (await send(path, viewer)).json()).overview.clicks).toBe(20);
    expect(
      (await send(settings, admin, "PATCH", { enabled: false })).status,
    ).toBe(200);
    expect((await send(`${settings}/sync`, admin, "POST")).status).toBe(404);
    expect(await (await send(settings, admin)).json()).toMatchObject({
      enabled: 0,
    });
    expect(latestGscDay(Date.parse("2026-03-09T01:00:00Z"))).toBe("2026-03-05");
  });

  it("paginates detailed reports and deduplicates overlapping Google rows", async () => {
    const offsets: number[] = [];
    const repeated = {
      keys: ["seo", "deu", "DESKTOP"],
      clicks: 1,
      impressions: 2,
      position: 8,
    };
    const stub: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.dimensions[0] !== "query") return Response.json({});
      offsets.push(body.startRow);
      return Response.json({
        rows:
          body.startRow === 0
            ? Array.from({ length: 25_000 }, () => repeated)
            : [repeated, { ...repeated, keys: ["rostock", "deu", "DESKTOP"] }],
      });
    };
    const classify = queryClassifier("casoon.de");
    const result = await fetchGscDay(
      stub,
      "token",
      PROPERTY,
      "2026-01-01",
      classify,
    );
    expect(offsets).toEqual([0, 25_000]);
    expect(result.queries).toMatchObject([
      { query: "seo", query_type: "commercial", position_sum: 16 },
      { query: "rostock", query_type: "regional", position_sum: 16 },
    ]);
    expect(classify("IMV")).toBe("other");
  });
});
