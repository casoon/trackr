// Default channel groups after GA4's rules, from what trackr has: the referrer host of a
// session's first pageview and its UTM parameters. Simplified: no ad click IDs, and the
// site lists below cover the common sites, not GA's full lists.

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
  let referrer = input.referrer?.toLowerCase() || "";
  if (
    ownHosts.some((host) => referrer === host || referrer.endsWith(`.${host}`))
  ) {
    referrer = "";
  }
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

  if (/^(.*cp.*|ppc|retargeting|paid.*)$/.test(medium)) {
    if (shopping) return "Paid Shopping";
    if (search) return "Paid Search";
    if (social) return "Paid Social";
    if (video) return "Paid Video";
    return "Paid Other";
  }
  if (/^(display|banner|expandable|interstitial|cpm)$/.test(medium)) {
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
