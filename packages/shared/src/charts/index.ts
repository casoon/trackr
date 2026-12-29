import type { Theme } from "../dashboard.js";

export type ChartSpec = Record<string, unknown>;
export type ChartVariant = "desktop" | "mobile" | "print";
export type RenderChart = (
  spec: ChartSpec,
  options: {
    format: "html" | "svg";
    idPrefix: string;
    variant: ChartVariant;
    styles: "external" | "inline";
  },
) => string;
type Point = { time: string; value: number | null };
type Series = {
  name: string;
  points: Point[];
  previous?: boolean;
  area?: boolean;
};
type Pane = { label: string; series: Series[] };

const TOKENS = {
  light: {
    text: "#18181b",
    muted: "#52525b",
    grid: "#e6e4de",
    accent: "#0f766e",
    first: "#0f766e",
    second: "#475569",
    third: "#a05208",
    fourth: "#0369a1",
  },
  dark: {
    text: "#f3f4f6",
    muted: "#a2adba",
    grid: "#303a46",
    accent: "#2dd4bf",
    first: "#2dd4bf",
    second: "#9bb0c5",
    third: "#f6b64f",
    fourth: "#7cc9f2",
  },
};

function base(title: string, theme: Theme, width: number, height: number) {
  const t = TOKENS[theme];
  return {
    schemaVersion: 1,
    locale: "de",
    title,
    theme,
    look: "editorial",
    width,
    height,
    tokens: {
      text: t.text,
      muted: t.muted,
      grid: t.grid,
      accent: t.accent,
      "color-1": t.first,
      "color-2": t.second,
      "color-3": t.third,
      "color-4": t.fourth,
    },
  };
}

export function timeChart(
  title: string,
  theme: Theme,
  panes: Pane[],
  options?: { sparkline?: boolean; spikes?: string[]; stacked?: boolean },
): ChartSpec {
  const sparkline = options?.sparkline;
  return {
    ...base(
      title,
      theme,
      sparkline ? 280 : 760,
      sparkline ? 46 : panes.length > 1 ? 440 : 305,
    ),
    type: "time",
    ...(sparkline && { sparkline: true }),
    ...(!sparkline && { showValues: false, timeAxis: { timezone: "UTC" } }),
    panes: panes.map((pane, index) => ({
      ...(!sparkline && { valueAxis: { title: pane.label, decimals: 1 } }),
      ...(panes.length === 2 && { heightRatio: index === 0 ? 3 : 2 }),
      // The renderer refuses to stack a single series
      ...(options?.stacked && pane.series.length > 1 && { stack: "normal" }),
      layers: [
        ...pane.series.map((series) => {
          const single =
            series.points.filter(({ value }) => value !== null).length === 1;
          return {
            mark: single ? "column" : series.area ? "area" : "line",
            name: series.name,
            points: series.points,
            ...(series.previous &&
              !single && { dash: "dashed", modeled: true }),
          };
        }),
        ...(!index
          ? (options?.spikes ?? []).map((time) => ({
              mark: "annotation",
              time,
              label: "Spitze",
            }))
          : []),
      ],
    })),
    ...(!sparkline && {
      mobile: { width: 380, height: panes.length > 1 ? 390 : 290 },
    }),
  };
}

export const barChart = (
  title: string,
  theme: Theme,
  data: { label: string; value: number }[],
): ChartSpec => ({
  ...base(title, theme, 760, Math.max(235, data.length * 33 + 95)),
  type: "bar",
  orientation: "horizontal",
  data,
  mobile: { width: 380, height: Math.max(235, data.length * 31 + 90) },
});

export const waffleChart = (
  title: string,
  theme: Theme,
  parts: { label: string; value: number }[],
  total: number,
): ChartSpec => ({
  ...base(title, theme, 760, 340),
  type: "waffle",
  waffle: { parts, total },
  mobile: { width: 380, height: 440 },
});

export const calendarChart = (
  title: string,
  theme: Theme,
  year: number,
  days: { date: string; value: number }[],
): ChartSpec => ({
  ...base(title, theme, 760, 250),
  type: "calendar",
  calendar: { year, days },
  mobile: { width: 560, height: 250 },
});

export const funnelChart = (
  title: string,
  theme: Theme,
  stages: { label: string; value: number }[],
): ChartSpec => ({
  ...base(title, theme, 760, Math.max(270, stages.length * 62 + 95)),
  type: "funnel",
  funnel: { stages },
  mobile: { width: 380, height: Math.max(285, stages.length * 62 + 95) },
});

export const flowChart = (
  title: string,
  theme: Theme,
  flows: { from: string; to: string; value: number }[],
): ChartSpec => ({
  ...base(title, theme, 760, 420),
  type: "sankey",
  // Two copies of every host allow reciprocal transitions without cycles in the renderer.
  sankey: {
    links: flows.map((row) => ({
      from: `Von ${row.from}`,
      to: `Nach ${row.to}`,
      value: row.value,
    })),
  },
  mobile: { width: 380, height: 420 },
});
