// Default channel groups after GA4's rules, from what trackr has: the referrer host of a
// session's first pageview and its UTM parameters. Simplified: no ad click IDs, and the
// site lists below cover the common sites, not GA's full lists.

import { hostAllowed, pageUrlHost } from "./context.js";

export type ChannelGroup =
  | "Direct"
  | "Organic Search"
  | "Paid Search"
  | "Organic Social"
  | "Paid Social"
  | "Organic Video"
  | "Paid Video"
  | "Organic Shopping"
  | "Paid Shopping"
  | "Display"
  | "Paid Other"
  | "Email"
  | "Affiliates"
  | "Referral"
  | "Audio"
  | "SMS"
  | "Mobile Push Notifications"
  | "Unassigned";

export interface ChannelInput {
  /** Referrer host of the session's first pageview. */
  referrer?: string | null;
  source?: string | null;
  medium?: string | null;
  campaign?: string | null;
}

// A source matches when one of its dot-separated labels is a name below (google.de,
// search.brave.com) or it equals one of the exact hosts.
const SEARCH = names(
  "google baidu bing duckduckgo ecosia yahoo yandex qwant startpage brave ask aol naver seznam",
);
const SOCIAL = names(
  "facebook fb instagram linkedin lnkd twitter reddit pinterest tiktok xing bsky mastodon threads snapchat whatsapp quora tumblr discord telegram vk ycombinator",
);
const VIDEO = names("youtube youtu vimeo twitch dailymotion");
const SHOPPING = names("amazon ebay idealo etsy otto zalando");
const PAID_MEDIUM = /^(.*cp.*|ppc|retargeting|paid.*)$/;
const DISPLAY_MEDIUM = /^(display|banner|expandable|interstitial|cpm)$/;
const EXACT: Record<string, Set<string>> = {
  social: new Set(["t.co", "x.com"]),
};

function names(list: string): Set<string> {
  return new Set(list.split(" "));
}

function matches(source: string, list: Set<string>, exact?: Set<string>) {
  return (
    exact?.has(source) === true ||
    source.split(".").some((label) => list.has(label))
  );
}

/**
 * The default channel group of a session. `ownHosts` are the site's domains: a referrer
 * on one of them (or a subdomain) counts as no referrer.
 */
export function channelGroup(
  input: ChannelInput,
  ownHosts: string[] = [],
): ChannelGroup {
  const referrerHost = input.referrer?.toLowerCase().replace(/\.$/, "") || "";
  const referrer = hostAllowed(referrerHost, ownHosts) ? "" : referrerHost;
  const source = (input.source || referrer).toLowerCase();
  const medium = (
    input.medium || (input.source ? "" : referrer ? "referral" : "")
  ).toLowerCase();
  const campaign = (input.campaign || "").toLowerCase();

  if (!source && !medium) return "Direct";

  const search = matches(source, SEARCH);
  const social = matches(source, SOCIAL, EXACT.social);
  const video = matches(source, VIDEO);
  const shopping = matches(source, SHOPPING) || /shop|shopping/.test(campaign);

  if (PAID_MEDIUM.test(medium)) {
    if (shopping) return "Paid Shopping";
    if (search) return "Paid Search";
    if (social) return "Paid Social";
    if (video) return "Paid Video";
    return "Paid Other";
  }
  if (DISPLAY_MEDIUM.test(medium)) {
    return "Display";
  }
  if (shopping) return "Organic Shopping";
  if (
    social ||
    /^(social|social-network|social-media|sm|social network|social media)$/.test(
      medium,
    )
  ) {
    return "Organic Social";
  }
  if (video || /video/.test(medium)) return "Organic Video";
  if (search || medium === "organic") return "Organic Search";
  if (
    /^(email|e-mail|e_mail|e mail)$/.test(source) ||
    /^(email|e-mail|e_mail|e mail)$/.test(medium)
  ) {
    return "Email";
  }
  if (medium === "affiliate") return "Affiliates";
  if (/^(referral|app|link)$/.test(medium)) return "Referral";
  if (medium === "audio") return "Audio";
  if (source === "sms" || medium === "sms") return "SMS";
  if (/push$|mobile|notification/.test(medium)) {
    return "Mobile Push Notifications";
  }
  return "Unassigned";
}

