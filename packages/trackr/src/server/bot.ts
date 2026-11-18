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
