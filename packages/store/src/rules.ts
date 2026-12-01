import {
  type ChannelInput,
  detailedSource,
  hostAllowed,
} from "@casoon/trackr/server";
import type {
  GscQueryRule,
  GscQueryType,
  GscThresholds,
} from "./search-console.js";

export interface ContentRule {
  name: string;
  pattern: string;
  priority: number;
  businessRelevant: boolean;
}

export interface IntentRule {
  name: string;
  pattern: string;
  priority: number;
}

export interface InterestWeight {
  pattern: string;
  score: number;
  priority: number;
}

export interface KeyEventRule {
  eventName: string;
  label: string;
  category: string;
}

export interface FunnelStep {
  label: string;
  type: "pageview" | "event" | "ecommerce";
  match: string[];
  field?: "content_group";
}

export interface FunnelRule {
  id: string;
  name: string;
  steps: FunnelStep[];
}

export interface SiteRules {
  content_groups: ContentRule[];
  intent_rules: IntentRule[];
  interest_weights: InterestWeight[];
  key_events: KeyEventRule[];
  funnels: FunnelRule[];
  source_overrides?: { label: string; sources: string[] }[];
  query_types?: GscQueryRule[];
  seo_thresholds?: GscThresholds;
}

export interface StoredRules extends Omit<SiteRules, "funnels"> {
  funnels: (FunnelRule & { revision: string })[];
}

const SHOP_EVENTS = ["product_view", "add_to_cart", "checkout", "purchase"];
export const SHOP_FUNNEL: StoredRules["funnels"][number] = {
  id: "shop",
  revision: "standard-1",
  name: "Shop checkout",
  steps: SHOP_EVENTS.map((name, index) => ({
    label: ["Product view", "Add to cart", "Checkout", "Purchase"][index],
    type: "ecommerce",
    match: [name],
  })),
};

const STANDARD_EVENTS: KeyEventRule[] = [
  { eventName: "form_submit", label: "Form submission", category: "lead" },
  { eventName: "mailto_click", label: "Email click", category: "lead" },
  { eventName: "tel_click", label: "Phone click", category: "lead" },
  { eventName: "purchase", label: "Purchase", category: "commerce" },
];

const MINIMAL: SiteRules = {
  content_groups: [],
  intent_rules: [],
  interest_weights: [],
  key_events: STANDARD_EVENTS,
  funnels: [],
};

const LEAD_EVENTS = ["form_submit", "mailto_click", "tel_click"];
const B2B: SiteRules = {
  content_groups: [
    {
      name: "Articles",
      pattern: "/blog*",
      priority: 100,
      businessRelevant: false,
    },
    {
      name: "Articles",
      pattern: "/insights*",
      priority: 100,
      businessRelevant: false,
    },
    {
      name: "Services",
      pattern: "/leistungen*",
      priority: 100,
      businessRelevant: true,
    },
    {
      name: "Services",
      pattern: "/services*",
      priority: 100,
      businessRelevant: true,
    },
    {
      name: "Contact",
      pattern: "/kontakt*",
      priority: 100,
      businessRelevant: true,
    },
    {
      name: "Contact",
      pattern: "/contact*",
      priority: 100,
      businessRelevant: true,
    },
  ],
  intent_rules: [
    { name: "Contact intent", pattern: "/kontakt*", priority: 100 },
    { name: "Contact intent", pattern: "/contact*", priority: 100 },
    { name: "Commercial interest", pattern: "/preise*", priority: 80 },
    { name: "Commercial interest", pattern: "/referenzen*", priority: 70 },
    { name: "Service interest", pattern: "/leistungen*", priority: 60 },
    { name: "Service interest", pattern: "/services*", priority: 60 },
    { name: "Reading", pattern: "/blog*", priority: 30 },
    { name: "Reading", pattern: "/insights*", priority: 30 },
  ],
  interest_weights: [
    { pattern: "/kontakt*", priority: 100, score: 100 },
    { pattern: "/contact*", priority: 100, score: 100 },
    { pattern: "/preise*", priority: 80, score: 80 },
    { pattern: "/referenzen*", priority: 70, score: 70 },
    { pattern: "/leistungen*", priority: 60, score: 60 },
    { pattern: "/services*", priority: 60, score: 60 },
    { pattern: "/architektur*", priority: 45, score: 45 },
    { pattern: "/blog*", priority: 30, score: 30 },
    { pattern: "/insights*", priority: 30, score: 30 },
    { pattern: "/*", priority: 0, score: 15 },
  ],
  key_events: STANDARD_EVENTS,
  funnels: [
    {
      id: "lead",
      name: "Content to contact",
      steps: [
        {
          label: "Article",
          type: "pageview",
          field: "content_group",
          match: ["Articles"],
        },
        {
          label: "Services",
          type: "pageview",
          field: "content_group",
          match: ["Services"],
        },
        {
          label: "Contact",
          type: "pageview",
          match: ["/kontakt*", "/contact*"],
        },
        { label: "Contact action", type: "event", match: LEAD_EVENTS },
      ],
    },
  ],
};

