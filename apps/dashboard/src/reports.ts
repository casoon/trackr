import {
  type Capabilities,
  type Cell,
  type DashboardReport,
  type Format,
  type Metric,
  sourceLabel,
  type Table,
  type Theme,
  VIEWS,
  type ViewId,
} from "@trackr/shared/dashboard";

interface Site {
  id: string;
  name: string;
  domain: string;
  demo: boolean;
}
interface Account {
  role: "admin" | "viewer";
  email: string;
}
interface State {
  view: ViewId;
  site: string;
  period: string;
  from: string;
  to: string;
  compare: string;
  host: string;
  contentGroup: string;
  source: string;
}

const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const siteControl = byId<HTMLSelectElement>("site-control");
const hostControl = byId<HTMLSelectElement>("host-control");
const groupControl = byId<HTMLSelectElement>("group-control");
const sourceControl = byId<HTMLSelectElement>("source-control");
const dates = byId<HTMLSelectElement>("range-control");
const compareControl = byId<HTMLSelectElement>("comparison-control");
const fromControl = byId<HTMLInputElement>("date-from");
const toControl = byId<HTMLInputElement>("date-to");
const customRange = byId("custom-range");
const themeButton = byId<HTMLButtonElement>("theme-button");
const print = byId<HTMLButtonElement>("print-button");
const markdown = byId<HTMLAnchorElement>("markdown-export");
const exportDetails = byId("export-details");
const priorityLabels = { high: "Hoch", medium: "Mittel", low: "Niedrig" };
const heading = byId("report-title");
const dateLabel = byId("report-dates");
const reportBody = byId("report-body");
const status = byId("report-status");
const error = byId("report-error");
const menu = byId<HTMLDetailsElement>("mobile-menu");
const mobile = matchMedia("(max-width: 720px)");
const DAY = 86_400_000;
const periods = ["7", "28", "30", "90", "365", "custom"];
const comparisons = ["none", "previous", "year"];
const filterKeys = ["host", "contentGroup", "source"] as const;
const integer = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat("de-DE", {
  maximumFractionDigits: 1,
  signDisplay: "exceptZero",
});
const dateText = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeZone: "UTC",
});
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
let sites: Site[] = [];
let user: Account | null = null;
let state = fromUrl(document.body.dataset.view as ViewId);
let sessionLoaded = false;
let request: AbortController | undefined;
let lastReport: DashboardReport | undefined;
let optionCache: { key: string; data: Capabilities } | undefined;
let theme: Theme =
  document.documentElement.dataset.theme === "dark" ? "dark" : "light";

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
) {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
}

function readDate(value: string | null, fallback: string) {
  return value &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value))
    ? value
    : fallback;
}
function fromUrl(fallback: ViewId): State {
  const url = new URL(location.href);
  const view =
    VIEWS.find(({ path }) => path === url.pathname)?.id ??
    (url.pathname === "/behavior/" ? "content" : fallback);
  const params = url.searchParams;
  const selected = params.get("period") ?? (params.has("from") ? "custom" : "");
  const period = periods.includes(selected)
    ? selected
    : view === "growth"
      ? "90"
      : "30";
  const today = dayOf(Date.now());
  const to = readDate(params.get("to"), today);
  const from = readDate(
    params.get("from"),
    dayOf(Date.parse(to) - ((Number(period) || 30) - 1) * DAY),
  );
  const compare = params.get("compare") ?? "previous";
  return {
    view,
    period,
    from,
    to,
    compare: comparisons.includes(compare) ? compare : "previous",
    site: params.get("site") ?? "",
    host: params.get("host") ?? "",
    contentGroup: params.get("contentGroup") ?? "",
    source: params.get("source") ?? "",
  };
}

function pathFor(next: State) {
  const params = new URLSearchParams({
    site: next.site,
    period: next.period,
    from: next.from,
    to: next.to,
    compare: next.compare,
  });
  for (const filter of filterKeys)
    if (next[filter]) params.set(filter, next[filter]);
  const path = VIEWS.find(({ id }) => id === next.view)?.path ?? "/";
  return `${path}?${params}`;
}

