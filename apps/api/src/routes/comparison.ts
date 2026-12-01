import type { Behavior, Range, Stats } from "@casoon/trackr-store";

const DAY_MS = 86_400_000;

/**
 * The period a range is compared with: the previous one of the same length, moved by
 * whole weeks so weekdays match, or the same weeks a year before (52 weeks).
 */
export function comparisonRange(
  range: Range,
  compare: string | undefined,
): Range | null {
  if (!Number.isFinite(range.to - range.from) || range.to < range.from)
    return null;
  const weeks =
    compare === "previous"
      ? Math.ceil((range.to - range.from + 1) / (7 * DAY_MS))
      : compare === "year"
        ? 52
        : 0;
  if (weeks === 0) return null;
  const shift = weeks * 7 * DAY_MS;
  return { from: range.from - shift, to: range.to - shift };
}

type Fields = Record<string, number | string | null>;
type Metrics = Record<string, number | null>;

export function compareFields<Row extends Fields>(
  current: Row,
  previous: Row | undefined,
) {
  const prev: Metrics = {};
  const delta_pct: Metrics = {};
  for (const [key, value] of Object.entries(current)) {
    const before = previous?.[key];
    if (typeof value !== "number" && typeof before !== "number") continue;
    prev[key] = typeof before === "number" ? before : null;
    delta_pct[key] =
      typeof value === "number" && typeof before === "number" && before !== 0
        ? Number((((value - before) / before) * 100).toFixed(1))
        : null;
  }
  return { ...current, prev, delta_pct };
}

export function compareRows<Row extends Fields>(
  rows: Row[],
  previous: Row[],
  key: (row: Row) => string | null,
  previousKey = key,
) {
  const indexed = new Map(previous.map((row) => [previousKey(row), row]));
  return rows.map((row) => compareFields(row, indexed.get(key(row))));
}

/** Live visitors describe the request time and are outside the period comparison. */
function compareOverview(
  { live, ...current }: Stats["overview"],
  { live: _live, ...previous }: Stats["overview"],
) {
  return { ...compareFields(current, previous), live };
}

export function compareStats(current: Stats, previous: Stats, shift: number) {
  return {
    ...current,
    overview: compareOverview(current.overview, previous.overview),
    timeseries: compareRows(
      current.timeseries,
      previous.timeseries,
      (row) => row.date,
      (row) =>
        new Date(Date.parse(row.date) + shift).toISOString().slice(0, 10),
    ),
    top_pages: compareRows(current.top_pages, previous.top_pages, (r) => r.url),
    hosts: compareRows(current.hosts, previous.hosts, (r) => r.host),
    landing_pages: compareRows(
      current.landing_pages,
      previous.landing_pages,
      (r) => JSON.stringify([r.host, r.url]),
    ),
    host_transitions: compareRows(
      current.host_transitions,
      previous.host_transitions,
      (r) => JSON.stringify([r.from_host, r.to_host]),
    ),
    countries: compareRows(
      current.countries,
      previous.countries,
      (r) => r.country,
    ),
    devices: compareRows(current.devices, previous.devices, (r) => r.device),
    browsers: compareRows(
      current.browsers,
      previous.browsers,
      (r) => r.browser,
    ),
    os: compareRows(current.os, previous.os, (r) => r.os),
    sources: compareRows(current.sources, previous.sources, (r) => r.source),
    channels: compareRows(
      current.channels,
      previous.channels,
      (r) => r.channel,
    ),
    detailed_sources: compareRows(
      current.detailed_sources,
      previous.detailed_sources,
      (r) => r.source,
    ),
    events: compareRows(current.events, previous.events, (r) => r.name),
    utm_campaigns: compareRows(
      current.utm_campaigns,
      previous.utm_campaigns,
      (r) => JSON.stringify([r.source, r.medium, r.campaign]),
    ),
  };
}

export function compareBehavior(current: Behavior, previous: Behavior) {
  return {
    entry_pages: compareRows(
      current.entry_pages,
      previous.entry_pages,
      (r) => r.url,
    ),
    exit_pages: compareRows(
      current.exit_pages,
      previous.exit_pages,
      (r) => r.url,
    ),
    page_flow: compareRows(current.page_flow, previous.page_flow, (r) =>
      JSON.stringify([r.from, r.to]),
    ),
    custom_events: compareRows(
      current.custom_events,
      previous.custom_events,
      (r) => r.name,
    ),
    engagement: compareFields(current.engagement, previous.engagement),
    bounce_rates: compareRows(
      current.bounce_rates,
      previous.bounce_rates,
      (r) => r.url,
    ),
  };
}
