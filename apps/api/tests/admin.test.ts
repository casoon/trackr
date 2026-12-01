import { describe, expect, it } from "vitest";
import app from "../src/index";
import {
  createUser,
  DEMO_SITE_ID,
  demoEnv,
  get,
  getTestDb,
  login,
  ORIGIN,
  session,
} from "./setup";

function send(
  method: string,
  path: string,
  cookie: string,
  body?: unknown,
  origin = ORIGIN,
) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: origin,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    demoEnv(),
  );
}

describe("Admin area", () => {
  it("is hidden from viewers and anonymous requests", async () => {
    await createUser("viewer@example.com", "viewer");
    const viewer = await session("viewer@example.com");
    expect((await get("/admin/sites", viewer)).status).toBe(404);
    expect((await get("/admin/users")).status).toBe(404);
    expect(
      (
        await send("POST", "/admin/sites", viewer, {
          name: "X",
          domain: "x.example",
        })
      ).status,
    ).toBe(404);
  });

  it("applies and validates site rule presets and exposes the funnels report", async () => {
    await createUser("rules-admin@example.com", "admin");
    const cookie = await session("rules-admin@example.com");
    const created = await send("POST", "/admin/sites", cookie, {
      name: "Appointments",
      domain: "booking.example.com",
      preset: "local-shop-booking",
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const path = `/admin/sites/${id}/rules`;
    const rules = await (await get(path, cookie)).json();
    expect(rules.funnels[0]).toMatchObject({ id: "booking" });
    expect(
      (
        await send("PATCH", path, cookie, {
          ...rules,
          funnels: [{ ...rules.funnels[0], steps: [] }],
        })
      ).status,
    ).toBe(400);
    expect(
      (await send("PATCH", path, cookie, rules, "https://external.example"))
        .status,
    ).toBe(403);
    const changed = await send("PATCH", path, cookie, {
      ...rules,
      source_overrides: [{ label: "Code hosting", sources: ["github.com"] }],
      funnels: [
        ...rules.funnels,
        {
          id: "mixed",
          name: "Page to purchase",
          steps: [
            { label: "Appointment", type: "pageview", match: ["/termine*"] },
            { label: "Purchase", type: "ecommerce", match: ["purchase"] },
          ],
        },
      ],
    });
    expect(changed.status).toBe(200);
    const visitor = "Mozilla/5.0 Chrome/120";
    const at = Date.now();
    for (const [index, name] of [
      undefined,
      "booking_slot_select",
      "booking_confirm",
    ].entries()) {
      const res = await app.fetch(
        new Request(`${ORIGIN}/collect`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://booking.example.com",
            "User-Agent": visitor,
          },
          body: JSON.stringify({
            siteId: id,
            type: name ? "event" : "pageview",
            url: "/termine/",
            name,
            utm: { source: "github.com" },
            ts: at + index,
          }),
        }),
        demoEnv(),
      );
      expect(res.status).toBe(200);
    }
    const purchase = await app.fetch(
      new Request(`${ORIGIN}/ecommerce/track`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://booking.example.com",
          "User-Agent": visitor,
        },
        body: JSON.stringify({
          siteId: id,
          event_type: "purchase",
          ts: at + 3,
        }),
      }),
      demoEnv(),
    );
    expect(purchase.status).toBe(200);
    const funnelsUrl = `/funnels/${id}?from=${at}&to=${at + 1000}`;
    expect((await get(funnelsUrl)).status).toBe(404);
    const funnels = await (await get(funnelsUrl, cookie)).json();
    expect(
      funnels[0].steps.map((step: { sessions: number }) => step.sessions),
    ).toEqual([1, 1, 1]);
    expect(
      funnels[1].steps.map((step: { sessions: number }) => step.sessions),
    ).toEqual([1, 1]);
    expect(funnels[2].id).toBe("shop");
    const stats = await (
      await get(`/stats/${id}?from=${at}&to=${at + 1000}`, cookie)
    ).json();
    expect(stats.detailed_sources[0]).toMatchObject({
      source: "Code hosting",
      sessions: 1,
    });
    const intent = await (
      await get(`/intent/${id}?from=${at}&to=${at + 1000}`, cookie)
    ).json();
    expect(intent.overview).toMatchObject({
      interest_score: 100,
      key_events: 2,
    });
    expect(
      (await send("PATCH", path, cookie, { preset: "minimal" })).status,
    ).toBe(200);
    const after = await (await get(funnelsUrl, cookie)).json();
    expect(after.map((funnel: { id: string }) => funnel.id)).toEqual(["shop"]);
  });

  it("refuses changes from another origin", async () => {
    await createUser("admin@example.com", "admin");
    const cookie = await session("admin@example.com");
    const res = await send(
      "POST",
      "/admin/sites",
      cookie,
      { name: "X", domain: "x.example" },
      "https://evil.com",
    );
    expect(res.status).toBe(403);
  });

  it("creates a site that accepts events and forwarded events", async () => {
    await createUser("admin@example.com", "admin");
    const cookie = await session("admin@example.com");

    expect(
      (
        await send("POST", "/admin/sites", cookie, {
          name: "Shop",
          domain: "nope",
        })
      ).status,
    ).toBe(400);
    const created = await send("POST", "/admin/sites", cookie, {
      name: "Shop",
      domain: "https://Shop.Example/path",
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(
      (
        await send("POST", `/admin/sites/${id}/domains`, cookie, {
          domain: "shop.example.org",
        })
      ).status,
    ).toBe(204);
    const secretRes = await send("POST", `/admin/sites/${id}/secrets`, cookie);
    const { secret } = (await secretRes.json()) as { secret: string };
    expect(secret).toMatch(/^trs_/);

    const sites = (await (await get("/admin/sites", cookie)).json()) as {
      id: string;
      domain: string;
      domains: string[];
      secrets: { secret_hash: string }[];
    }[];
    const site = sites.find((s) => s.id === id);
    expect(site).toMatchObject({
      domain: "shop.example",
      domains: ["shop.example.org"],
    });
    expect(site?.secrets).toHaveLength(1);
    expect(site?.secrets[0].secret_hash).not.toContain(secret);

    // The forwarding secret works at /collect
    const forwarded = await app.fetch(
      new Request(`${ORIGIN}/collect`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({
          siteId: id,
          type: "pageview",
          url: "/",
          ts: Date.now(),
          client: { ip: "203.0.113.7", ua: "Mozilla/5.0 Chrome/120" },
        }),
      }),
      demoEnv(),
    );
    expect(forwarded.status).toBe(200);

    expect((await send("DELETE", `/admin/sites/${id}`, cookie)).status).toBe(
      204,
    );
    const { results } = await getTestDb()
      .prepare("SELECT id FROM events WHERE site_id = ?")
      .bind(id)
      .all();
    expect(results).toEqual([]);
  });

  it("creates an account whose password works once shown", async () => {
    const adminId = await createUser("admin@example.com", "admin");
    const cookie = await session("admin@example.com");

    const created = await send("POST", "/admin/users", cookie, {
      email: "customer@example.com",
      role: "viewer",
    });
    expect(created.status).toBe(201);
    const { id, password } = (await created.json()) as {
      id: string;
      password: string;
    };
    expect((await login("customer@example.com", password)).status).toBe(200);
    expect(
      (
        await send("POST", "/admin/users", cookie, {
          email: "customer@example.com",
          role: "viewer",
        })
      ).status,
    ).toBe(409);

    // Reset: the old password stops working
    const reset = await send("PATCH", `/admin/users/${id}`, cookie, {
      reset_password: true,
    });
    const { password: next } = (await reset.json()) as { password: string };
    expect((await login("customer@example.com", password)).status).toBe(401);
    expect((await login("customer@example.com", next)).status).toBe(200);

    // An admin cannot lock themselves out
    expect(
      (
        await send("PATCH", `/admin/users/${adminId}`, cookie, {
          role: "viewer",
        })
      ).status,
    ).toBe(400);
    expect(
      (await send("DELETE", `/admin/users/${adminId}`, cookie)).status,
    ).toBe(400);
    expect((await send("DELETE", `/admin/users/${id}`, cookie)).status).toBe(
      204,
    );
  });

  it("creates and deletes short links of a site", async () => {
    await createUser("admin@example.com", "admin");
    const cookie = await session("admin@example.com");
    const created = await send("POST", "/admin/sites", cookie, {
      name: "Shop",
      domain: "shop.example",
    });
    const { id } = (await created.json()) as { id: string };
    const links = `/admin/sites/${id}/links`;

    const named = await send("POST", links, cookie, {
      code: "spring",
      url: "https://shop.example/sale",
    });
    expect(named.status).toBe(201);
    expect(await named.json()).toEqual({ code: "spring" });
    const random = await send("POST", links, cookie, {
      url: "https://shop.example/",
    });
    const { code } = (await random.json()) as { code: string };
    expect(code).toMatch(/^[A-Za-z0-9]{7}$/);

    expect(
      (
        await send("POST", links, cookie, {
          code: "spring",
          url: "https://x.example/",
        })
      ).status,
    ).toBe(409);
    expect(
      (await send("POST", links, cookie, { url: "javascript:alert(1)" }))
        .status,
    ).toBe(400);
    expect(
      (
        await send("POST", links, cookie, {
          code: "a b",
          url: "https://x.example/",
        })
      ).status,
    ).toBe(400);

    const redirect = await get("/l/spring");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe("https://shop.example/sale");
    const sites = (await (await get("/admin/sites", cookie)).json()) as {
      id: string;
      links: { code: string; clicks: number }[];
    }[];
    const list = sites.find((s) => s.id === id)?.links ?? [];
    expect(list).toHaveLength(2);
    expect(list.find((l) => l.code === "spring")?.clicks).toBe(1);

    expect((await send("DELETE", `${links}/spring`, cookie)).status).toBe(204);
    expect((await get("/l/spring")).status).toBe(404);
  });

  it("enters advertising costs as JSON or CSV and reports ROAS per campaign", async () => {
    await createUser("costs-admin@example.com", "admin");
    await createUser("costs-viewer@example.com", "viewer");
    const admin = await session("costs-admin@example.com");
    const viewer = await session("costs-viewer@example.com");
    const path = `/admin/sites/${DEMO_SITE_ID}/costs`;

    expect((await send("POST", path, viewer, { rows: [] })).status).toBe(404);
    // Rejected rows are listed and nothing is saved
    const bad = await send("POST", path, admin, {
      rows: [{ day: "2026-13-40", source: "", currency: "EURO", cost: -1 }],
    });
    expect(bad.status).toBe(400);

    const json = await send("POST", path, admin, {
      rows: [
        {
          day: "2026-10-01",
          source: "Newsletter",
          medium: "Email",
          campaign: "Oct",
          currency: "eur",
          cost: 12.5,
        },
      ],
    });
    expect(await json.json()).toEqual({ saved: 1 });

    const csv = await app.fetch(
      new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { "Content-Type": "text/csv", Cookie: admin, Origin: ORIGIN },
        body: 'day;source;medium;campaign;currency;cost\n2026-10-02;"ads";cpc;"spring, sale";EUR;30\n',
      }),
      demoEnv(),
    );
    expect(await csv.json()).toEqual({ saved: 1 });

    const report = await (
      await get(
        `/ecommerce/${DEMO_SITE_ID}?from=${Date.UTC(2026, 9, 1)}&to=${Date.UTC(2026, 9, 3)}`,
        admin,
      )
    ).json();
    expect(report.costs).toMatchObject({ currency: "EUR", total: 42.5 });
    expect(report.campaigns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "newsletter",
          campaign: "oct",
          cost: 12.5,
        }),
        expect.objectContaining({
          source: "ads",
          campaign: "spring, sale",
          cost: 30,
        }),
      ]),
    );

    const removed = await send(
      "DELETE",
      `${path}?from=2026-10-01&to=2026-10-01`,
      admin,
    );
    expect(await removed.json()).toEqual({ deleted: 1 });
  });
});