function resetPeriod(period: string, through = dayOf(Date.now())) {
  return {
    period,
    from: dayOf(Date.parse(through) - (Number(period) - 1) * DAY),
    to: through,
  };
}

function stateForView(view: ViewId): State {
  return { ...state, view };
}

async function json<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  if (!response.ok) {
    const data: { error?: string } = await response.json().catch(() => ({}));
    throw new Error(data.error || "Der Bericht konnte nicht geladen werden.");
  }
  return response.json() as Promise<T>;
}

function reportArgs(next: State, printMode = false) {
  const query = new URLSearchParams({
    from: next.from,
    to: next.to,
    compare: next.compare,
    theme: printMode ? "light" : theme,
    variant: printMode ? "print" : mobile.matches ? "mobile" : "desktop",
  });
  for (const filter of filterKeys)
    if (next[filter]) query.set(filter, next[filter]);
  return query;
}
const reportUrl = (next: State, printMode = false) =>
  `/api/dashboard/${encodeURIComponent(next.site)}/${next.view}?${reportArgs(next, printMode)}`;

function fillSelect(
  select: HTMLSelectElement,
  values: { id: string; label: string }[],
  selected: string,
  all?: string,
) {
  const options = all === undefined ? [] : [new Option(all, "")];
  for (const { label, id } of values) options.push(new Option(label, id));
  if (selected && !values.some(({ id }) => id === selected))
    options.push(new Option(selected, selected));
  select.replaceChildren(...options);
  select.value = selected;
}

function syncForm(caps?: Capabilities) {
  siteControl.value = state.site;
  dates.value = state.period;
  fromControl.value = state.from;
  toControl.value = state.to;
  compareControl.value = state.compare;
  customRange.hidden = state.period !== "custom";
  if (!caps) return;
  byId("host-wrap").hidden = !caps.capabilities.multiHost;
  byId("group-wrap").hidden = !caps.capabilities.contentGroups;
  fillSelect(
    hostControl,
    caps.hosts.map((id) => ({ id, label: id })),
    state.host,
    "Alle Hosts",
  );
  fillSelect(
    groupControl,
    caps.groups.map((id) => ({ id, label: id })),
    state.contentGroup,
    "Alle Gruppen",
  );
  fillSelect(
    sourceControl,
    caps.sources.map((id) => ({ id, label: sourceLabel(id) })),
    state.source,
    "Alle Quellen",
  );
  const chips = filterKeys
    .filter((filter) => state[filter])
    .map((filter) => {
      const label =
        filter === "source" ? sourceLabel(state[filter]) : state[filter];
      const button = node("button", `${label} ×`);
      button.type = "button";
      button.setAttribute("aria-label", `Filter ${label} entfernen`);
      button.addEventListener("click", () =>
        change({ ...state, [filter]: "" }),
      );
      return button;
    });
  byId("active-filters").replaceChildren(...chips);
}

function showNavigation(caps: Capabilities) {
  for (const container of [byId("report-nav"), byId("mobile-nav")]) {
    const nav = new Map<string, HTMLElement>();
    for (const item of VIEWS) {
      if (!caps.views.includes(item.id)) continue;
      let group = nav.get(item.section);
      if (!group) {
        group = node("section", undefined, "nav-group");
        group.append(node("h2", item.section));
        nav.set(item.section, group);
      }
      const link = node("a", item.title);
      link.href = pathFor(stateForView(item.id));
      link.dataset.viewLink = item.id;
      if (state.view === item.id) link.setAttribute("aria-current", "page");
      group.append(link);
    }
    container.replaceChildren(...nav.values());
  }
  for (const link of document.querySelectorAll<HTMLAnchorElement>(".brand"))
    link.href = pathFor(stateForView("overview"));
}

