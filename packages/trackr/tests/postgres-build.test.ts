import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

// Plain Node, since Vitest would resolve the import of "pg" itself
it("the built adapter loads pg for a connection URL (run the build first)", () => {
  const dist = new URL("../dist/storage/postgres.js", import.meta.url).href;
  const script = `
    import { postgres } from ${JSON.stringify(dist)};
    const storage = postgres("postgres://trackr@127.0.0.1:1/trackr");
    await storage
      .save({ type: "pageview", url: "/", ts: Date.now() })
      .catch((error) => console.log(error.code ?? error.message));
  `;
  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { encoding: "utf8" },
  );
  expect(output.trim()).toBe("ECONNREFUSED");
});
