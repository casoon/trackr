import { describe, expect, it } from "vitest";
import app from "../src/index";
import {
  createDemoSite,
  createOtherSite,
  DEMO_SITE_ID,
  demoEnv,
  getTestDb,
} from "./setup";

function request(method: string, path: string, body?: unknown) {
  return app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    demoEnv(),
  );
}

describe("Read-only demo API", () => {
  it.each([
    ["GET", "/sites"],
    ["POST", "/sites"],
    ["DELETE", `/sites/${DEMO_SITE_ID}`],
    ["GET", `/export/${DEMO_SITE_ID}`],
    ["POST", "/links"],
    ["DELETE", "/links/demo1"],
  ])("%s %s does not exist", async (method, path) => {
    await createDemoSite();
    const res = await request(
      method,
      path,
      method === "GET" || method === "DELETE" ? undefined : {},
    );
    expect(res.status).toBe(404);

    const { results: sites } = await getTestDb()
      .prepare("SELECT id FROM sites")
      .all();
    expect(sites.length).toBe(1);
  });

  it.each(["/stats", "/behavior", "/ecommerce", "/links"])(
    "GET %s/:siteId returns 404 for sites other than the demo site",
    async (base) => {
      const other = await createOtherSite();
      const res = await request("GET", `${base}/${other.id}`);
      expect(res.status).toBe(404);
    },
  );

  it.each(["/stats", "/behavior"])(
    "GET %s/:siteId answers for the demo site",
    async (base) => {
      await createDemoSite();
      const res = await request("GET", `${base}/${DEMO_SITE_ID}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
    },
  );
});
