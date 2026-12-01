import {
  barChart,
  type ChartSpec,
  calendarChart,
  flowChart,
  funnelChart,
  timeChart,
  waffleChart,
} from "@trackr/shared/charts";
import {
  type Block,
  type Cell,
  type Format,
  type Metric,
  type Note,
  sourceLabel,
  type Table,
  type Theme,
  type ViewId,
} from "@trackr/shared/dashboard";
import {
  avg,
  type dashboardPeriod,
  dateOf,
  type Measures,
  rate,
} from "./dashboard-data";

type Period = Awaited<ReturnType<typeof dashboardPeriod>>;
type ChartBlock = {
  kind: "chart";
  id: string;
  title: string;
  spec: ChartSpec;
  note?: string;
  sparkline?: boolean;
};
type PendingMetric = Omit<Metric, "chart"> & { chart?: ChartBlock };
export interface ViewDefinition {
  primary: PendingMetric[];
  secondary: PendingMetric[];
  blocks: (Exclude<Block, { kind: "chart" }> | ChartBlock)[];
}

type Column = string | [string, Format];
type RowRisk = Table["rows"][number]["filter"];
type Named = { name: string };
type DayValue = readonly [string, number | null];
type Series = {
  name: string;
  values: DayValue[];
  previous?: boolean;
  area?: boolean;
};
const DAY_MS = 86_400_000;
const roundDelta = (value: number | null, before?: number | null) =>
  value === null || !before
    ? null
    : Math.round(((value - before) / before) * 1000) / 10;
const interest = (m: Measures) => avg(m.interest_sum, m.interest_count);
const engagement = (m: Measures) => rate(m.engaged, m.sessions);
const bounce = (m: Measures) => rate(m.sessions - m.engaged, m.sessions);
const duration = (m: Measures) => avg(m.seconds, m.sessions);
const visitsPerSession = (m: Measures) => avg(m.views, m.sessions);
const pageLabel = (host: string, path: string) =>
  host ? `${host}${path}` : path;
const number = (value: number) => new Intl.NumberFormat("de-DE").format(value);

function compare(current: Cell[], previous: Cell[] | undefined) {
  return current.map((value, index) =>
    typeof value === "number" && typeof previous?.[index] === "number"
      ? roundDelta(value, previous[index])
      : null,
  );
}

function titleForType(value: string) {
  return (
    (
      {
        brand: "Marke",
        regional: "Regional",
        commercial: "Dienstleistung & Produkt",
        informational: "Informativ",
        other: "Sonstige",
      } as Record<string, string>
    )[value] ?? value
  );
}

