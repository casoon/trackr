import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("the README's setup runs every migration in order", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const files = readdirSync(new URL("../migrations", import.meta.url)).sort();
  const commands = [...readme.matchAll(/psql "\$DATABASE_URL" -f (\S+)/g)];
  expect(commands.map((m) => m[1])).toEqual(files);
});
