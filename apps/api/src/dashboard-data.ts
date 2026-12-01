import {
  type DashboardDailyTable,
  GSC_THRESHOLDS,
  type Range,
  type Site,
  siteDetailedSource,
  type TrackrStore,
} from "@casoon/trackr-store";
import {
  type Capabilities,
  VIEWS,
  type ViewId,
} from "@trackr/shared/dashboard";

const DAY = 86_400_000;
export const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export interface Filters {
  host?: string;
  group?: string;
  source?: string;
}
export const hasFilters = (filters: Filters) =>
  Boolean(filters.host || filters.group || filters.source);

export function reportRange(
  query: { from?: string; to?: string },
  view: string,
  now: number,
): Range | null {
  const date = (s: string): number => {
    const ms = Date.parse(`${s}T00:00:00Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) &&
      Number.isFinite(ms) &&
      dateOf(ms) === s
      ? ms
      : NaN;
  };
  const to = date(query.to ?? dateOf(now));
  const from = query.from
    ? date(query.from)
    : to - (view === "growth" ? 89 : 29) * DAY;
  if (
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    from < 0 ||
    from > to ||
    to - from >= 366 * DAY
  )
    return null;
  return { from, to: to + DAY - 1 };
}

export async function dashboardCapabilities(
  store: TrackrStore,
  site: Site,
  range: Range,
  privateData: boolean,
  now: number,
): Promise<Capabilities> {
  const [data, rules, stats, config] = await Promise.all([
    store.dashboardAvailability(site.id),
    store.getSiteRules(site.id),
    store.stats(site.id, range, now),
    privateData ? store.gscPublicConfig(site.id) : undefined,
  ]);
  const sources = stats.detailed_sources.map(({ source }) => source);
  const capabilities = {
    multiHost: data.hosts.length > 1,
    contentGroups: data.groups.length > 0,
    intentScoring: data.intent,
    keyEvents: data.keys,
    funnels: rules.funnels.length > 0 || data.ecommerce,
    ecommerce: data.ecommerce,
    searchConsole: Boolean(config),
    aiTraffic: sources.includes("AI Search & Assistants"),
    paidCampaigns: sources.includes("Paid Campaigns"),
    botTelemetry: data.bots,
  };
  const available: Partial<Record<ViewId, boolean>> = {
    topics: capabilities.contentGroups,
    conversions:
      capabilities.intentScoring ||
      capabilities.keyEvents ||
      capabilities.funnels,
    ecommerce: capabilities.ecommerce,
    seo: capabilities.searchConsole,
  };
  return {
    siteId: site.id,
    hosts: data.hosts,
    groups: data.groups,
    sources,
    capabilities,
    views: VIEWS.map(({ id }) => id).filter((id) => available[id] !== false),
  };
}

const MEASURES = [
  "sessions",
  "visitors",
  "views",
  "engaged",
  "seconds",
  "key_events",
  "interest_sum",
  "interest_count",
  "zero_sessions",
  "repeat_sessions",
] as const;
export type Measures = Pick<DashboardDailyTable, (typeof MEASURES)[number]>;
const empty = (): Measures => ({
  sessions: 0,
  visitors: 0,
  views: 0,
  engaged: 0,
  seconds: 0,
  key_events: 0,
  interest_sum: 0,
  interest_count: 0,
  zero_sessions: 0,
  repeat_sessions: 0,
});
export const rate = (number: number, total: number) =>
  total ? (100 * number) / total : null;
export const avg = (number: number, total: number) =>
  total ? number / total : null;

interface Fact extends Omit<DashboardDailyTable, "site_id"> {
  channel: string;
}

function grouped<Row extends Measures>(rows: Row[], key: (row: Row) => string) {
  const result = new Map<string, Measures>();
  for (const row of rows) {
    const name = key(row);
    const target = result.get(name) ?? empty();
    for (const metric of MEASURES) target[metric] += row[metric];
    result.set(name, target);
  }
  return [...result].map(([name, metrics]) => ({ name, ...metrics }));
}

function sorted<Row extends Measures & { name: string }>(
  rows: Row[],
  metric: keyof Measures,
) {
  return rows.sort(
    (a, b) => b[metric] - a[metric] || a.name.localeCompare(b.name),
  );
}

const namedDaily = <Row extends Fact>(
  facts: Row[],
  field: (row: Row) => string,
) =>
  grouped(facts, (row) => JSON.stringify([field(row), row.day])).map(
    ({ name, ...m }) => {
      const [nameValue, day] = JSON.parse(name) as [string, string];
      return { name: nameValue, day, ...m };
    },
  );

export async function dashboardPeriod(
  store: TrackrStore,
  site: Site,
  range: Range,
  filters: Filters,
  needs: {
    seo: boolean;
    ecommerce: boolean;
    funnels: boolean;
    quality: boolean;
    behavior: boolean;
    insights?: boolean;
  },
  now: number,
) {
  const filtered = hasFilters(filters);
  const [
    facts,
    legacy,
    rules,
    business,
    shop,
    funnels,
    quality,
    config,
    behavior,
  ] = await Promise.all([
    store.dashboardFacts(
      site.id,
      range,
      filters,
      now,
      needs.funnels && filtered,
    ),
    !filtered ? store.stats(site.id, range, now) : undefined,
    store.getSiteRules(site.id),
    !filtered ? store.business(site.id, range, now) : undefined,
    needs.ecommerce ? store.ecommerce(site.id, range, now) : undefined,
    needs.funnels ? store.funnels(site.id, range, now) : [],
    needs.quality ? store.quality(site.id, range, now) : undefined,
    needs.seo ? store.gscPublicConfig(site.id) : undefined,
    needs.behavior && !filtered ? store.behavior(site.id, range) : undefined,
  ]);
  const seo =
    config &&
    (await store.seo(site.id, config.property_url, {
      from: dateOf(range.from),
      to: dateOf(range.to),
      limit: 30,
      host: filters.host,
      thresholds: rules.seo_thresholds ?? GSC_THRESHOLDS,
      quickWinCtrBelow: needs.insights ? 1 : undefined,
    }));
  const rows: Fact[] = [];
  const categories = new Map<string, string>();
  for (const row of facts.rows) {
    const key = JSON.stringify([row.referrer, row.source, row.medium]);
    let channel = categories.get(key);
    if (channel === undefined) {
      channel = siteDetailedSource(row, site.domains, rules.source_overrides);
      categories.set(key, channel);
    }
    if (!filters.source || channel === filters.source)
      rows.push({ ...row, channel });
  }
  const visits = rows.filter((row) => row.kind === "session");
  const pageRows = rows.filter((row) => row.kind === "page");
  const pageDetails = pageRows.map((row) => {
    const [host, path, group, relevant] = JSON.parse(row.value) as [
      string | null,
      string,
      string | null,
      number,
    ];
    return { ...row, host: host ?? "", path, group, relevant: relevant === 1 };
  });
  const pages = sorted(
    grouped(pageDetails, (row) =>
      JSON.stringify([row.host, row.path, row.group, row.relevant]),
    ),
    "views",
  )
    .map(({ name, ...m }) => {
      const [host, path, group, relevant] = JSON.parse(name) as [
        string,
        string,
        string | null,
        boolean,
      ];
      return { name, host, path, group, relevant, ...m };
    })
    .filter((row) => row.views > 0);
  const entrants = sorted(
    grouped(
      rows.filter((row) => row.kind === "landing"),
      (row) => {
        const [host, path] = JSON.parse(row.value) as [string, string];
        return JSON.stringify([host, path]);
      },
    ),
    "sessions",
  ).map(({ name, ...m }) => {
    const [host, path] = JSON.parse(name) as [string, string];
    return { name, host, path, ...m };
  });
  const groupNames = new Set(
    pageDetails.flatMap(({ group }) => (group ? [group] : [])),
  );
  const groupsByPage = new Map(
    grouped(
      pageDetails.filter((row) => row.group),
      (row) => row.group ?? "",
    ).map((row) => [row.name, row]),
  );
  const groups = sorted(
    grouped(
      visits.filter((row) => row.entry_group),
      (row) => row.entry_group,
    )
      .map((row) => {
        groupNames.delete(row.name);
        const viewed = groupsByPage.get(row.name);
        return {
          ...row,
          views: viewed?.views ?? 0,
          interest_sum: viewed?.interest_sum ?? 0,
          interest_count: viewed?.interest_count ?? 0,
        };
      })
      .concat(
        [...groupNames].map((name) => {
          const page = groupsByPage.get(name);
          return {
            name,
            ...empty(),
            views: page?.views ?? 0,
            interest_sum: page?.interest_sum ?? 0,
            interest_count: page?.interest_count ?? 0,
          };
        }),
      ),
    "views",
  );
  const traffic = sorted(
    grouped(visits, (row) => row.channel),
    "sessions",
  );
  const sourceGroups = sorted(
    grouped(
      visits.filter((row) => row.entry_group),
      (row) => JSON.stringify([row.channel, row.entry_group]),
    ),
    "sessions",
  ).map(({ name, ...m }) => {
    const [source, group] = JSON.parse(name) as [string, string];
    return { name, source, group, ...m };
  });
  const referrals = sorted(
    grouped(
      visits.filter(
        (row) => row.referrer && row.channel === "External Referrals",
      ),
      (row) => JSON.stringify([row.referrer, row.entry_host]),
    ),
    "sessions",
  ).map(({ name, ...m }) => {
    const [referrer, host] = JSON.parse(name) as [string, string];
    return { name, referrer, host, ...m };
  });
  const transitions = sorted(
    grouped(
      rows.filter((row) => row.kind === "transition"),
      (row) => JSON.stringify(JSON.parse(row.value)),
    ),
    "views",
  ).map(({ name, ...m }) => {
    const [from, to] = JSON.parse(name) as [string, string];
    return { name, from, to, ...m };
  });
  const intent = sorted(
    grouped(
      rows.filter((row) => row.kind === "intent"),
      (row) => row.value,
    ),
    "sessions",
  );
  const keys =
    business?.key_events.map(({ name, label, count }) => ({
      name,
      label,
      count,
    })) ??
    sorted(
      grouped(
        rows.filter((row) => row.kind === "key_event"),
        (row) => row.value,
      ),
      "key_events",
    ).map(({ name, key_events }) => ({
      name,
      label:
        rules.key_events.find((item) => item.eventName === name)?.label ?? name,
      count: key_events,
    }));
  const scopedFunnels = new Map(
    grouped(
      rows.filter((row) => row.kind === "funnel"),
      (row) => JSON.stringify(JSON.parse(row.value)),
    ).map((row) => [row.name, row.sessions]),
  );
  const matchedFunnels = !filtered
    ? funnels
    : funnels.map((funnel) => {
        const counts = funnel.steps.map(
          (_, index) =>
            scopedFunnels.get(
              JSON.stringify([funnel.id, funnel.revision, index]),
            ) ?? 0,
        );
        return {
          ...funnel,
          steps: funnel.steps.map((step, index) => ({
            ...step,
            sessions: counts[index],
            conversion_rate: rate(
              counts[index],
              index === 0 ? counts[0] : counts[index - 1],
            ),
          })),
        };
      });
  const days = grouped(visits, (row) => row.day).map(({ name, ...m }) => ({
    day: name,
    ...m,
  }));
  const totals = grouped(visits, () => "")[0] ?? empty();
  const visitors = legacy?.overview.visitors ?? null;
  const views = legacy?.overview.pageviews ?? totals.views;
  const sessions = legacy?.overview.sessions ?? totals.sessions;
  const engagement =
    legacy?.overview.engagement_rate ?? rate(totals.engaged, totals.sessions);
  const duration =
    legacy?.overview.avg_duration ?? avg(totals.seconds, totals.sessions);
  const keyEvents = keys.reduce((sum, row) => sum + row.count, 0);
  const historyMissing =
    range.from < facts.cutoff &&
    (!facts.coverage.length ||
      facts.coverage.slice().sort()[0] > dateOf(range.from));
  return {
    overview: { visitors, views, sessions, engagement, duration, keyEvents },
    totals,
    days,
    pages,
    entrants,
    groups,
    traffic,
    sourceGroups,
    referrals,
    transitions,
    intent,
    keys,
    countries: sorted(
      grouped(visits, (row) => row.value),
      "sessions",
    ),
    groupDays: namedDaily(
      pageDetails.filter((row) => row.group),
      (row) => row.group ?? "",
    ),
    sourceDays: namedDaily(visits, (row) => row.channel),
    shop,
    funnels: matchedFunnels,
    quality:
      quality && filters.host
        ? {
            ...quality,
            bots: quality.bots.filter((row) => row.host === filters.host),
          }
        : quality,
    seo,
    behavior,
    legacy,
    historyMissing,
    filtered,
  };
}
