export const VIEWS = [
  { id: "overview", path: "/", title: "Übersicht", section: "Überblick" },
  { id: "growth", path: "/growth/", title: "Wachstum", section: "Überblick" },
  {
    id: "insights",
    path: "/insights/",
    title: "Erkenntnisse",
    section: "Überblick",
  },
  {
    id: "content",
    path: "/content/",
    title: "Seiten & Inhalte",
    section: "Inhalte",
  },
  {
    id: "topics",
    path: "/topics/",
    title: "Themen & Interessen",
    section: "Inhalte",
  },
  {
    id: "conversions",
    path: "/conversions/",
    title: "Konversion & Trichter",
    section: "Inhalte",
  },
  {
    id: "sources",
    path: "/sources/",
    title: "Besucherquellen & KI",
    section: "Akquise",
  },
  {
    id: "ecommerce",
    path: "/ecommerce/",
    title: "E-Commerce & Shop",
    section: "Akquise",
  },
  { id: "seo", path: "/seo/", title: "SEO & Suche", section: "Akquise" },
  {
    id: "quality",
    path: "/quality/",
    title: "Qualität & Bots",
    section: "Technik",
  },
] as const;

export type ViewId = (typeof VIEWS)[number]["id"];
export type Filter = "host" | "contentGroup" | "source";
export type Theme = "light" | "dark";

export interface Capabilities {
  siteId: string;
  hosts: string[];
  groups: string[];
  sources: string[];
  views: ViewId[];
  capabilities: {
    multiHost: boolean;
    contentGroups: boolean;
    intentScoring: boolean;
    keyEvents: boolean;
    funnels: boolean;
    ecommerce: boolean;
    searchConsole: boolean;
    aiTraffic: boolean;
    paidCampaigns: boolean;
    botTelemetry: boolean;
  };
}

export type Format = "integer" | "decimal" | "percent" | "seconds" | "currency";
export type Cell = string | number | null;
export interface DataRow {
  cells: Cell[];
  filter?: { type: Filter; value: string };
  delta?: (number | null)[];
}
export interface Table {
  kind: "table";
  id: string;
  title: string;
  columns: { label: string; format?: Format }[];
  rows: DataRow[];
  currency?: string;
  note?: string;
}
export interface Chart {
  kind: "chart";
  id: string;
  title: string;
  html: string;
  note?: string;
}
export interface Metric {
  label: string;
  value: number | null;
  format?: Format;
  delta?: number | null;
  better?: "lower" | "higher";
  currency?: string;
  chart?: Chart;
  hint?: string;
}
export interface Note {
  kind: "note";
  title: string;
  text: string;
  recommendation?: { priority: "high" | "medium" | "low"; action: string };
}
export type Block = Table | Chart | Note;
export interface DashboardReport {
  view: ViewId;
  from: string;
  to: string;
  comparison?: { from: string; to: string };
  primary: Metric[];
  secondary: Metric[];
  blocks: Block[];
}

const SOURCE_LABELS: Record<string, string> = {
  "AI Search & Assistants": "KI-Suche & Assistenten",
  "Google Organic Search": "Organische Google-Suche",
  "Other Search Engines": "Andere Suchmaschinen",
  "Paid Campaigns": "Bezahlte Kampagnen",
  "Social Media": "Social Media",
  Direct: "Direkte Zugriffe",
  "External Referrals": "Externe Verlinkungen",
  Other: "Sonstige Quellen",
};
export const sourceLabel = (key: string) => SOURCE_LABELS[key] ?? key;
