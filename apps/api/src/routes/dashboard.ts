import type { ChartVariant, RenderChart } from "@trackr/shared/charts";
import {
  type Block,
  type Chart,
  type DashboardReport,
  type Theme,
  VIEWS,
  type ViewId,
} from "@trackr/shared/dashboard";
import { type Context, Hono } from "hono";
import { mayRead } from "../auth";
import {
  dashboardPeriod,
  dateOf,
  type Filters,
  reportRange,
} from "../dashboard-data";
import { dashboardMarkdown } from "../dashboard-markdown";
import { buildView } from "../dashboard-views";
import type { AppEnv } from "../db";
import { comparisonRange } from "./comparison";

export const dashboard = new Hono<AppEnv>();
export const charts = new Hono<AppEnv>();
export const insights = new Hono<AppEnv>();
const HEADERS = { "Cache-Control": "private, max-age=60", Vary: "Cookie" };

export function canReadSearchConsole(
  c: Context<AppEnv>,
  siteId: string,
): boolean {
  const { user } = c.var;
  return Boolean(
    user && (user.role === "admin" || user.site_ids.includes(siteId)),
  );
}

async function loadView(c: Context<AppEnv>, siteId: string, view: ViewId) {
  const store = c.var.store;
  const site = await store.getSite(siteId);
  if (!site) return c.json({ error: "Website nicht gefunden." }, 404);
  const now = Date.now();
  const range = reportRange(c.req.query(), view, now);
  const filters: Filters = {
    host: c.req.query("host") || undefined,
    group: c.req.query("contentGroup") || undefined,
    source: c.req.query("source") || undefined,
  };
  if (
    !range ||
    Object.values(filters).some((filter) => filter && filter.length > 253)
  ) {
    return c.json({ error: "Der Zeitraum oder Filter ist ungültig." }, 400);
  }
  const availability = await store.dashboardAvailability(siteId);
  const privateData = canReadSearchConsole(c, siteId);
  if (
    view === "seo" &&
    (!privateData || !(await store.gscPublicConfig(siteId)))
  ) {
    return c.json(
      { error: "Search Console ist für diese Website nicht verfügbar." },
      404,
    );
  }
  const optionalData =
    view === "overview" || view === "growth" || view === "insights";
  const needs = {
    seo: privateData && (optionalData || view === "seo"),
    ecommerce: availability.ecommerce && (optionalData || view === "ecommerce"),
    funnels:
      view === "conversions" || view === "ecommerce" || view === "insights",
    quality: view === "quality" || view === "insights",
    behavior: view === "content",
    insights: view === "insights",
  };
  const before = comparisonRange(range, c.req.query("compare"));
  const [current, previous] = await Promise.all([
    dashboardPeriod(store, site, range, filters, needs, now),
    before && before.from >= 0
      ? dashboardPeriod(store, site, before, filters, needs, now)
      : undefined,
  ]);
  const theme: Theme = c.req.query("theme") === "dark" ? "dark" : "light";
  const variant: ChartVariant =
    c.req.query("variant") === "mobile"
      ? "mobile"
      : c.req.query("variant") === "print"
        ? "print"
        : "desktop";
  const shift = before && previous ? range.from - before.from : 0;
  return {
    ...buildView(view, current, previous, theme, range, shift),
    view,
    siteName: site.name,
    filters,
    variant,
    from: dateOf(range.from),
    to: dateOf(range.to),
    comparison:
      before && previous
        ? { from: dateOf(before.from), to: dateOf(before.to) }
        : undefined,
  };
}

type ChartDraft = Extract<
  Exclude<Awaited<ReturnType<typeof loadView>>, Response>["blocks"][number],
  { kind: "chart" }
>;

function render(
  renderer: RenderChart,
  draft: ChartDraft,
  variant: ChartVariant,
  prefix: string,
  format?: "svg" | "html",
) {
  const { spec, sparkline, ...chart } = draft;
  const requested = format ?? (sparkline ? "svg" : "html");
  return {
    ...chart,
    html: renderer(spec, {
      format: requested,
      // Chartlet's HTML contains the desktop and mobile SVGs plus the data table.
      variant:
        requested === "html" || (sparkline && variant === "mobile")
          ? "desktop"
          : variant,
      idPrefix: prefix,
      styles: format === "html" ? "inline" : "external",
    }),
  };
}