function accountLinks() {
  for (const container of [byId("account-desktop"), byId("account-mobile")]) {
    const box = node("div", undefined, "account-links");
    if (!user) {
      const signIn = node("a", "Anmelden");
      signIn.href = "/login/";
      box.append(signIn);
    } else {
      if (user.role === "admin") {
        const admin = node("a", "Administration");
        admin.href = "/admin/";
        box.append(admin);
      }
      box.append(node("p", user.email));
      for (const everywhere of [false, true]) {
        const button = node(
          "button",
          everywhere ? "Überall abmelden" : "Abmelden",
        );
        button.type = "button";
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            const response = await fetch(
              everywhere ? "/api/auth/logout-all" : "/api/auth/logout",
              { method: "POST" },
            );
            if (!response.ok) throw new Error();
            location.assign("/");
          } catch {
            button.disabled = false;
            error.textContent = "Abmelden war nicht möglich.";
            error.hidden = false;
          }
        });
        box.append(button);
      }
    }
    container.replaceChildren(box);
  }
}

function valueText(cell: Cell, format?: Format, currency?: string) {
  if (cell === null) return "–";
  if (typeof cell === "string") return cell;
  switch (format) {
    case "currency":
      return currency && /^[A-Z]{3}$/.test(currency)
        ? new Intl.NumberFormat("de-DE", {
            style: "currency",
            currency,
          }).format(cell)
        : decimal.format(cell);
    case "percent":
      return `${decimal.format(cell)} %`;
    case "decimal":
      return decimal.format(cell);
    case "seconds":
      return `${integer.format(Math.floor(Math.round(cell) / 60))}:${String(Math.round(cell) % 60).padStart(2, "0")}`;
    default:
      return integer.format(cell);
  }
}

function deltaBadge(delta: number, better: Metric["better"] = "higher") {
  const badge = node("span", `${signed.format(delta)} %`, "delta");
  if (delta !== 0)
    badge.dataset.trend = delta > 0 === (better === "higher") ? "good" : "bad";
  badge.setAttribute(
    "aria-label",
    `${badge.textContent} gegenüber dem Vergleichszeitraum`,
  );
  return badge;
}

function chartContent(html: string, className: string) {
  const wrapper = node("div", undefined, className);
  // The application supplies only Chartlet output from server-defined specs.
  const template = document.createElement("template");
  template.innerHTML = html;
  wrapper.append(template.content);
  return wrapper;
}

function metricCard(metric: Metric) {
  const card = node("div", undefined, "kpi");
  card.append(node("h2", metric.label));
  const amount = node("div", undefined, "kpi-value");
  const value = node(
    "strong",
    valueText(metric.value, metric.format, metric.currency),
  );
  if (metric.value === null)
    value.setAttribute("aria-label", "Nicht verfügbar");
  amount.append(value);
  if (metric.delta !== null && metric.delta !== undefined)
    amount.append(deltaBadge(metric.delta, metric.better));
  card.append(amount);
  if (metric.chart) card.append(chartContent(metric.chart.html, "kpi-spark"));
  if (metric.hint) card.append(node("p", metric.hint, "kpi-hint"));
  return card;
}