const SHOP: SiteRules = {
  ...MINIMAL,
  content_groups: [
    {
      name: "Products",
      pattern: "/produkte*",
      priority: 100,
      businessRelevant: true,
    },
    { name: "Shop", pattern: "/shop*", priority: 50, businessRelevant: true },
  ],
  intent_rules: [{ name: "Shopping", pattern: "/shop*", priority: 50 }],
  interest_weights: [{ pattern: "/shop*", priority: 50, score: 60 }],
};

export const SITE_RULE_PRESETS = {
  minimal: MINIMAL,
  "b2b-content": B2B,
  ecommerce: SHOP,
  "local-shop-booking": {
    ...SHOP,
    content_groups: [
      ...SHOP.content_groups,
      {
        name: "Appointments",
        pattern: "/termine*",
        priority: 100,
        businessRelevant: true,
      },
    ],
    intent_rules: [
      ...SHOP.intent_rules,
      { name: "Booking intent", pattern: "/termine*", priority: 100 },
    ],
    interest_weights: [
      ...SHOP.interest_weights,
      { pattern: "/termine*", priority: 100, score: 100 },
    ],
    key_events: [
      ...STANDARD_EVENTS,
      {
        eventName: "booking_confirm",
        label: "Booking confirmed",
        category: "booking",
      },
    ],
    funnels: [
      {
        id: "booking",
        name: "Appointment booking",
        steps: [
          { label: "Appointments", type: "pageview", match: ["/termine*"] },
          {
            label: "Select appointment",
            type: "event",
            match: ["booking_slot_select"],
          },
          {
            label: "Confirm booking",
            type: "event",
            match: ["booking_confirm"],
          },
        ],
      },
    ],
  },
  "docs-oss": {
    ...MINIMAL,
    content_groups: [
      {
        name: "Documentation",
        pattern: "/docs*",
        priority: 100,
        businessRelevant: false,
      },
      {
        name: "Articles",
        pattern: "/blog*",
        priority: 100,
        businessRelevant: false,
      },
    ],
    intent_rules: [
      { name: "Documentation research", pattern: "/docs*", priority: 100 },
    ],
    interest_weights: [{ pattern: "/docs*", priority: 100, score: 45 }],
    key_events: [
      ...STANDARD_EVENTS,
      {
        eventName: "file_download",
        label: "File download",
        category: "download",
      },
    ],
  },
} satisfies Record<string, SiteRules>;