export type DetailedSource =
  | "AI Search & Assistants"
  | "Google Organic Search"
  | "Other Search Engines"
  | "Paid Campaigns"
  | "LinkedIn"
  | "GitHub"
  | "Social Media"
  | "Direct"
  | "External Referrals"
  | "Other";

const AI_SOURCES = [
  "chatgpt",
  "chatgpt.com",
  "openai",
  "openai.com",
  "perplexity",
  "perplexity.ai",
  "claude",
  "claude.ai",
  "anthropic",
  "anthropic.com",
  "copilot",
  "copilot.microsoft.com",
  "gemini",
  "gemini.google.com",
  "bard",
  "bard.google.com",
  "you.com",
  "phind",
  "phind.com",
  "kagi",
  "kagi.com",
  "poe",
  "poe.com",
  "meta.ai",
  "grok",
  "grok.com",
  "deepseek",
  "deepseek.com",
  "mistral",
  "mistral.ai",
];
const LINKEDIN_SOURCES = ["linkedin", "linkedin.com", "lnkd.in"];
const GITHUB_SOURCES = ["github", "github.com"];
const OTHER_SEARCH_HOSTS = [
  "bing.com",
  "duckduckgo.com",
  "ecosia.org",
  "qwant.com",
  "startpage.com",
  "search.brave.com",
  "yahoo.com",
  "yahoo.co.jp",
  "yandex.com",
  "yandex.ru",
  "baidu.com",
  "ask.com",
  "aol.com",
  "naver.com",
  "seznam.cz",
];
const GOOGLE_SEARCH =
  /^(?:google|(?:.+\.)?google\.(?:com|[a-z]{2}|(?:co|com)\.[a-z]{2}))$/;

function matchesProvider(source: string, providers: string[]): boolean {
  return providers.some(
    (name) =>
      source === name || (name.includes(".") && source.endsWith(`.${name}`)),
  );
}

function normalizeSource(value: string | null | undefined): string {
  const source = value?.trim().toLowerCase() || "";
  const host = /^https?:\/\//.test(source) ? pageUrlHost(source) : undefined;
  return (host ?? source).replace(/\.$/, "");
}

/** Reporting categories from the landing page, using an explicit UTM source when present. */
export function detailedSource(
  input: ChannelInput,
  ownHosts: string[] = [],
): DetailedSource {
  const referrerHost = normalizeSource(input.referrer);
  const referrer = hostAllowed(referrerHost, ownHosts) ? "" : referrerHost;
  const utmSource = normalizeSource(input.source);
  const source = utmSource || referrer;
  const medium =
    input.medium?.trim().toLowerCase() ||
    (utmSource || !referrer ? "" : "referral");

  if (matchesProvider(source, AI_SOURCES)) return "AI Search & Assistants";
  if (
    PAID_MEDIUM.test(medium) ||
    DISPLAY_MEDIUM.test(medium) ||
    medium === "ads"
  ) {
    return "Paid Campaigns";
  }
  if (medium === "organic" || medium === "" || medium === "referral") {
    if (GOOGLE_SEARCH.test(source)) return "Google Organic Search";
    if (
      medium === "organic" ||
      SEARCH.has(source) ||
      matchesProvider(source, OTHER_SEARCH_HOSTS)
    ) {
      return "Other Search Engines";
    }
  }
  if (matchesProvider(source, LINKEDIN_SOURCES)) return "LinkedIn";
  if (matchesProvider(source, GITHUB_SOURCES)) return "GitHub";
  if (
    matches(source, SOCIAL, EXACT.social) ||
    matches(source, VIDEO) ||
    /^(social|social-network|social-media|sm|social network|social media)$/.test(
      medium,
    )
  ) {
    return "Social Media";
  }
  if (
    (!source || source === "direct" || source === "(direct)") &&
    (!medium || medium === "none" || medium === "(none)")
  ) {
    return "Direct";
  }
  if (/^(referral|app|link)$/.test(medium)) return "External Referrals";
  return "Other";
}
