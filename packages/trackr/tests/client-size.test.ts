import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

describe("client script", () => {
  it("stays below 1 KB gzipped (run the build first)", () => {
    const script = readFileSync(new URL("../script.js", import.meta.url));
    expect(gzipSync(script).length).toBeLessThan(1024);
  });
});