export function siteRulePreset(name: unknown): SiteRules | undefined {
  if (typeof name !== "string" || !Object.hasOwn(SITE_RULE_PRESETS, name))
    return;
  return SITE_RULE_PRESETS[name as keyof typeof SITE_RULE_PRESETS];
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= 200 &&
  !/\p{Cc}/u.test(value);
const integer = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value);
const pattern = (value: unknown): value is string =>
  text(value) &&
  value.startsWith("/") &&
  !/[?#*]/.test(value.slice(0, -1)) &&
  !/[?#]/.test(value);
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,100}$/.test(value);

function list<T>(
  value: unknown,
  max: number,
  read: (value: unknown) => T | null,
): T[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const values: T[] = [];
  for (const item of value) {
    const checked = read(item);
    if (checked === null) return null;
    values.push(checked);
  }
  return values;
}

function pathRule(input: unknown): IntentRule | null {
  const { name, pattern: path, priority } = record(input);
  return text(name) &&
    pattern(path) &&
    integer(priority) &&
    Math.abs(priority) <= 10000
    ? { name, pattern: path, priority }
    : null;
}

function funnelStep(input: unknown): FunnelStep | null {
  const { label, type, match, field } = record(input);
  if (
    !text(label) ||
    (field !== undefined && (type !== "pageview" || field !== "content_group"))
  )
    return null;
  if (type !== "pageview" && type !== "event" && type !== "ecommerce")
    return null;
  const matches = list(match, 20, (value) => {
    if (type === "pageview")
      return (field ? text(value) : pattern(value)) ? (value as string) : null;
    return text(value) && (type !== "ecommerce" || SHOP_EVENTS.includes(value))
      ? value
      : null;
  });
  return matches?.length
    ? { label, type, match: matches, ...(field && { field }) }
    : null;
}

const QUERY_TYPES: ReadonlySet<unknown> = new Set([
  "brand",
  "regional",
  "commercial",
  "informational",
  "other",
]);

export function parseGscRules(
  input: unknown,
): Pick<SiteRules, "query_types" | "seo_thresholds"> | null {
  const { query_types, seo_thresholds } = record(input);
  const rules =
    query_types === undefined
      ? undefined
      : list(query_types, 30, (value) => {
          const { type, terms, priority } = record(value);
          const checked = list(terms, 100, (term) =>
            text(term) && /[\p{L}\p{N}]/u.test(term) ? term : null,
          );
          return QUERY_TYPES.has(type) &&
            integer(priority) &&
            Math.abs(priority) <= 10000 &&
            checked?.length
            ? { type: type as GscQueryType, terms: checked, priority }
            : null;
        });
  if (rules === null) return null;

  if (seo_thresholds === undefined) return { query_types: rules };
  const { potential_impressions: potential, quick_win_impressions: quick } =
    record(seo_thresholds);
  if (
    !integer(potential) ||
    potential < 1 ||
    potential > 1_000_000 ||
    !integer(quick) ||
    quick < 1 ||
    quick > 1_000_000
  )
    return null;
  return {
    query_types: rules,
    seo_thresholds: {
      potential_impressions: potential,
      quick_win_impressions: quick,
    },
  };
}

/** Accepts a complete site configuration and discards fields outside the schema. */
export function parseSiteRules(input: unknown): SiteRules | null {
  const r = record(input);
  const gsc = parseGscRules(r);
  if (!gsc) return null;
  const groups = list(r.content_groups, 100, (value) => {
    const rule = pathRule(value);
    return rule && typeof record(value).businessRelevant === "boolean"
      ? { ...rule, businessRelevant: record(value).businessRelevant as boolean }
      : null;
  });
  const intents = list(r.intent_rules, 100, pathRule);
  const weights = list(r.interest_weights, 100, (value) => {
    const { pattern: path, priority, score } = record(value);
    return pattern(path) &&
      integer(priority) &&
      Math.abs(priority) <= 10000 &&
      integer(score) &&
      score >= 0 &&
      score <= 100
      ? { pattern: path, priority, score }
      : null;
  });
  const keyEvents = list(r.key_events, 100, (value) => {
    const { eventName, label, category } = record(value);
    return text(eventName) && text(label) && text(category)
      ? { eventName, label, category }
      : null;
  });
  const funnels = list(r.funnels, 12, (value) => {
    const { id, name, steps } = record(value);
    const parsed = list(steps, 10, funnelStep);
    return identifier(id) &&
      id !== SHOP_FUNNEL.id &&
      text(name) &&
      parsed &&
      parsed.length >= 2
      ? { id, name, steps: parsed }
      : null;
  });
  const sourceOverrides = list(r.source_overrides ?? [], 40, (value) => {
    const { label, sources } = record(value);
    const entries = list(sources, 20, (source) =>
      typeof source === "string" && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(source)
        ? source.toLowerCase()
        : null,
    );
    return text(label) && entries?.length ? { label, sources: entries } : null;
  });
  if (
    !sourceOverrides ||
    !groups ||
    !intents ||
    !weights ||
    !keyEvents ||
    !funnels ||
    new Set(funnels.map(({ id }) => id)).size !== funnels.length ||
    new Set(keyEvents.map(({ eventName }) => eventName)).size !==
      keyEvents.length
  )
    return null;
  return {
    content_groups: groups,
    intent_rules: intents,
    interest_weights: weights,
    key_events: keyEvents,
    funnels,
    source_overrides: sourceOverrides,
    ...gsc,
  };
}

export async function versionRules(rules: SiteRules): Promise<StoredRules> {
  const funnels = await Promise.all(
    rules.funnels.map(async (funnel) => {
      const bytes = new TextEncoder().encode(JSON.stringify(funnel.steps));
      const revision = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (value) => value.toString(16).padStart(2, "0"),
      ).join("");
      return { ...funnel, revision };
    }),
  );
  return { ...rules, funnels };
}

export function defaultRules(): StoredRules {
  return { ...MINIMAL, funnels: [] };
}

export function classifyPath(rules: SiteRules, url: string) {
  const base = "https://trackr.invalid";
  const path = URL.canParse(url, base)
    ? new URL(url, base).pathname
    : url.split(/[?#]/, 1)[0];
  const best = <Rule extends { pattern: string; priority: number }>(
    candidates: Rule[],
  ) =>
    candidates.reduce<Rule | undefined>((current, rule) => {
      if (current && current.priority >= rule.priority) return current;
      const match = rule.pattern.endsWith("*")
        ? path.startsWith(rule.pattern.slice(0, -1))
        : path === rule.pattern;
      return match ? rule : current;
    }, undefined);
  const group = best(rules.content_groups);
  return {
    page_path: path,
    content_group: group?.name ?? null,
    business_relevant: group?.businessRelevant ? 1 : 0,
    intent: best(rules.intent_rules)?.name ?? null,
    interest_score: best(rules.interest_weights)?.score ?? null,
  };
}

export function siteDetailedSource(
  input: ChannelInput,
  ownHosts: string[],
  overrides?: SiteRules["source_overrides"],
): string {
  if (overrides?.length) {
    const referrer = input.referrer?.toLowerCase().replace(/\.$/, "") ?? "";
    const host = URL.canParse(referrer) ? new URL(referrer).hostname : referrer;
    const source =
      input.source?.trim().toLowerCase() ||
      (hostAllowed(host, ownHosts) ? "" : host);
    const override = overrides.find(({ sources }) =>
      sources.some(
        (value) =>
          source === value ||
          (value.includes(".") && source.endsWith(`.${value}`)),
      ),
    );
    if (override) return override.label;
  }
  return detailedSource(input, ownHosts);
}