function tableContent(table: Table, headingId: string, printing: boolean) {
  if (!table.rows.length)
    return node("p", "Keine Werte für diese Auswahl.", "no-rows");
  const scroll = node("div", undefined, "table-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-labelledby", headingId);
  const element = node("table", undefined, "analytics-table");
  const caption = node("caption", table.title, "visually-hidden");
  element.append(caption);
  const header = node("thead");
  const headerRow = node("tr");
  const body = node("tbody");
  let column = -1;
  let reverse = false;
  let page = 0;
  const pageSize = printing ? table.rows.length : 25;
  const pager = node("nav", undefined, "table-pager");
  pager.setAttribute("aria-label", `Seiten für ${table.title}`);
  const back = node("button", "Zurück", "tool-button");
  const forward = node("button", "Weiter", "tool-button");
  back.type = "button";
  forward.type = "button";
  const pageStatus = node("span");
  pageStatus.setAttribute("role", "status");
  pager.append(back, pageStatus, forward);
  const headings: HTMLTableCellElement[] = [];
  const buttons: HTMLButtonElement[] = [];
  const barCol = table.columns.findIndex(
    ({ format }) => format === "integer" || format === "currency",
  );
  const max =
    barCol >= 0
      ? table.rows.reduce(
          (max, row) => Math.max(max, Number(row.cells[barCol]) || 0),
          0,
        )
      : 0;

  function update() {
    const rows = [...table.rows];
    if (column >= 0) {
      rows.sort((a, b) => {
        const x = a.cells[column];
        const y = b.cells[column];
        if (x === null) return y === null ? 0 : 1;
        if (y === null) return -1;
        const order =
          typeof x === "number" && typeof y === "number"
            ? x - y
            : String(x).localeCompare(String(y), "de");
        return reverse ? -order : order;
      });
    }
    for (const [index, cell] of headings.entries()) {
      cell.removeAttribute("aria-sort");
      buttons[index].textContent = table.columns[index].label;
      if (column === index) {
        cell.setAttribute("aria-sort", reverse ? "descending" : "ascending");
        const arrow = node("span", reverse ? " ↓" : " ↑");
        arrow.setAttribute("aria-hidden", "true");
        buttons[index].append(arrow);
      }
    }
    const first = page * pageSize;
    const last = Math.min(first + pageSize, rows.length);
    back.disabled = !page;
    forward.disabled = last >= rows.length;
    pageStatus.textContent = `${integer.format(first + 1)}–${integer.format(last)} von ${integer.format(rows.length)}`;
    body.replaceChildren(
      ...rows.slice(first, last).map(({ cells, delta, filter }) => {
        const tr = node("tr");
        for (const [index, cell] of cells.entries()) {
          const options = table.columns[index];
          const td = node(index === 0 ? "th" : "td");
          if (index === 0) td.scope = "row";
          if (options?.format) td.classList.add("num");
          const text = valueText(cell, options?.format, table.currency);
          if (!index && filter) {
            const button = node("button", text, "filter-link");
            button.type = "button";
            button.title = `Nach ${filter.value} filtern`;
            button.addEventListener("click", () =>
              change({ ...state, [filter.type]: filter.value }),
            );
            td.append(button);
          } else td.append(text);
          if (
            index === barCol &&
            max > 0 &&
            typeof cell === "number" &&
            cell > 0
          ) {
            const bar = node("span", undefined, "row-share");
            bar.setAttribute("aria-hidden", "true");
            bar.style.inlineSize = `${(100 * cell) / max}%`;
            td.append(bar);
          }
          const changeValue = delta?.[index];
          if (changeValue !== null && changeValue !== undefined)
            td.append(
              deltaBadge(
                changeValue,
                /position|abbruch|ohne interaktion|absprungrate/.test(
                  options.label.toLowerCase(),
                )
                  ? "lower"
                  : "higher",
              ),
            );
          tr.append(td);
        }
        return tr;
      }),
    );
  }

  for (const [index, col] of table.columns.entries()) {
    const th = node("th");
    th.scope = "col";
    if (col.format) th.classList.add("num");
    const button = node("button", col.label, "sort-control");
    button.type = "button";
    button.addEventListener("click", () => {
      reverse = column === index ? !reverse : Boolean(col.format);
      column = index;
      page = 0;
      update();
    });
    headings.push(th);
    buttons.push(button);
    th.append(button);
    headerRow.append(th);
  }
  header.append(headerRow);
  update();
  element.append(header, body);
  scroll.append(element);
  const container = node("div");
  container.append(scroll);
  if (table.rows.length > pageSize) {
    back.addEventListener("click", () => {
      page--;
      update();
    });
    forward.addEventListener("click", () => {
      page++;
      update();
    });
    container.append(pager);
  }
  return container;
}

