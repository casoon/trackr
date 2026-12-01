import type { BotHit, HandlerConfig } from "../types.js";
import type { ClientInfo } from "./context.js";

const BOT_PATTERNS = [
  /bot/i,
  /crawler/i,
  /spider/i,
  /crawling/i,
  /headless/i,
  /phantom/i,
  /selenium/i,
  /google/i,
  /bing/i,
  /yahoo/i,
  /baidu/i,
  /facebook/i,
  /twitter/i,
  /linkedin/i,
  /slack/i,
  /discord/i,
  /telegram/i,
  /preview/i,
  /curl/i,
  /wget/i,
  /monitoring/i,
  /uptime/i,
  /pingdom/i,
];

/** Whether a User-Agent looks like a bot, crawler, preview fetcher or monitor. */
export function isBotUserAgent(ua: string): boolean {
  return ua.length < 20 || BOT_PATTERNS.some((p) => p.test(ua));
}

export function isBot(request: Request): boolean {
  return (
    isBotUserAgent(request.headers.get("user-agent") || "") ||
    !request.headers.get("accept-language")
  );
}

const KNOWN_BOTS: Record<
  Exclude<BotHit["category"], "unknown_bot">,
  string[]
> = {
  search_crawler: [
    "Googlebot",
    "bingbot",
    "DuckDuckBot",
    "Baiduspider",
    "YandexBot",
    "Slurp",
    "Applebot",
  ],
  ai_crawler: [
    "GPTBot",
    "OAI-SearchBot",
    "ClaudeBot",
    "Claude-SearchBot",
    "PerplexityBot",
    "Google-Extended",
    "CCBot",
    "Amazonbot",
    "Bytespider",
    "Meta-ExternalAgent",
  ],
  ai_fetcher: [
    "ChatGPT-User",
    "Claude-User",
    "Perplexity-User",
    "Meta-ExternalFetcher",
  ],
  scraper: [
    "AhrefsBot",
    "SemrushBot",
    "MJ12bot",
    "DotBot",
    "curl",
    "wget",
    "HeadlessChrome",
    "PhantomJS",
    "Selenium",
  ],
};

const BOT_SIGNATURES = Object.entries(KNOWN_BOTS).flatMap(([category, names]) =>
  names.map((name) => ({
    category: category as keyof typeof KNOWN_BOTS,
    name,
    pattern: new RegExp(`(?:^|[^a-z0-9-])${name}(?:[^a-z0-9-]|$)`, "i"),
  })),
);

const UNKNOWN: Pick<BotHit, "category" | "name"> = {
  category: "unknown_bot",
  name: "Unknown",
};

/** Reports only allowlisted names or a fixed unknown bucket. */
export async function handleBot(
  config: HandlerConfig,
  client: ClientInfo,
  siteId: string,
  host: string | undefined,
  request?: Request,
): Promise<boolean> {
  if (!config.onBot && !config.botFilter) return false;
  const known = BOT_SIGNATURES.find(({ pattern }) => pattern.test(client.ua));
  const heuristic = config.botFilter
    ? request
      ? isBot(request)
      : isBotUserAgent(client.ua)
    : /(?:bot|crawler|spider)\b/i.test(client.ua);
  const bot = known ?? (heuristic ? UNKNOWN : undefined);
  if (!bot) return false;

  if (config.onBot && (!client.gpc || config.respectGpc === false)) {
    await config.onBot({
      siteId,
      host,
      day: new Date().toISOString().slice(0, 10),
      category: bot.category,
      name: bot.name,
    });
  }
  return true;
}
