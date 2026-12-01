import type { ChartSpec } from "@trackr/shared/charts";
import {
  type Cell,
  type Format,
  type Note,
  sourceLabel,
  type Table,
} from "@trackr/shared/dashboard";

const priority = { high: "Hoch", medium: "Mittel", low: "Niedrig" };
const escapeMarkdown = (value: string | number) =>
  String(value)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_{}[\]<>&|#!~]/g, "\\$&");

function value(cell: Cell, format?: Format, currency?: string) {
  if (cell === null) return "—";
  if (typeof cell === "string") return escapeMarkdown(cell);
  if (format === "seconds") return `${escapeMarkdown(cell)} s`;
  if (format === "percent") return `${escapeMarkdown(cell)} %`;
  if (format === "currency")
    return `${escapeMarkdown(cell)} ${escapeMarkdown(currency ?? "")}`.trimEnd();
  return escapeMarkdown(cell);
}

function matrix(columns: string[], rows: Cell[][]): string {
  if (!rows.length) return "Keine Daten für diese Auswahl.";
  const line = (cells: Cell[]) =>
    `| ${cells.map((cell) => cell ?? "—").join(" | ")} |`;
  return [
    line(columns.map(escapeMarkdown)),
    line(columns.map(() => "---")),
    ...rows.map(line),
  ].join("\n");
}

function chartData(spec: ChartSpec) {
  type LabelValue = { label: string; value: number };
  type Pane = {
    label?: string;
    layers: {
      name?: string;
      points?: { time: string; value: number | null }[];
    }[];
  };
  const rows = (columns: string[], data: Cell[][]) =>
    matrix(
      columns,
      data.map((row) => row.map((cell) => value(cell))),
    );
  switch (spec.type) {
    case "time": {
      const layers = (spec.panes as Pane[]).flatMap((pane) =>
        pane.layers.filter((layer) => layer.points?.length),
      );
      const days = new Map<string, Cell[]>();
      for (const [index, layer] of layers.entries()) {
        for (const point of layer.points ?? []) {
          if (point.value === null) continue;
          const series =
            days.get(point.time) ?? Array<Cell>(layers.length).fill(null);
          series[index] = point.value;
          days.set(point.time, series);
        }
      }
      return rows(
        ["Tag", ...layers.map(({ name }) => name ?? "Wert")],
        [...days]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([day, series]) => [day, ...series]),
      );
    }
    case "bar":
      return rows(
        ["Kategorie", "Wert"],
        (spec.data as LabelValue[]).map(({ label, value }) => [label, value]),
      );
    case "waffle": {
      const { parts, total } = spec.waffle as {
        parts: LabelValue[];
        total: number;
      };
      return rows(
        ["Kategorie", "Aufrufe"],
        [...parts.map(({ label, value }) => [label, value]), ["Gesamt", total]],
      );
    }
    case "funnel":
      return rows(
        ["Schritt", "Sitzungen"],
        (spec.funnel as { stages: LabelValue[] }).stages.map(
          ({ label, value }) => [label, value],
        ),
      );
    case "sankey":
      return rows(
        ["Von", "Nach", "Wechsel"],
        (
          spec.sankey as {
            links: { from: string; to: string; value: number }[];
          }
        ).links.map(({ from, to, value }) => [from, to, value]),
      );
    case "calendar":
      return rows(
        ["Tag", "Treffer"],
        (spec.calendar as { days: { date: string; value: number }[] }).days.map(
          ({ date, value }) => [date, value],
        ),
      );
    default:
      return "";
  }
}

interface ReportMarkdown {
  site: string;
  title: string;
  from: string;
  to: string;
  comparison?: { from: string; to: string };
  filters: { host?: string; group?: string; source?: string };
  primary: {
    label: string;
    value: Cell;
    format?: Format;
    currency?: string;
    delta?: number | null;
  }[];
  secondary: ReportMarkdown["primary"];
  blocks: (
    | Table
    | Note
    | { kind: "chart"; title: string; note?: string; spec: ChartSpec }
  )[];
}

export function dashboardMarkdown(report: ReportMarkdown) {
  const sections = [
    `# ${escapeMarkdown(report.title)} · ${escapeMarkdown(report.site)}`,
  ];
  const meta = [`Zeitraum (UTC)  ${report.from} – ${report.to}`];
  if (report.comparison)
    meta.push(`Vergleich  ${report.comparison.from} – ${report.comparison.to}`);
  const { host, group, source } = report.filters;
  if (host) meta.push(`Einstiegshost  ${escapeMarkdown(host)}`);
  if (group) meta.push(`Einstiegsgruppe  ${escapeMarkdown(group)}`);
  if (source)
    meta.push(`Besucherquelle  ${escapeMarkdown(sourceLabel(source))}`);
  sections.push(meta.map((line) => `- ${line}`).join("\n"));
  const metrics = [...report.primary, ...report.secondary];
  if (metrics.length) {
    sections.push(
      "## Kennzahlen",
      matrix(
        ["Kennzahl", "Wert", "Veränderung"],
        metrics.map((metric) => [
          escapeMarkdown(metric.label),
          value(metric.value, metric.format, metric.currency),
          metric.delta == null ? null : value(metric.delta, "percent"),
        ]),
      ),
    );
  }
  for (const block of report.blocks) {
    sections.push(`## ${escapeMarkdown(block.title)}`);
    if (block.kind === "note") {
      if (block.recommendation)
        sections.push(
          `**Priorität** ${priority[block.recommendation.priority]}`,
        );
      sections.push(escapeMarkdown(block.text));
      if (block.recommendation)
        sections.push(
          `**Empfehlung** ${escapeMarkdown(block.recommendation.action)}`,
        );
    } else {
      if (block.note) sections.push(escapeMarkdown(block.note));
      if (block.kind === "chart") sections.push(chartData(block.spec));
      else
        sections.push(
          matrix(
            block.columns.map(({ label }) => label),
            block.rows.map(({ cells, delta }) =>
              cells.map((cell, i) => {
                const label = value(
                  cell,
                  block.columns[i].format,
                  block.currency,
                );
                const change = delta?.[i];
                return change == null
                  ? label
                  : `${label} (${value(change, "percent")})`;
              }),
            ),
          ),
        );
    }
  }
  if (!report.blocks.length && !metrics.length)
    sections.push("Keine Daten für diese Auswahl.");
  return `${sections.filter(Boolean).join("\n\n")}\n`;
}