function display(report: DashboardReport, printing = false) {
  const content = document.createDocumentFragment();
  for (const [className, metrics] of [
    ["kpi-strip", report.primary],
    ["secondary-strip", report.secondary],
  ] as const) {
    if (!metrics.length) continue;
    const strip = node("div", undefined, className);
    strip.append(...metrics.map(metricCard));
    content.append(strip);
  }
  const blocks = node("div", undefined, "blocks");
  for (const [index, block] of report.blocks.entries()) {
    const card = node("section", undefined, `block block-${block.kind}`);
    const title = node("h2", block.title);
    title.id = `report-block-${index}`;
    card.setAttribute("aria-labelledby", title.id);
    card.append(title);
    if (block.kind === "note") {
      if (block.recommendation) {
        card.classList.add("block-recommendation");
        card.append(
          node(
            "p",
            `Priorität ${priorityLabels[block.recommendation.priority]}`,
            "recommendation-priority",
          ),
        );
      }
      card.append(node("p", block.text));
      if (block.recommendation) {
        const next = node("p", undefined, "recommendation-action");
        next.append(
          node("strong", "Empfehlung"),
          ` ${block.recommendation.action}`,
        );
        card.append(next);
      }
    } else {
      if (block.note) card.append(node("p", block.note, "panel-note"));
      card.append(
        block.kind === "chart"
          ? chartContent(block.html, "chart-content")
          : tableContent(block, title.id, printing),
      );
    }
    blocks.append(card);
  }
  if (report.blocks.length) content.append(blocks);
  if (!report.blocks.length && !report.primary.length)
    content.append(
      node("p", "Keine Daten für diesen Zeitraum.", "empty-report"),
    );
  reportBody.replaceChildren(content);
}

function setHeader() {
  const page = VIEWS.find(({ id }) => id === state.view);
  heading.textContent = page?.title ?? "Übersicht";
  document.title = `${heading.textContent} · trackr`;
  const site = sites.find(({ id }) => id === state.site);
  byId("heading-site").textContent = site
    ? site.demo
      ? `${site.name} · Live-Demo`
      : site.name
    : "";
  dateLabel.textContent =
    state.from <= state.to
      ? dateText.formatRange(new Date(state.from), new Date(state.to))
      : "";
}

function setTheme() {
  document.documentElement.dataset.theme = theme;
  themeButton.setAttribute("aria-pressed", String(theme === "dark"));
}

function change(next: State, focus = false) {
  state = next;
  history.pushState(null, "", pathFor(state));
  void load(focus);
}

async function load(focus = false) {
  request?.abort();
  const active = new AbortController();
  request = active;
  const { signal } = active;
  error.hidden = true;
  print.disabled = true;
  markdown.hidden = true;
  status.textContent = "Bericht wird geladen …";
  reportBody.setAttribute("aria-busy", "true");
  syncForm();
  try {
    if (!sessionLoaded) {
      [sites, user] = await Promise.all([
        json<Site[]>("/api/sites", signal),
        fetch("/api/auth/me", { signal }).then(async (res) => {
          if (res.status === 401) return null;
          if (!res.ok)
            throw new Error("Die Anmeldung konnte nicht geprüft werden.");
          return res.json() as Promise<Account>;
        }),
      ]);
      sessionLoaded = true;
      if (!sites.length) {
        location.replace(user?.role === "admin" ? "/admin/" : "/login/");
        return;
      }
      accountLinks();
    }
    if (!sites.some(({ id }) => id === state.site)) {
      state = {
        ...state,
        site: sites[0].id,
        host: "",
        contentGroup: "",
        source: "",
      };
      history.replaceState(null, "", pathFor(state));
    }
    fillSelect(
      siteControl,
      sites.map(({ id, name, domain }) => ({ id, label: name || domain })),
      state.site,
    );
    setHeader();
    const key = `${state.site}/${state.from}/${state.to}`;
    const parameters = new URLSearchParams({ from: state.from, to: state.to });
    const caps =
      optionCache?.key === key
        ? optionCache.data
        : await json<Capabilities>(
            `/api/sites/${encodeURIComponent(state.site)}/capabilities?${parameters}`,
            signal,
          );
    if (signal.aborted) return;
    optionCache = { key, data: caps };
    if (
      !caps.views.includes(state.view) ||
      (!caps.capabilities.multiHost && state.host) ||
      (!caps.capabilities.contentGroups && state.contentGroup)
    ) {
      state = {
        ...state,
        view: caps.views.includes(state.view) ? state.view : "overview",
        host: caps.capabilities.multiHost ? state.host : "",
        contentGroup: caps.capabilities.contentGroups ? state.contentGroup : "",
      };
      history.replaceState(null, "", pathFor(state));
      setHeader();
    }
    showNavigation(caps);
    syncForm(caps);
    const report = await json<DashboardReport>(reportUrl(state), signal);
    if (signal.aborted) return;
    lastReport = report;
    display(report);
    if (report.comparison) {
      dateLabel.textContent += ` · Vergleich ${dateText.formatRange(new Date(report.comparison.from), new Date(report.comparison.to))}`;
    }
    status.textContent = "";
    print.disabled = false;
    markdown.href = `${reportUrl(state)}&format=markdown`;
    markdown.hidden = false;
    if (focus) heading.focus();
  } catch (reason) {
    if (signal.aborted) return;
    status.textContent = "";
    reportBody.replaceChildren();
    error.textContent =
      reason instanceof Error
        ? reason.message
        : "Der Bericht konnte nicht geladen werden.";
    error.hidden = false;
  } finally {
    if (!signal.aborted) reportBody.setAttribute("aria-busy", "false");
  }
}

