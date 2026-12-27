import { describe, expect, it } from "vitest";
import { bindingsFromEnv, gpcMode } from "../src/db";

describe("settings of the Node server", () => {
  it.each([
    ["drop", "drop"],
    ["off", false],
    ["count", "count"],
    [undefined, "count"],
  ])("TRACKR_GPC=%s reaches the handlers", (value, mode) => {
    expect(gpcMode(bindingsFromEnv({ TRACKR_GPC: value }))).toBe(mode);
  });

  it("treats an empty DEMO_SITE_ID as none", () => {
    expect(bindingsFromEnv({ DEMO_SITE_ID: "" }).DEMO_SITE_ID).toBeUndefined();
  });
});
