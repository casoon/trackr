import { describe, expect, it } from "vitest";
import { validateEvent } from "../src/server/validate.js";

const now = Date.now();
const engagement = (props: unknown) => ({
  type: "engagement",
  url: "/",
  ts: now,
  props,
});

describe("engagement events", () => {
  it("accepts whole seconds from 1 to 1800", () => {
    expect(validateEvent(engagement({ seconds: 1 }), { now })).toEqual([]);
    expect(validateEvent(engagement({ seconds: 1800 }), { now })).toEqual([]);
  });

  it.each([
    undefined,
    {},
    { seconds: 0 },
    { seconds: 1801 },
    { seconds: 2.5 },
    { seconds: "9" },
  ])("refuses props %o", (props) => {
    expect(validateEvent(engagement(props), { now })).toContainEqual(
      expect.objectContaining({ field: "props.seconds" }),
    );
  });
});