byId<HTMLFormElement>("report-filters").addEventListener("submit", (event) => {
  event.preventDefault();
  if (
    !fromControl.value ||
    !toControl.value ||
    fromControl.value > toControl.value ||
    Date.parse(toControl.value) - Date.parse(fromControl.value) >= 366 * DAY
  ) {
    error.textContent =
      "Wählen Sie einen gültigen Zeitraum mit höchstens 366 Tagen.";
    error.hidden = false;
    return;
  }
  change({
    ...state,
    period: "custom",
    from: fromControl.value,
    to: toControl.value,
  });
});
dates.addEventListener("change", () => {
  customRange.hidden = dates.value !== "custom";
  if (dates.value !== "custom")
    change({ ...state, ...resetPeriod(dates.value) });
  else fromControl.focus();
});
siteControl.addEventListener("change", () => {
  optionCache = undefined;
  change({
    ...state,
    site: siteControl.value,
    host: "",
    contentGroup: "",
    source: "",
  });
});
compareControl.addEventListener("change", () =>
  change({ ...state, compare: compareControl.value }),
);
for (const [type, control] of [
  ["host", hostControl],
  ["contentGroup", groupControl],
  ["source", sourceControl],
] as const) {
  control.addEventListener("change", () =>
    change({ ...state, [type]: control.value }),
  );
}
themeButton.addEventListener("click", () => {
  theme = theme === "dark" ? "light" : "dark";
  try {
    localStorage.setItem("trackr-theme", theme);
  } catch {}
  setTheme();
  void load();
});
print.addEventListener("click", async () => {
  print.disabled = true;
  const original = lastReport;
  const active = request;
  const selection = state;
  let prepared = false;
  try {
    const report = await json<DashboardReport>(
      reportUrl(selection, true),
      active?.signal,
    );
    if (active?.signal.aborted || selection !== state) return;
    const filters = [
      selection.host && `Einstiegshost ${selection.host}`,
      selection.contentGroup && `Einstiegsgruppe ${selection.contentGroup}`,
      selection.source && `Besucherquelle ${sourceLabel(selection.source)}`,
    ].filter(Boolean);
    exportDetails.textContent = [
      `Erstellt am ${dateText.format(new Date())}`,
      ...filters,
    ].join(" · ");
    display(report, true);
    prepared = true;
    window.print();
  } catch (reason) {
    if (active?.signal.aborted) return;
    error.textContent =
      reason instanceof Error
        ? reason.message
        : "Der PDF-Bericht konnte nicht geladen werden.";
    error.hidden = false;
  } finally {
    if (prepared) exportDetails.textContent = "";
    if (selection === state && active === request) {
      if (prepared && original) display(original);
      print.disabled = false;
    }
  }
});
document.addEventListener("click", (event) => {
  if (
    event.button ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey
  )
    return;
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest<HTMLAnchorElement>("[data-view-link]");
  if (!link) return;
  const view = VIEWS.find(({ id }) => id === link.dataset.viewLink)?.id;
  if (!view || !state.site) return;
  event.preventDefault();
  menu.open = false;
  change(stateForView(view), true);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu.open) {
    menu.open = false;
    menu.querySelector("summary")?.focus();
  }
});
addEventListener("popstate", () => {
  state = fromUrl("overview");
  void load(true);
});
mobile.addEventListener("change", () => {
  if (sessionLoaded) void load();
});
setTheme();
void load();