export function buildView(
  view: ViewId,
  data: Period,
  previous: Period | undefined,
  theme: Theme,
  range: { from: number; to: number },
  shift: number,
): ViewDefinition {
  const primary: PendingMetric[] = [];
  const secondary: PendingMetric[] = [];
  const blocks: ViewDefinition["blocks"] = [];
  const chart = (
    id: string,
    title: string,
    spec: ChartSpec,
    note?: string,
  ): ChartBlock => ({ kind: "chart", id, title, spec, note });
  const note = (title: string, text: string) =>
    blocks.push({ kind: "note", title, text });
  const pct = (value: number, whole: number) => rate(value, whole) ?? 0;
  const dates: string[] = [];
  for (let t = range.from; t <= range.to; t += DAY_MS) dates.push(dateOf(t));

  const series = (
    name: string,
    values: DayValue[],
    before?: DayValue[],
    area = false,
  ): Series[] => {
    const list: Series[] = [{ name, values, area }];
    if (before?.some(([, v]) => v !== null))
      list.push({
        name: `${name} · Vergleich`,
        previous: true,
        values: before.map(([day, value]) => [
          dateOf(Date.parse(day) + shift),
          value,
        ]),
      });
    return list;
  };
  const trend = (
    id: string,
    title: string,
    panes: { label: string; series: Series[] }[],
    options?: { sparkline?: boolean; spikes?: string[]; stacked?: boolean },
  ) => {
    const active = panes
      .map((pane) => ({
        label: pane.label,
        series: pane.series
          .filter((s) => s.values.some(([, value]) => value !== null))
          .map(({ values, ...s }) => {
            const byDay = new Map(values);
            return {
              ...s,
              points: dates.map((day) => ({
                time: day,
                value: byDay.get(day) ?? (options?.stacked ? 0 : null),
              })),
            };
          }),
      }))
      .filter((pane) => pane.series.length > 0);
    if (!active.length) return;
    return {
      ...chart(
        id,
        title,
        timeChart(title, theme, active, {
          ...options,
          stacked: options?.stacked && dates.length > 1,
        }),
      ),
      sparkline: options?.sparkline,
    };
  };
  const addChart = (value: ChartBlock | undefined) => {
    if (value) blocks.push(value);
  };
  const bars = (
    id: string,
    title: string,
    rows: { label: string; value: number }[],
  ) => {
    const plotted = rows.filter((row) => row.value > 0).slice(0, 8);
    if (plotted.length)
      blocks.push(chart(id, title, barChart(title, theme, plotted)));
  };
  const table = <Row>(
    id: string,
    title: string,
    cols: Column[],
    rows: Row[],
    values: (row: Row) => Cell[],
    options?: {
      previous?: Row[];
      key?: (row: Row) => string;
      filter?: (row: Row) => RowRisk;
      note?: string;
      currency?: string;
      limit?: number;
    },
  ) => {
    const key = options?.key;
    const others = new Map(
      key ? options.previous?.map((row) => [key(row), values(row)]) : undefined,
    );
    blocks.push({
      kind: "table",
      id,
      title,
      note: options?.note,
      currency: options?.currency,
      columns: cols.map((col) =>
        typeof col === "string"
          ? { label: col }
          : { label: col[0], format: col[1] },
      ),
      rows: rows.slice(0, options?.limit ?? 100).map((row) => {
        const cells = values(row);
        return {
          cells,
          filter: options?.filter?.(row),
          ...(key &&
            options?.previous && {
              delta: compare(cells, others.get(key(row))),
            }),
        };
      }),
    });
  };
  const metric = (
    label: string,
    value: number | null,
    before?: number | null,
    format: Format = "integer",
    options?: Omit<PendingMetric, "label" | "value" | "delta" | "format">,
  ): PendingMetric => ({
    label,
    value,
    delta: roundDelta(value, before),
    format,
    ...options,
  });

  type P = Period | undefined;
  const visitDay = (
    period: P,
    measure: (row: Measures) => number | null,
  ): DayValue[] => period?.days.map((row) => [row.day, measure(row)]) ?? [];
  const visitorDay = (period: P): DayValue[] =>
    period?.legacy?.timeseries.map((row) => [row.date, row.visitors]) ?? [];
  const seoDay = (
    period: P,
    field: "clicks" | "impressions" | "position",
  ): DayValue[] =>
    period?.seo?.timeseries.map((row) => [row.day, row[field]]) ?? [];
  const shopDay = (period: P): DayValue[] =>
    period?.shop?.revenue_timeseries.map((row) => [row.date, row.revenue]) ??
    [];
  const spark = (id: string, title: string, values: DayValue[]) =>
    values.filter(([, value]) => value !== null).length > 1
      ? trend(id, title, [{ label: title, series: series(title, values) }], {
          sparkline: true,
        })
      : undefined;
  const pageNotes =
    "Sitzungsdauer und Engagement beziehen sich auf Sitzungen, in denen die Seite aufgerufen wurde.";
  const GROUP: Column[] = [
    "Inhaltsgruppe",
    ["Aufrufe", "integer"],
    ["Einstiege", "integer"],
    ["Engagement", "percent"],
    ["Ø Dauer", "seconds"],
    ["Interest-Score", "decimal"],
    ["Schlüsselereignisse", "integer"],
  ];
  const groupRow = (row: Measures & Named) => [
    row.name,
    row.views,
    row.sessions,
    engagement(row),
    duration(row),
    interest(row),
    row.key_events,
  ];
  const sessionValues = (row: Measures) => [
    row.sessions,
    engagement(row),
    duration(row),
    interest(row),
    row.key_events,
  ];
  const SESSION: Column[] = [
    ["Sitzungen", "integer"],
    ["Engagement", "percent"],
    ["Ø Dauer", "seconds"],
    ["Interest-Score", "decimal"],
    ["Schlüsselereignisse", "integer"],
  ];
  const searchColumns: Column[] = [
    "Suchanfrage",
    "Typ",
    ["Impressionen", "integer"],
    ["Klicks", "integer"],
    ["CTR", "percent"],
    ["Ø Position", "decimal"],
  ];
  type Query = NonNullable<Period["seo"]>["top_queries"][number];
  const searchRow = (row: Query) => [
    row.query,
    titleForType(row.query_type),
    row.impressions,
    row.clicks,
    row.ctr,
    row.position,
  ];
  const addGroups = (id = "groups") =>
    table(id, "Themenbereiche im Vergleich", GROUP, data.groups, groupRow, {
      key: (row) => row.name,
      previous: previous?.groups,
      filter: (row) => ({ type: "contentGroup", value: row.name }),
    });
  const addTraffic = () =>
    table(
      "source-table",
      "Reichweite & Geschäftsrelevanz",
      ["Quelle", ...SESSION],
      data.traffic,
      (row) => [sourceLabel(row.name), ...sessionValues(row)],
      {
        key: (row) => row.name,
        previous: previous?.traffic,
        filter: (row) => ({ type: "source", value: row.name }),
      },
    );
  const addTrendGroups = (id: string, title: string, source = false) => {
    const rows = source ? data.sourceDays : data.groupDays;
    const groups = (source ? data.traffic : data.groups).slice(0, 4);
    addChart(
      trend(
        id,
        title,
        [
          {
            label: source ? "Sitzungen" : "Aufrufe",
            series: groups.map(({ name }) => ({
              name: source ? sourceLabel(name) : name,
              area: true,
              values: rows
                .filter((row) => row.name === name)
                .map((row) => [row.day, source ? row.sessions : row.views]),
            })),
          },
        ],
        { stacked: true },
      ),
    );
  };
  const addSearch = (
    id: string,
    title: string,
    rows: Query[],
    before?: Query[],
  ) =>
    table(id, title, searchColumns, rows, searchRow, {
      key: (row) => row.query,
      previous: before,
      limit: 30,
    });
  const addFunnel = (funnel: Period["funnels"][number]) => {
    const stages = funnel.steps.map(({ label, sessions }) => ({
      label,
      value: sessions,
    }));
    if (stages[0]?.value > 0)
      blocks.push(
        chart(
          `funnel-${funnel.id}`,
          funnel.name,
          funnelChart(funnel.name, theme, stages),
        ),
      );
    table(
      `funnel-data-${funnel.id}`,
      `${funnel.name} · Stufen`,
      [
        "Schritt",
        ["Sitzungen", "integer"],
        ["Weiter zur Stufe", "percent"],
        ["Abbruch", "percent"],
      ],
      funnel.steps,
      (row) => [
        row.label,
        row.sessions,
        row.conversion_rate,
        row.conversion_rate === null ? null : 100 - row.conversion_rate,
      ],
    );
  };
  const seo = data.seo;
  const shop = data.shop;
  const beforeShop =
    previous?.shop?.currency === shop?.currency ? previous?.shop : undefined;
  const plusGsc = seo?.overview;
  const beforeGsc = previous?.seo?.overview;
  const scopeNote = () => {
    if (!data.filtered || (!shop && !seo)) return;
    note(
      "Geltungsbereich",
      [
        "Die Auswahl grenzt Sitzungen und Trichter nach ihrem Einstieg ein.",
        shop && "Shop-Kennzahlen zeigen die ganze Website.",
        seo &&
          "Search Console zeigt die gesamte Property. Der Host-Filter grenzt dort die Seitenliste ein.",
      ]
        .filter(Boolean)
        .join(" "),
    );
  };
  if (data.historyMissing && view !== "seo" && view !== "ecommerce") {
    note(
      "Historische Abdeckung",
      "Ein Teil des Zeitraums liegt vor den Detailaggregaten. Vorhandene ungefilterte Gesamtwerte bleiben sichtbar. Detailwerte können unvollständig sein.",
    );
  }

  switch (view) {
    case "overview": {
      const {
        visitors,
        sessions,
        engagement: engaged,
        views,
        duration: seconds,
        keyEvents,
      } = data.overview;
      const before = previous?.overview;
      primary.push(
        metric("Besucher", visitors, before?.visitors, "integer", {
          hint: data.filtered
            ? "Für kombinierbare Einstiegskohorten stehen eindeutige Sitzungen zur Verfügung. Tagesbesucher sind für die gesamte Website ausgewiesen."
            : "Tages-Unique. Die an einem Tag erkannten Besucher werden über Tage addiert.",
          chart: spark(
            "visitors-spark",
            "Besucher im Verlauf",
            visitorDay(data),
          ),
        }),
        metric("Sitzungen", sessions, before?.sessions, "integer", {
          chart: spark(
            "sessions-spark",
            "Sitzungen im Verlauf",
            visitDay(data, (row) => row.sessions),
          ),
        }),
        metric("Engagement", engaged, before?.engagement, "percent", {
          chart: spark(
            "engagement-spark",
            "Engagement im Verlauf",
            visitDay(data, engagement),
          ),
        }),
        plusGsc
          ? metric("Suchklicks", plusGsc.clicks, beforeGsc?.clicks, "integer", {
              chart: spark(
                "search-spark",
                "Suchklicks im Verlauf",
                seoDay(data, "clicks"),
              ),
            })
          : metric("Aufrufe", views, before?.views),
      );
      if (plusGsc) secondary.push(metric("Aufrufe", views, before?.views));
      secondary.push(
        metric("Ø Sitzungsdauer", seconds, before?.duration, "seconds"),
        metric(
          "Aufrufe / Sitzung",
          avg(views, sessions),
          before && avg(before.views, before.sessions),
          "decimal",
        ),
        metric("Schlüsselereignisse", keyEvents, before?.keyEvents),
      );
      if (data.totals.sessions)
        secondary.push(
          metric(
            "Erste Sitzungen am Tag",
            data.totals.sessions - data.totals.repeat_sessions,
            previous &&
              previous.totals.sessions - previous.totals.repeat_sessions,
          ),
          metric(
            "Weitere Sitzungen am Tag",
            data.totals.repeat_sessions,
            previous?.totals.repeat_sessions,
          ),
        );
      if (plusGsc)
        secondary.push(
          metric(
            "Suchimpressionen",
            plusGsc.impressions,
            beforeGsc?.impressions,
          ),
          metric(
            "Ø Suchposition",
            plusGsc.position,
            beforeGsc?.position,
            "decimal",
            { better: "lower" },
          ),
        );
      if (shop)
        secondary.push(
          metric(
            "Umsatz",
            shop.overview.total_revenue,
            beforeShop?.overview.total_revenue,
            "currency",
            { currency: shop.currency },
          ),
          metric(
            "Bestellungen",
            shop.overview.orders,
            beforeShop?.overview.orders,
          ),
        );
      scopeNote();
      addChart(
        trend("traffic", "Besucher & Sitzungen", [
          {
            label: "Anzahl",
            series: [
              ...series("Besucher", visitorDay(data), visitorDay(previous)),
              ...series(
                "Sitzungen",
                visitDay(data, (r) => r.sessions),
                visitDay(previous, (r) => r.sessions),
              ),
            ],
          },
        ]),
      );
      if (seo)
        addChart(
          trend("google-trend", "Google-Suche · Klicks & Impressionen", [
            {
              label: "Klicks",
              series: series(
                "Klicks",
                seoDay(data, "clicks"),
                seoDay(previous, "clicks"),
              ),
            },
            {
              label: "Impressionen",
              series: series("Impressionen", seoDay(data, "impressions")),
            },
          ]),
        );
      bars(
        "top-groups",
        "Inhaltsgruppen nach Aufrufen",
        data.groups.map((row) => ({ label: row.name, value: row.views })),
      );
      bars(
        "top-sources",
        "Besucherquellen nach Sitzungen",
        data.traffic.map((row) => ({
          label: sourceLabel(row.name),
          value: row.sessions,
        })),
      );
      if (data.pages.length)
        table(
          "popular-pages",
          "Meistgesehene Seiten",
          ["Seite", ["Aufrufe", "integer"]],
          data.pages.slice(0, 6),
          (row) => [pageLabel(row.host, row.path), row.views],
          {
            previous: previous?.pages,
            key: (row) => row.name,
          },
        );
      break;
    }
    case "content": {
      const withShare = (pages: Period["pages"]) => {
        const views = pages.reduce((sum, page) => sum + page.views, 0);
        return pages.map((row) => ({ ...row, share: pct(row.views, views) }));
      };
      const pages = withShare(data.pages);
      const beforePages = previous && withShare(previous.pages);
      const cols: Column[] = [
        "Seite",
        "Inhaltsgruppe",
        ["Tagesbesucher", "integer"],
        ["Aufrufe", "integer"],
        ...SESSION,
        ["Traffic-Anteil", "percent"],
      ];
      const values = (row: (typeof pages)[number]) => [
        pageLabel(row.host, row.path),
        row.group,
        row.visitors,
        row.views,
        ...sessionValues(row),
        row.share,
      ];
      table("pages", "Alle Seiten", cols, pages, values, {
        key: (row) => row.name,
        previous: beforePages,
        limit: pages.length,
        note: pageNotes,
      });
      if (!data.pages.length && data.legacy?.top_pages.length) {
        table(
          "historic-pages",
          "Seiten aus früheren Tagesaggregaten",
          ["Seite", ["Besucher", "integer"], ["Aufrufe", "integer"]],
          data.legacy.top_pages,
          (row) => [row.url, row.visitors, row.pageviews],
        );
      }
      table(
        "landing-pages",
        "Einstiegsseiten",
        ["Einstiegsseite", ...SESSION],
        data.entrants,
        (row) => [pageLabel(row.host, row.path), ...sessionValues(row)],
        { key: (row) => row.name, previous: previous?.entrants },
      );
      const changes = data.pages
        .filter((row) => row.visitors >= 10)
        .map((row) => ({
          ...row,
          change:
            row.views -
            (previous?.pages.find((p) => p.name === row.name)?.views ?? 0),
        }))
        .sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
      table(
        "page-growth",
        "Wachstum & Rückgang",
        [
          "Seite",
          ["Tagesbesucher", "integer"],
          ["Aufrufe", "integer"],
          ["Änderung der Aufrufe", "integer"],
        ],
        previous ? changes : [],
        (row) => [
          pageLabel(row.host, row.path),
          row.visitors,
          row.views,
          row.change,
        ],
        {
          note: "Seiten mit mindestens zehn Tagesbesuchern. Wählen Sie einen Vergleichszeitraum.",
        },
      );
      if (data.groups.length) {
        table(
          "business-pages",
          "Geschäftlich relevante Seiten",
          cols,
          pages.filter((row) => row.relevant),
          values,
          { key: (row) => row.name, previous: beforePages },
        );
        table(
          "article-pages",
          "Blog & Fachartikel",
          cols,
          pages.filter(isArticle),
          values,
          { key: (row) => row.name, previous: beforePages },
        );
      }
      const behavior = data.behavior;
      if (behavior) {
        if (behavior.exit_pages.length)
          table(
            "exit-pages",
            "Ausstiegsseiten",
            ["Seite", ["Ausstiege", "integer"], ["Anteil", "percent"]],
            behavior.exit_pages,
            (row) => [row.url, row.exits, row.exit_rate],
            { previous: previous?.behavior?.exit_pages, key: (row) => row.url },
          );
        if (behavior.page_flow.length)
          table(
            "page-flow",
            "Häufige Seitenwechsel",
            ["Von", "Nach", ["Wechsel", "integer"]],
            behavior.page_flow,
            (row) => [row.from, row.to, row.count],
            {
              previous: previous?.behavior?.page_flow,
              key: (row) => JSON.stringify([row.from, row.to]),
            },
          );
        if (behavior.custom_events.length)
          table(
            "custom-events",
            "Benutzerdefinierte Ereignisse",
            ["Ereignis", ["Anzahl", "integer"]],
            behavior.custom_events,
            (row) => [row.name, row.count],
            {
              previous: previous?.behavior?.custom_events,
              key: (row) => row.name,
            },
          );
        if (
          behavior.engagement.deep_scrolls ||
          behavior.engagement.avg_scroll_depth
        ) {
          secondary.push(
            metric(
              "Ø Scrolltiefe",
              behavior.engagement.avg_scroll_depth,
              previous?.behavior?.engagement.avg_scroll_depth,
              "percent",
            ),
            metric(
              "Aufrufe mit ≥75 % Scrolltiefe",
              behavior.engagement.deep_scrolls,
              previous?.behavior?.engagement.deep_scrolls,
            ),
          );
        }
      }
      break;
    }
    case "topics": {
      const total = data.groups.reduce((sum, row) => sum + row.views, 0);
      if (total) {
        const title = "Anteil an gruppierten Aufrufen";
        blocks.push(
          chart(
            "topic-share",
            title,
            waffleChart(
              title,
              theme,
              data.groups
                .filter((row) => row.views > 0)
                .slice(0, 7)
                .map((row) => ({ label: row.name, value: row.views })),
              total,
            ),
          ),
        );
      }
      addTrendGroups("topic-trend", "Entwicklung der Themenbereiche");
      addGroups();
      break;
    }
    case "conversions": {
      primary.push(
        metric(
          "Interest-Score",
          interest(data.totals),
          previous ? interest(previous.totals) : null,
          "decimal",
          {
            chart: spark(
              "interest-spark",
              "Interest-Score im Verlauf",
              visitDay(data, interest),
            ),
          },
        ),
        metric(
          "Schlüsselereignisse",
          data.overview.keyEvents,
          previous?.overview.keyEvents,
        ),
        metric(
          "Aufrufe der Kontaktseite",
          contactViews(data),
          previous ? contactViews(previous) : null,
        ),
      );
      scopeNote();
      note(
        "Besuchsabsicht",
        "Der Interest-Score folgt den Regeln für die Einstiegsseite und beschreibt eine Heuristik.",
      );
      bars(
        "intent-share",
        "Verteilung der Besuchsabsicht",
        data.intent.map((row) => ({ label: row.name, value: row.sessions })),
      );
      addChart(
        trend("interest", "Interest-Score im Zeitverlauf", [
          {
            label: "Punkte",
            series: series(
              "Interest-Score",
              visitDay(data, interest),
              visitDay(previous, interest),
            ),
          },
        ]),
      );
      table(
        "intent-data",
        "Besuchsabsicht im Detail",
        ["Besuchsabsicht", ...SESSION],
        data.intent,
        (row) => [row.name, ...sessionValues(row)],
        { key: (row) => row.name, previous: previous?.intent },
      );
      table(
        "key-events",
        "Schlüsselereignisse",
        ["Ereignis", ["Anzahl", "integer"]],
        data.keys,
        (row) => [row.label, row.count],
        { key: (row) => row.name, previous: previous?.keys },
      );
      for (const funnel of data.funnels) addFunnel(funnel);
      break;
    }
    case "sources": {
      const total = data.traffic.reduce((sum, row) => sum + row.sessions, 0);
      bars(
        "source-share",
        "Anteil der Besucherquellen (%)",
        data.traffic.map((row) => ({
          label: sourceLabel(row.name),
          value: pct(row.sessions, total),
        })),
      );
      addTrendGroups("source-trend", "Entwicklung der Besucherquellen", true);
      addTraffic();
      table(
        "source-groups",
        "Quellen × Einstiegsgruppen",
        ["Quelle", "Inhaltsgruppe", ...SESSION],
        data.sourceGroups,
        (row) => [sourceLabel(row.source), row.group, ...sessionValues(row)],
        {
          key: (row) => row.name,
          previous: previous?.sourceGroups,
          filter: (row) => ({ type: "contentGroup", value: row.group }),
        },
      );
      if (data.legacy?.utm_campaigns.length)
        table(
          "traffic-campaigns",
          "UTM-Kampagnen",
          [
            "Kampagne",
            "Quelle",
            "Medium",
            ["Besucher", "integer"],
            ["Aufrufe", "integer"],
          ],
          data.legacy.utm_campaigns,
          (row) => [
            row.campaign,
            row.source,
            row.medium,
            row.visitors,
            row.pageviews,
          ],
          {
            key: (row) =>
              JSON.stringify([row.campaign, row.source, row.medium]),
            previous: previous?.legacy?.utm_campaigns,
          },
        );
      if (data.transitions.length) {
        blocks.push(
          chart(
            "host-flow",
            "Wechsel zwischen Subdomains",
            flowChart(
              "Wechsel zwischen Subdomains",
              theme,
              data.transitions.slice(0, 16).map((row) => ({
                from: row.from,
                to: row.to,
                value: row.views,
              })),
            ),
          ),
        );
        table(
          "host-transitions",
          "Subdomain-Wechsel",
          ["Von", "Nach", ["Wechsel", "integer"]],
          data.transitions,
          (row) => [row.from, row.to, row.views],
          {
            key: (row) => row.name,
            previous: previous?.transitions,
            filter: (row) => ({ type: "host", value: row.from }),
          },
        );
      }
      break;
    }
    case "ecommerce": {
      if (!shop) break;
      const overview = shop.overview;
      const totals = beforeShop?.overview;
      primary.push(
        metric(
          "Bruttoumsatz",
          overview.total_revenue,
          totals?.total_revenue,
          "currency",
          {
            currency: shop.currency,
            chart: spark("revenue-spark", "Umsatz im Verlauf", shopDay(data)),
          },
        ),
        metric("Bestellungen", overview.orders, totals?.orders),
        metric(
          "Ø Bestellwert",
          overview.avg_order_value,
          totals?.avg_order_value,
          "currency",
          { currency: shop.currency },
        ),
        metric(
          "Bestellungen / Sitzung",
          rate(
            overview.orders,
            shop.channels.reduce((sum, row) => sum + row.sessions, 0),
          ),
          beforeShop &&
            rate(
              beforeShop.overview.orders,
              beforeShop.channels.reduce((sum, row) => sum + row.sessions, 0),
            ),
          "percent",
        ),
      );
      secondary.push(
        metric(
          "Warenkorbabbrüche",
          overview.abandoned_carts,
          totals?.abandoned_carts,
          "integer",
          { better: "lower" },
        ),
        metric("Rabatte", overview.discount, totals?.discount, "currency", {
          currency: shop.currency,
        }),
        metric("Verkaufte Einheiten", overview.units, totals?.units),
      );
      scopeNote();
      const shopFunnel = data.funnels.find((row) => row.id === "shop");
      if (shopFunnel?.steps[0]?.sessions) addFunnel(shopFunnel);
      else {
        const stages = [
          { label: "Produktansicht", value: shop.funnel.product_views },
          { label: "Warenkorb", value: shop.funnel.add_to_carts },
          { label: "Checkout", value: shop.funnel.checkouts },
          { label: "Bestellung", value: shop.funnel.purchases },
        ];
        bars(
          "shop-stages",
          "Shop-Ereignisse nach Stufe · gesamte Website",
          stages,
        );
        if (shopFunnel) addFunnel(shopFunnel);
      }
      const options = { currency: shop.currency };
      table(
        "products",
        "Top-Produkte",
        [
          "Produkt",
          "Kategorie",
          ["Aufrufe", "integer"],
          ["Warenkorb", "integer"],
          ["Käufe", "integer"],
          ["Umsatz", "currency"],
        ],
        shop.top_products,
        (row) => [
          row.product_name ?? row.product_id,
          row.category,
          row.views,
          row.add_to_carts,
          row.purchases,
          row.revenue,
        ],
        {
          ...options,
          previous: beforeShop?.top_products,
          key: (row) =>
            JSON.stringify([row.product_id, row.product_name, row.category]),
        },
      );
      table(
        "categories",
        "Top-Kategorien",
        [
          "Kategorie",
          ["Aufrufe", "integer"],
          ["Käufe", "integer"],
          ["Umsatz", "currency"],
        ],
        shop.categories,
        (row) => [row.category, row.views, row.purchases, row.revenue],
        {
          ...options,
          previous: beforeShop?.categories,
          key: (row) => row.category,
        },
      );
      table(
        "coupons",
        "Gutscheine",
        [
          "Code",
          ["Bestellungen", "integer"],
          ["Rabatt", "currency"],
          ["Umsatz", "currency"],
        ],
        shop.coupons,
        (row) => [row.code, row.orders, row.discount, row.revenue],
        { ...options, previous: beforeShop?.coupons, key: (row) => row.code },
      );
      const SHOP: Column[] = [
        ["Sitzungen", "integer"],
        ["Bestellungen", "integer"],
        ["Umsatz", "currency"],
        ["Conversion", "percent"],
      ];
      const shopValues = (row: {
        sessions: number;
        orders: number;
        revenue: number;
        conversion_rate: number | null;
      }) => [row.sessions, row.orders, row.revenue, row.conversion_rate];
      table(
        "shop-channels",
        "Umsatz nach Kanal",
        ["Kanal", ...SHOP],
        shop.channels,
        (row) => [row.channel, ...shopValues(row)],
        {
          ...options,
          previous: beforeShop?.channels,
          key: (row) => row.channel,
        },
      );
      table(
        "campaigns",
        "Umsatz nach Kampagne",
        [
          "Kampagne",
          "Quelle",
          "Medium",
          ...SHOP,
          ["Kosten", "currency"],
          ["ROAS", "decimal"],
          ["Kosten je Bestellung", "currency"],
        ],
        shop.campaigns,
        (row) => [
          row.campaign,
          row.source,
          row.medium,
          ...shopValues(row),
          row.cost,
          row.roas,
          row.cost_per_order,
        ],
        {
          ...options,
          previous: beforeShop?.campaigns,
          key: (row) => JSON.stringify([row.campaign, row.source, row.medium]),
        },
      );
      break;
    }
    case "seo": {
      if (!seo || !plusGsc) break;
      primary.push(
        metric(
          "Impressionen",
          plusGsc.impressions,
          beforeGsc?.impressions,
          "integer",
          {
            chart: spark(
              "gsc-impressions-spark",
              "Impressionen im Verlauf",
              seoDay(data, "impressions"),
            ),
          },
        ),
        metric("Suchklicks", plusGsc.clicks, beforeGsc?.clicks, "integer", {
          chart: spark(
            "gsc-clicks-spark",
            "Klicks im Verlauf",
            seoDay(data, "clicks"),
          ),
        }),
        metric("CTR", plusGsc.ctr, beforeGsc?.ctr, "percent"),
        metric("Ø Position", plusGsc.position, beforeGsc?.position, "decimal", {
          better: "lower",
          chart: spark(
            "gsc-position-spark",
            "Position im Verlauf",
            seoDay(data, "position"),
          ),
        }),
      );
      scopeNote();
      bars(
        "query-types",
        "Impressionen nach Suchanfragen-Typ",
        seo.query_types.map((row) => ({
          label: titleForType(row.query_type),
          value: row.impressions,
        })),
      );
      addChart(
        trend("search-position", "Suchklicks & Position", [
          {
            label: "Klicks",
            series: series(
              "Suchklicks",
              seoDay(data, "clicks"),
              seoDay(previous, "clicks"),
            ),
          },
          {
            label: "Ø Position",
            series: series(
              "Position",
              seoDay(data, "position"),
              seoDay(previous, "position"),
            ),
          },
        ]),
      );
      addSearch(
        "queries",
        "Top-Suchanfragen",
        seo.top_queries,
        previous?.seo?.top_queries,
      );
      table(
        "search-pages",
        "Top-Seiten in Google",
        [
          "Seite",
          ["Impressionen", "integer"],
          ["Klicks", "integer"],
          ["CTR", "percent"],
          ["Ø Position", "decimal"],
        ],
        seo.top_pages,
        (row) => [row.page, row.impressions, row.clicks, row.ctr, row.position],
        { key: (row) => row.page, previous: previous?.seo?.top_pages },
      );
      addSearch(
        "potential",
        "SEO-Potenzial · Positionen 4–20",
        seo.seo_potential,
        previous?.seo?.seo_potential,
      );
      break;
    }
    case "quality": {
      const totals = data.totals;
      const baseline = previous?.totals;
      const quality = data.quality;
      const old = previous?.quality;
      const sessions = data.filtered
        ? totals.sessions
        : (quality?.overview.sessions ?? totals.sessions);
      const nonengaged = data.filtered
        ? totals.sessions - totals.engaged
        : (quality?.overview.non_engaged_sessions ??
          totals.sessions - totals.engaged);
      const beforeNonengaged = previous?.filtered
        ? previous.totals.sessions - previous.totals.engaged
        : old?.overview.non_engaged_sessions;
      primary.push(
        metric(
          "Sitzungen ohne Interaktion",
          nonengaged,
          beforeNonengaged,
          "integer",
          { better: "lower" },
        ),
        metric(
          "Absprungrate",
          rate(nonengaged, sessions),
          previous &&
            rate(
              beforeNonengaged ?? 0,
              previous.filtered
                ? previous.totals.sessions
                : (old?.overview.sessions ?? 0),
            ),
          "percent",
          { better: "lower" },
        ),
        metric(
          "Aufrufe / Sitzung",
          data.filtered
            ? visitsPerSession(totals)
            : (quality?.overview.views_per_session ?? visitsPerSession(totals)),
          previous?.filtered
            ? visitsPerSession(previous.totals)
            : old?.overview.views_per_session,
          "decimal",
        ),
        metric(
          "Sitzungen",
          sessions,
          previous?.filtered ? baseline?.sessions : old?.overview.sessions,
        ),
      );
      const qDays = data.filtered
        ? data.days.map((row) => ({
            day: row.day,
            sessions: row.sessions,
            non_engaged_sessions: row.sessions - row.engaged,
            single_page_zero_seconds: row.zero_sessions,
          }))
        : (quality?.timeseries ?? []);
      const dailyCounts = qDays
        .map((row) => row.sessions)
        .sort((a, b) => a - b);
      const median = dailyCounts[Math.floor(dailyCounts.length / 2)] ?? 0;
      const spikes = qDays
        .filter((row) => row.sessions > Math.max(median * 2, 4))
        .map((row) => row.day)
        .slice(0, 8);
      addChart(
        trend(
          "quality-trend",
          "Sitzungen und auffällige Tage",
          [
            {
              label: "Sitzungen",
              series: [
                {
                  name: "Sitzungen",
                  values: qDays.map((row) => [row.day, row.sessions]),
                },
                {
                  name: "Ohne Interaktion",
                  values: qDays.map((row) => [
                    row.day,
                    row.non_engaged_sessions,
                  ]),
                },
                {
                  name: "Ein Aufruf, null Sekunden",
                  values: qDays.map((row) => [
                    row.day,
                    row.single_page_zero_seconds,
                  ]),
                },
              ],
            },
          ],
          { spikes },
        ),
      );
      const QUALITY: Column[] = [
        ["Sitzungen", "integer"],
        ["Ohne Interaktion", "integer"],
        ["Absprungrate", "percent"],
        ["Aufrufe / Sitzung", "decimal"],
        ["Ø Dauer", "seconds"],
      ];
      const qualityMeasures = (row: Measures) => [
        row.sessions,
        row.sessions - row.engaged,
        bounce(row),
        visitsPerSession(row),
        duration(row),
      ];
      table(
        "country-quality",
        "Traffic-Qualität nach Land",
        ["Land", ...QUALITY],
        data.countries,
        (row) => [row.name || "Unbekannt", ...qualityMeasures(row)],
        { key: (row) => row.name, previous: previous?.countries },
      );
      table(
        "referral-quality",
        "Externe Verlinkungen & Zielhosts",
        ["Quelle", "Host", ...QUALITY],
        data.referrals,
        (row) => [row.referrer, row.host, ...qualityMeasures(row)],
        { key: (row) => row.name, previous: previous?.referrals },
      );
      const suspicious = data.referrals.filter(
        (row) => row.sessions >= 10 && (bounce(row) ?? 0) >= 95,
      );
      if (suspicious.length)
        table(
          "referral-spam",
          "Auffällige Referral-Quellen",
          ["Quelle", "Host", ...QUALITY],
          suspicious,
          (row) => [row.referrer, row.host, ...qualityMeasures(row)],
          {
            note: "Mindestens zehn Sitzungen und mindestens 95 % Absprungrate.",
          },
        );
      const bots = quality?.bots ?? [];
      table(
        "bot-data",
        "Crawler- und Bot-Aktivität",
        ["Tag", "Bot", "Kategorie", "Host", ["Treffer", "integer"]],
        bots,
        (row) => [row.day, row.bot_name, row.bot_category, row.host, row.hits],
        {
          note: "Erfasst werden Bot-Anfragen am Tracker. Inhalts- und Quellenfilter beziehen sich auf menschliche Sitzungen.",
        },
      );
      const botDays = new Map<string, number>();
      for (const row of bots)
        botDays.set(row.day, (botDays.get(row.day) ?? 0) + row.hits);
      const botYears = new Map<number, { date: string; value: number }[]>();
      for (const [date, value] of botDays) {
        const year = Number(date.slice(0, 4));
        const points = botYears.get(year) ?? [];
        points.push({ date, value });
        botYears.set(year, points);
      }
      for (const [year, days] of botYears) {
        const title = `Bot-Aktivität nach Kalendertag · ${year}`;
        blocks.push(
          chart(
            `bot-calendar-${year}`,
            title,
            calendarChart(title, theme, year, days),
          ),
        );
      }
      addChart(
        trend("bot-trend", "Tracker-Anfragen von Bots", [
          {
            label: "Treffer",
            series: [{ name: "Bot-Treffer", values: [...botDays] }],
          },
        ]),
      );
      break;
    }
    case "growth": {
      primary.push(
        metric("Besucher", data.overview.visitors, previous?.overview.visitors),
        metric(
          "Sitzungen",
          data.overview.sessions,
          previous?.overview.sessions,
        ),
        metric("Aufrufe", data.overview.views, previous?.overview.views),
        metric(
          "Interest-Score",
          interest(data.totals),
          previous ? interest(previous.totals) : null,
          "decimal",
        ),
      );
      scopeNote();
      addChart(
        trend(
          "long-traffic",
          "Langzeitentwicklung von Besuchern und Sitzungen",
          [
            {
              label: "Anzahl",
              series: [
                ...series("Besucher", visitorDay(data), visitorDay(previous)),
                ...series(
                  "Sitzungen",
                  visitDay(data, (row) => row.sessions),
                  visitDay(previous, (row) => row.sessions),
                ),
              ],
            },
          ],
        ),
      );
      addTrendGroups("long-themes", "Wachstum der Themenbereiche");
      addChart(
        trend("long-interest", "Interest-Score über Zeit", [
          {
            label: "Punkte",
            series: series(
              "Interest-Score",
              visitDay(data, interest),
              visitDay(previous, interest),
            ),
          },
        ]),
      );
      if (seo)
        addChart(
          trend("long-seo", "Google-Sichtbarkeit", [
            {
              label: "Impressionen",
              series: series(
                "Impressionen",
                seoDay(data, "impressions"),
                seoDay(previous, "impressions"),
              ),
            },
            {
              label: "Suchklicks",
              series: series("Suchklicks", seoDay(data, "clicks")),
            },
          ]),
        );
      if (shop)
        addChart(
          trend("long-revenue", "Shop-Umsatz über Zeit", [
            {
              label: shop.currency,
              series: series("Umsatz", shopDay(data), shopDay(previous)),
            },
          ]),
        );
      table(
        "growth-width",
        "Wachstumsbreite der wichtigsten Seiten",
        [
          "Seite",
          "Inhaltsgruppe",
          ["Tagesbesucher", "integer"],
          ["Aufrufe", "integer"],
          ["Interest-Score", "decimal"],
        ],
        data.pages,
        (row) => [
          pageLabel(row.host, row.path),
          row.group,
          row.visitors,
          row.views,
          interest(row),
        ],
        { key: (row) => row.name, previous: previous?.pages, limit: 30 },
      );
      break;
    }
    case "insights": {
      scopeNote();
      const articles = data.pages.filter(
        (row) => isArticle(row) && row.visitors >= 20,
      );
      blocks.push(...buildInsights(data, previous, articles));
      addSearch(
        "quick-wins",
        "SEO Quick-Wins · Positionen 4–15",
        seo?.quick_wins ?? [],
        previous?.seo?.quick_wins,
      );
      table(
        "strong-articles",
        "Starke Fachartikel für interne Links",
        ["Seite", ["Tagesbesucher", "integer"], ["Aufrufe", "integer"]],
        articles,
        (row) => [pageLabel(row.host, row.path), row.visitors, row.views],
        { key: (row) => row.name, previous: previous?.pages, limit: 20 },
      );
      addGroups("topic-dynamics");
      table(
        "business-sources",
        "Quellen nach Geschäftsinteresse",
        ["Quelle", ...SESSION],
        data.traffic
          .filter((row) => row.sessions >= 5 && row.interest_count > 0)
          .sort((a, b) => (interest(b) ?? 0) - (interest(a) ?? 0)),
        (row) => [sourceLabel(row.name), ...sessionValues(row)],
        {
          key: (row) => row.name,
          previous: previous?.traffic,
          filter: (row) => ({ type: "source", value: row.name }),
          limit: 20,
        },
      );
      break;
    }
  }
  return { primary, secondary, blocks };
}

