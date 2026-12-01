import type { CampaignCost } from "@casoon/trackr-store";
import { Hono } from "hono";
import type { AppEnv } from "../db";

/**
 * Advertising costs of a site (admin area, `/api/admin/sites/:id/costs`): entered per day
 * and campaign as JSON or CSV, shown in the e-commerce report as cost, ROAS and cost per
 * order of the campaign with the same UTM parameters (lower case).
 */
export const costsAdmin = new Hono<AppEnv>();

const MAX_ROWS = 400;
const COLUMNS = ["day", "source", "medium", "campaign", "currency", "cost"];

/** One CSV line into fields separated by `sep`; `"` quotes (a doubled `""` is a quote). */
function fields(line: string, sep = ","): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      out.push(field);
      field = "";
    } else field += ch;
  }
  out.push(field);
  return out.map((f) => f.trim());
}

/** The separator of a CSV from its header: `;` if the header has no comma. */
function separator(csv: string): string {
  const header = csv.split(/\r?\n/, 1)[0] ?? "";
  return header.includes(";") && !header.includes(",") ? ";" : ",";
}

/** Rows of a CSV with the header `day,source,medium,campaign,currency,cost` (any order). */
export function parseCostsCsv(csv: string): unknown[] {
  const sep = separator(csv);
  const lines = csv.split(/\r?\n/).filter((l) => l.trim());
  const header = fields(lines[0] ?? "", sep).map((h) => h.toLowerCase());
  return lines.slice(1).map((line) => {
    const values = fields(line, sep);
    return Object.fromEntries(
      header.map((h, i) => [h, h === "cost" ? Number(values[i]) : values[i]]),
    );
  });
}

function validRow(row: unknown): CampaignCost | string {
  const r = (row ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) =>
    typeof v === "string" && v.length <= max ? v.trim() : null;
  const day = text(r.day, 10);
  if (
    !day ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    Number.isNaN(Date.parse(day))
  ) {
    return `day must be YYYY-MM-DD: ${JSON.stringify(r.day)}`;
  }
  const source = text(r.source, 200);
  if (!source) return `source is required (day ${day})`;
  const medium = r.medium === undefined ? "" : text(r.medium, 200);
  const campaign = r.campaign === undefined ? "" : text(r.campaign, 200);
  if (medium === null || campaign === null)
    return `medium or campaign too long (day ${day})`;
  const currency = text(r.currency, 3);
  if (!currency || !/^[A-Za-z]{3}$/.test(currency)) {
    return `currency must be a 3-letter code (day ${day})`;
  }
  const cost = r.cost;
  if (
    typeof cost !== "number" ||
    !Number.isFinite(cost) ||
    cost < 0 ||
    cost > 1e9
  ) {
    return `cost must be a number from 0 (day ${day})`;
  }
  return { day, source, medium, campaign, currency, cost };
}

costsAdmin.post("/", async (c) => {
  const site = await c.var.store.getSite(c.req.param("id") ?? "");
  if (!site) return c.json({ error: "Not found" }, 404);
  let rows: unknown;
  if ((c.req.header("Content-Type") ?? "").includes("text/csv")) {
    const csv = await c.req.text();
    const header = fields(csv.split(/\r?\n/, 1)[0] ?? "", separator(csv)).map(
      (h) => h.toLowerCase(),
    );
    const missing = ["day", "source", "currency", "cost"].filter(
      (h) => !header.includes(h),
    );
    if (missing.length > 0) {
      return c.json(
        { error: `CSV header needs: ${COLUMNS.join(",")}`, details: missing },
        400,
      );
    }
    rows = parseCostsCsv(csv);
  } else {
    rows = ((await c.req.json().catch(() => null)) as { rows?: unknown } | null)
      ?.rows;
  }
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_ROWS) {
    return c.json({ error: `Send 1 to ${MAX_ROWS} rows` }, 400);
  }
  const valid: CampaignCost[] = [];
  const errors: string[] = [];
  for (const row of rows) {
    const checked = validRow(row);
    if (typeof checked === "string") errors.push(checked);
    else valid.push(checked);
  }
  if (errors.length > 0) {
    return c.json({ error: "Invalid rows", details: errors.slice(0, 10) }, 400);
  }
  await c.var.store.setCosts(site.id, valid);
  return c.json({ saved: valid.length });
});

/** Deletes the entries of the days `from` to `to` (YYYY-MM-DD). */
costsAdmin.delete("/", async (c) => {
  const site = await c.var.store.getSite(c.req.param("id") ?? "");
  if (!site) return c.json({ error: "Not found" }, 404);
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const from = c.req.query("from") ?? "";
  const to = c.req.query("to") ?? "";
  if (!day.test(from) || !day.test(to) || from > to) {
    return c.json({ error: "from and to must be days, YYYY-MM-DD" }, 400);
  }
  return c.json({ deleted: await c.var.store.deleteCosts(site.id, from, to) });
});
