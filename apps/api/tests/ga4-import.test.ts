import { describe, expect, it } from "vitest";
import { fetchGa4Daily } from "../src/ga4-import";

// A generated key stands in for a service-account key; Google's endpoints are mocked.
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
  const der = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  const b64 = btoa(String.fromCharCode(...der));
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----\n`;
  return {
    key: {
      client_email: "import@project.iam.gserviceaccount.com",
      private_key: pem,
      private_key_id: "k1",
    },
    publicKey: pair.publicKey,
  };
}

function fromBase64url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

type ReportRow = [string[], number[]];

/** Report rows per first non-date dimension ('' for the total report). */
const REPORT_ROWS: Record<string, ReportRow[]> = {
  "": [
    [["20261001"], [10, 12, 30, 9, 600]],
    [["20261002"], [5, 5, 6, 1, 40]],
  ],
  pagePathPlusQueryString: [
    [
      ["20261001", "/"],
      [8, 20, 400],
    ],
    [
      ["20261001", "/blog"],
      [3, 10, 200],
    ],
  ],
  pageReferrer: [
    [
      ["20261001", "https://www.google.com/"],
      [4, 6],
    ],
    [
      ["20261001", "https://www.google.com/search?q=x"],
      [1, 1],
    ],
    [
      ["20261001", ""],
      [6, 23],
    ],
  ],
  countryId: [
    [
      ["20261001", "DE"],
      [9, 25],
    ],
    [
      ["20261001", "(not set)"],
      [1, 5],
    ],
  ],
  deviceCategory: [
    [
      ["20261001", "smart tv"],
      [1, 1],
    ],
  ],
  browser: [
    [
      ["20261001", "(not set)"],
      [1, 1],
    ],
  ],
  operatingSystem: [
    [
      ["20261001", "Macintosh"],
      [2, 4],
    ],
  ],
  sessionManualSource: [
    [
      ["20261001", "newsletter", "email", "(not set)"],
      [2, 3],
    ],
    [
      ["20261001", "(not set)", "(not set)", "(not set)"],
      [8, 27],
    ],
  ],
  sessionDefaultChannelGroup: [
    [
      ["20261001", "Organic Search"],
      [5, 6, 5],
    ],
  ],
  eventName: [
    [
      ["20261001", "page_view"],
      [10, 30],
    ],
    [
      ["20261001", "signup"],
      [2, 2],
    ],
  ],
};

function mockGoogle(publicKey: CryptoKey) {
  const requests: { dimensions: string[]; offset: number }[] = [];
  const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      const assertion = new URLSearchParams(String(init?.body)).get(
        "assertion",
      ) as string;
      const [header, claims, signature] = assertion.split(".");
      const valid = await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        publicKey,
        fromBase64url(signature),
        new TextEncoder().encode(`${header}.${claims}`),
      );
      const c = JSON.parse(new TextDecoder().decode(fromBase64url(claims)));
      if (
        !valid ||
        c.scope !== "https://www.googleapis.com/auth/analytics.readonly"
      ) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return Response.json({ access_token: "token-1" });
    }
    expect(url).toBe(
      "https://analyticsdata.googleapis.com/v1beta/properties/123:runReport",
    );
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer token-1",
    );
    const body = JSON.parse(String(init?.body));
    const dimensions = body.dimensions.map((d: { name: string }) => d.name);
    requests.push({ dimensions, offset: body.offset });
    const rows = REPORT_ROWS[dimensions[1] ?? ""];
    // The page report spans two pages
    const paged = dimensions[1] === "pagePathPlusQueryString";
    const slice = paged
      ? rows.slice(body.offset ? 1 : 0, body.offset ? 2 : 1)
      : rows;
    return Response.json({
      rows: slice.map(([d, m]) => ({
        dimensionValues: d.map((value) => ({ value })),
        metricValues: m.map((value) => ({ value: String(value) })),
      })),
      rowCount: paged ? 100_001 : rows.length,
      metadata:
        dimensions[1] === "countryId" ? { subjectToThresholding: true } : {},
    });
  };
  return { fetchFn: fetchFn as typeof fetch, requests };
}

describe("GA4 import", () => {
  it("maps GA4 reports to daily totals", async () => {
    const { key, publicKey } = await serviceAccount();
    const { fetchFn, requests } = mockGoogle(publicKey);
    const { rows, warnings } = await fetchGa4Daily({
      key,
      property: "123",
      from: "2026-10-01",
      to: "2026-10-02",
      fetch: fetchFn,
    });
    const day = (d: string, dimension: string) =>
      rows
        .filter((r) => r.day === d && r.dimension === dimension)
        .map(({ day: _, dimension: __, ...r }) => r);

    expect(day("2026-10-01", "total")).toEqual([
      {
        value: "",
        visitors: 10,
        sessions: 12,
        pageviews: 30,
        bounces: 3,
        events: 2,
        duration_sum: 600,
        duration_count: 12,
      },
    ]);
    expect(day("2026-10-02", "total")[0]).toMatchObject({
      visitors: 5,
      bounces: 4,
    });
    expect(day("2026-10-01", "page")).toEqual([
      {
        value: "/",
        visitors: 8,
        pageviews: 20,
        duration_sum: 400,
        duration_count: 20,
      },
      {
        value: "/blog",
        visitors: 3,
        pageviews: 10,
        duration_sum: 200,
        duration_count: 10,
      },
    ]);
    // Referrer URLs become hosts and add up; no referrer is 'direct'
    expect(day("2026-10-01", "referrer")).toEqual([
      { value: "www.google.com", visitors: 5, pageviews: 7 },
      { value: "direct", visitors: 6, pageviews: 23 },
    ]);
    expect(day("2026-10-01", "country")).toEqual([
      { value: "DE", visitors: 9, pageviews: 25 },
    ]);
    expect(day("2026-10-01", "device")[0].value).toBe("unknown");
    expect(day("2026-10-01", "browser")[0].value).toBe("Other");
    expect(day("2026-10-01", "os")[0].value).toBe("macOS");
    expect(day("2026-10-01", "utm")).toEqual([
      { value: "newsletter\temail\t", visitors: 2, pageviews: 3 },
    ]);
    expect(day("2026-10-01", "channel")).toEqual([
      { value: "Organic Search", visitors: 5, sessions: 6, bounces: 1 },
    ]);
    // Only custom events; GA4's own events are left out
    expect(day("2026-10-01", "event")).toEqual([
      { value: "signup", visitors: 2, events: 2 },
    ]);

    expect(warnings).toEqual([
      "country: small numbers withheld (thresholding)",
    ]);
    expect(
      requests.filter((r) => r.dimensions[1] === "pagePathPlusQueryString"),
    ).toEqual([
      { dimensions: ["date", "pagePathPlusQueryString"], offset: 0 },
      { dimensions: ["date", "pagePathPlusQueryString"], offset: 100_000 },
    ]);
  });

  it("reports a refused sign-in", async () => {
    const { key } = await serviceAccount();
    const other = await serviceAccount();
    const { fetchFn } = mockGoogle(other.publicKey);
    await expect(
      fetchGa4Daily({
        key,
        property: "123",
        from: "2026-10-01",
        to: "2026-10-02",
        fetch: fetchFn,
      }),
    ).rejects.toThrow("Google sign-in: 400 invalid_grant");
  });
});