dashboard.get("/:siteId/:view", async (c) => {
  const { siteId, view: requested } = c.req.param();
  const view = VIEWS.find(({ id }) => id === requested)?.id;
  if (!view || !mayRead(c, siteId))
    return c.json({ error: "Ansicht nicht gefunden." }, 404);
  const result = await loadView(c, siteId, view);
  if (result instanceof Response) return result;
  if (c.req.query("format") === "markdown") {
    return new Response(
      dashboardMarkdown({
        ...result,
        site: result.siteName,
        title: VIEWS.find(({ id }) => id === view)?.title ?? view,
      }),
      {
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Content-Disposition": `attachment; filename="trackr-${view}-${result.from}-${result.to}.md"`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          Vary: "Cookie",
        },
      },
    );
  }
  const renderer = c.env.CHART_RENDERER;
  if (!renderer)
    return c.json({ error: "Diagramme sind derzeit nicht verfügbar." }, 503);
  let next = 0;
  const renderChart = (draft: ChartDraft): Chart =>
    render(renderer, draft, result.variant, `tr-${view}-${next++}`);
  const primary = result.primary.map(({ chart, ...metric }) => ({
    ...metric,
    chart: chart && safeChart(renderChart, chart),
  }));
  const secondary = result.secondary.map(({ chart, ...metric }) => ({
    ...metric,
    chart: chart && safeChart(renderChart, chart),
  }));
  const blocks: Block[] = result.blocks.map((block) =>
    block.kind === "chart"
      ? (safeChart(renderChart, block) ?? {
          kind: "note",
          title: block.title,
          text: "Das Diagramm konnte nicht erstellt werden.",
        })
      : block,
  );
  return c.json(
    {
      view,
      from: result.from,
      to: result.to,
      comparison: result.comparison,
      primary,
      secondary,
      blocks,
    } satisfies DashboardReport,
    { headers: HEADERS },
  );
});

insights.get("/:siteId", async (c) => {
  const { siteId } = c.req.param();
  if (!mayRead(c, siteId))
    return c.json({ error: "Website nicht gefunden." }, 404);
  const result = await loadView(c, siteId, "insights");
  if (result instanceof Response) return result;
  const { siteName: _siteName, filters: _filters, ...report } = result;
  return c.json(report, { headers: HEADERS });
});

function safeChart(
  renderChart: (draft: ChartDraft) => Chart,
  draft: ChartDraft,
): Chart | undefined {
  try {
    return renderChart(draft);
  } catch (error) {
    // IDs are controlled by the view; renderer errors can contain labels from reports.
    console.error(
      "Trackr chart failed",
      draft.id,
      error instanceof Error ? error.name : "Unknown",
    );
    return undefined;
  }
}

charts.get("/:siteId/:key", async (c) => {
  const { siteId, key } = c.req.param();
  const view = VIEWS.find(
    ({ id }) => id === (c.req.query("view") ?? "overview"),
  )?.id;
  if (!view || !mayRead(c, siteId))
    return c.json({ error: "Diagramm nicht gefunden." }, 404);
  const result = await loadView(c, siteId, view);
  if (result instanceof Response) return result;
  const chart = [
    ...result.blocks.filter(
      (block): block is ChartDraft => block.kind === "chart",
    ),
    ...result.primary.flatMap((metric) => (metric.chart ? [metric.chart] : [])),
  ].find(({ id }) => id === key);
  if (!chart) return c.json({ error: "Diagramm nicht gefunden." }, 404);
  if (c.req.query("format") === "spec")
    return c.json(chart.spec, { headers: HEADERS });
  const renderer = c.env.CHART_RENDERER;
  if (!renderer)
    return c.json({ error: "Diagramme sind derzeit nicht verfügbar." }, 503);
  const format = c.req.query("format") === "svg" ? "svg" : "html";
  const rendered = safeChart(
    (draft) =>
      render(renderer, draft, result.variant, `tr-${view}-chart`, format),
    chart,
  );
  if (!rendered)
    return c.json({ error: "Das Diagramm konnte nicht erstellt werden." }, 500);
  return new Response(rendered.html, {
    headers: {
      ...HEADERS,
      "Content-Type":
        format === "svg"
          ? "image/svg+xml; charset=utf-8"
          : "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
});
