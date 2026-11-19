import { describe, expect, it } from "vitest";
import app from "../src/index";
import { createDemoSite, createOtherSite, demoEnv, getTestDb } from "./setup";

async function createLink(siteId: string, code: string, url: string) {
  await getTestDb()
    .prepare("INSERT INTO links (code, site_id, url) VALUES (?, ?, ?)")
    .bind(code, siteId, url)
    .run();
}

describe("Links", () => {
  it("GET /links/:siteId returns links of the demo site", async () => {
    const site = await createDemoSite();
    await createLink(site.id, "demo1", "https://trackr.casoon.de/");

    const res = await app.fetch(
      new Request(`http://localhost/links/${site.id}`),
      demoEnv(),
    );
    expect(res.status).toBe(200);
    const links = await res.json();
    expect(links.length).toBe(1);
  });

  it("GET /links/:siteId returns 404 for other sites", async () => {
    const other = await createOtherSite();
    const res = await app.fetch(
      new Request(`http://localhost/links/${other.id}`),
      demoEnv(),
    );
    expect(res.status).toBe(404);
  });

  it("GET /l/:code redirects to the target URL", async () => {
    const site = await createDemoSite();
    await createLink(site.id, "demo2", "https://trackr.casoon.de/target");

    const res = await app.fetch(
      new Request("http://localhost/l/demo2"),
      demoEnv(),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://trackr.casoon.de/target");
  });

  it("GET /l/:code redirects links of every site", async () => {
    const other = await createOtherSite();
    await createLink(other.id, "other1", "https://other.example.com/");

    const res = await app.fetch(
      new Request("http://localhost/l/other1"),
      demoEnv(),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://other.example.com/");
  });

  it("GET /l/:code returns 404 for unknown code", async () => {
    const res = await app.fetch(
      new Request("http://localhost/l/nonexistent"),
      demoEnv(),
    );
    expect(res.status).toBe(404);
  });
});