function buildInsights(
  data: Period,
  previous: Period | undefined,
  articles: Period["pages"],
) {
  const insights: Note[] = [];
  const add = (
    priority: NonNullable<Note["recommendation"]>["priority"],
    title: string,
    text: string,
    action: string,
  ) =>
    insights.push({
      kind: "note",
      title,
      text,
      recommendation: { priority, action },
    });

  const quickWins = data.seo?.quick_wins ?? [];
  if (quickWins.length) {
    const queries = quickWins
      .slice(0, 3)
      .map(
        ({ query, impressions }) =>
          `„${query}“ (${number(impressions)} Impressionen)`,
      )
      .join(", ");
    add(
      "high",
      "Suchanfragen mit Potenzial",
      `Die Suchanfragen in der Tabelle liegen auf Position 4–15 und unter 1 % Klickrate. Die meisten Impressionen haben ${queries}.`,
      "Ermittle die Zielseiten der führenden Suchanfragen in Search Console. Vergleiche Seitentitel und Beschreibung mit der Suchabsicht und beobachte die Klickrate im nächsten gleich langen Zeitraum.",
    );
  }

  const contact = contactViews(data);
  const contactEvents = data.keys.filter((row) =>
    /^(form_submit|mailto_click|tel_click)$/.test(row.name),
  );
  if (contact >= 20 && !contactEvents.length)
    add(
      "high",
      "Kontakt ohne gemessenes Kontakt-Ereignis",
      `Bei ${number(contact)} Aufrufen von Kontaktseiten wurden in der Auswahl keine Formular-, Mail- oder Telefonereignisse gezählt.`,
      "Teste Formular, Mail- und Telefonlinks auf Mobilgeräten. Prüfe anschließend, ob die jeweilige Aktion als Schlüsselereignis im Bericht erscheint.",
    );

  const largestDrop = data.funnels
    .flatMap((funnel) =>
      funnel.steps.slice(1).flatMap((step, index) => {
        const prior = funnel.steps[index];
        if (
          prior.sessions < 20 ||
          step.conversion_rate === null ||
          step.conversion_rate > 50
        )
          return [];
        return [
          {
            name: funnel.name,
            from: prior,
            to: step,
            loss: 100 - step.conversion_rate,
          },
        ];
      }),
    )
    .sort(
      (a, b) =>
        b.loss - a.loss ||
        b.from.sessions - a.from.sessions ||
        a.name.localeCompare(b.name, "de"),
    )[0];
  if (largestDrop)
    add(
      "high",
      "Größter Trichterabbruch",
      `Im Trichter „${largestDrop.name}“ erreichten ${number(largestDrop.to.sessions)} von ${number(largestDrop.from.sessions)} Sitzungen nach „${largestDrop.from.label}“ den Schritt „${largestDrop.to.label}“. Die Abbruchrate beträgt ${number(largestDrop.loss)} %.`,
      "Spiele beide Schritte auf Mobilgeräten und am Desktop durch. Prüfe Fehlermeldungen und ob beide Stufen in der erwarteten Reihenfolge gemessen werden.",
    );

  const weak = data.referrals.find(
    (r) => r.sessions >= 10 && (bounce(r) ?? 0) >= 95,
  );
  if (weak)
    add(
      "medium",
      "Auffälliger Referral-Traffic",
      `${weak.referrer} auf ${weak.host || "unbekanntem Host"} hatte ${number(weak.sessions)} Sitzungen mit ${number(bounce(weak) ?? 0)} % Absprungrate.`,
      "Prüfe die Einstiegsseiten und die Entwicklung dieser Quelle. Klassifiziere sie erst nach bestätigtem Spam als solche.",
    );

  if (articles.length) {
    const articleSessions = data.entrants
      .filter(isArticle)
      .reduce((sum, row) => sum + row.sessions, 0);
    const articleShare = rate(articleSessions, data.totals.sessions);
    const first = articles[0];
    const blogHosts = new Set(
      articles
        .map(({ host }) => host)
        .filter((host) => /^(insights|blog)\./i.test(host)),
    );
    const serviceHosts = new Set(
      data.pages
        .filter((row) => row.relevant && !isArticle(row))
        .map(({ host }) => host),
    );
    const hostChanges = data.transitions
      .filter(({ from, to }) => blogHosts.has(from) && serviceHosts.has(to))
      .reduce((sum, row) => sum + row.views, 0);
    add(
      "medium",
      "Fachartikel intern verlinken",
      `${pageLabel(first.host, first.path)} erreichte ${number(first.visitors)} Tagesbesucher.${articleShare === null ? "" : ` ${number(articleShare)} % der Sitzungen starteten auf Fachartikeln.`}${blogHosts.size && serviceHosts.size ? ` Gemessen wurden ${number(hostChanges)} Wechsel vom Blog-Host zu Hosts mit Leistungsseiten.` : ""}`,
      "Verlinke aus den stärksten Fachartikeln passende Leistungsseiten oder weiterführende Inhalte. Vergleiche danach Einstiege und Host-Wechsel.",
    );
  }

  const aiSource = "AI Search & Assistants";
  const ai = data.traffic.find((row) => row.name === aiSource)?.sessions ?? 0;
  const aiBefore =
    previous?.traffic.find((row) => row.name === aiSource)?.sessions ?? 0;
  const aiChange = roundDelta(ai, aiBefore);
  const crawls =
    data.quality?.bots
      .filter((row) => row.bot_category === "ai_crawler")
      .reduce((sum, row) => sum + row.hits, 0) ?? 0;
  if (ai || aiBefore || crawls)
    add(
      "low",
      "KI-Sichtbarkeit",
      `${number(ai)} ${ai === 1 ? "Sitzung kam" : "Sitzungen kamen"} über KI-Quellen${aiChange === null ? "" : ` (${aiChange > 0 ? "+" : ""}${number(aiChange)} % im Vergleich)`}. Der Tracker zählte ${number(crawls)} Anfragen von KI-Crawlern.`,
      "Prüfe unter Besucherquellen & KI, welche Inhalte tatsächlich Sitzungen auslösen. Aktualisiere die stärksten Einstiegsseiten mit belegbaren Angaben und passenden internen Links.",
    );

  return insights.length
    ? insights
    : ([
        {
          kind: "note",
          title: "Keine Handlungsempfehlung für diese Auswahl",
          text: "Im ausgewählten Zeitraum wurde für die verfügbaren Daten kein Schwellenwert erreicht.",
        },
      ] satisfies Note[]);
}

function isArticle(row: { group?: string | null; path: string }) {
  return (
    /blog|artikel|articles|insights|ratgeber/i.test(row.group ?? "") ||
    /^\/(?:blog|insights|artikel)(?:\/|$)/i.test(row.path)
  );
}

function contactViews(data: Period) {
  return data.pages
    .filter((row) => /(?:^|\/)(?:kontakt|contact)(?:\/|$)/i.test(row.path))
    .reduce((total, row) => total + row.views, 0);
}
