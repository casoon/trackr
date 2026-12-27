import type { PrivacyConfig, TrackrEvent } from "../types.js";

/** Default privacy config — all protections ON. */
export const DEFAULT_PRIVACY_CONFIG: PrivacyConfig = {
  anonymizeIp: true,
  stripPii: true,
};

/** Merge caller config with safe defaults. */
export function resolvePrivacyConfig(config?: PrivacyConfig): PrivacyConfig {
  return { ...DEFAULT_PRIVACY_CONFIG, ...config };
}

/** Regex patterns that identify PII-bearing parameter/key names. */
const PII_KEY_PATTERNS: RegExp[] = [
  /^e?mail$/i,
  /^phone$/i,
  /^(first|last|full|user|display)[_-]?name$/i,
  /^name$/i,
  /^(token|key|password|passwd|pass|secret|api[_-]?key)$/i,
  /^(address|street|city|zip|postal[_-]?code)$/i,
  /^(user[_-]?id|uid|login|username|user)$/i,
  /^(ssn|social|tax[_-]?id|national[_-]?id)$/i,
  /^(credit[_-]?card|card[_-]?number|cvv|ccn?)$/i,
  /^(ip[_-]?address)$/i,
  /^(dob|date[_-]?of[_-]?birth|birthday)$/i,
];

function isPiiKey(key: string): boolean {
  return PII_KEY_PATTERNS.some((p) => p.test(key));
}

/** An email address, also with the @ percent-encoded as in URLs. */
const EMAIL_PATTERN =
  /[a-zA-Z0-9._%+-]+(?:@|%(?:25)*40)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

function redactEmails(text: string): string {
  return text.replace(EMAIL_PATTERN, "[redacted]");
}

export function anonymizeIp(ip: string): string {
  if (ip.includes(".")) {
    return `${ip.split(".").slice(0, 3).join(".")}.0`;
  }
  // "::" stands for the missing groups of zeros
  const [head, tail] = ip.split("::");
  const groups = head.split(":");
  if (tail !== undefined) {
    const missing = 8 - groups.length - tail.split(":").length;
    for (let i = 0; i < missing; i++) groups.push("0");
    groups.push(...tail.split(":"));
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group || "0")
    .join(":")}::`;
}

export function stripPii(url: string): string {
  try {
    const u = new URL(url, "http://localhost");

    // Remove query params whose key matches a PII pattern
    const keysToDelete = [...u.searchParams.keys()].filter(isPiiKey);
    for (const k of keysToDelete) {
      u.searchParams.delete(k);
    }

    // Redact emails in path segments and in the values of the remaining params
    return redactEmails(u.pathname + u.search);
  } catch {
    return redactEmails(url);
  }
}

/** A referrer is a hostname (client) or a full URL (`ref` of the pixel). */
function stripReferrer(referrer: string): string {
  const query = referrer.indexOf("?");
  if (query < 0) return redactEmails(referrer);
  return (
    redactEmails(referrer.slice(0, query)) +
    stripPii(referrer.slice(query)).slice(1)
  );
}

/**
 * Daily session ID: SHA-256 over the secret daily salt, the site, the visitor's IP and
 * User-Agent, shortened to 16 hex characters. Without the salt, which is deleted after
 * the day, the ID cannot be traced back to an IP. With `anonymizeIp` the IP is cut to
 * its network part before hashing.
 */
export async function createSessionId(input: {
  ip: string;
  ua: string;
  salt: string;
  siteId?: string;
  anonymizeIp?: boolean;
}): Promise<string> {
  const ip = input.anonymizeIp ? anonymizeIp(input.ip) : input.ip;
  const data = new TextEncoder().encode(
    `${input.salt}|${input.siteId ?? ""}|${ip}|${input.ua}`,
  );
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

export function sanitizeProps(
  props: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(props)) {
    if (isPiiKey(key)) {
      result[key] = "[redacted]";
      continue;
    }
    if (typeof value === "string") {
      result[key] = redactEmails(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function applyPrivacy(
  event: TrackrEvent,
  config: PrivacyConfig,
): TrackrEvent {
  const result = { ...event };

  if (config.stripPii && result.url) {
    result.url = stripPii(result.url);
  }

  if (config.stripPii && result.referrer) {
    result.referrer = stripReferrer(result.referrer);
  }

  if (config.stripPii && result.utm) {
    result.utm = Object.fromEntries(
      Object.entries(result.utm).map(([k, v]) => [k, redactEmails(v)]),
    );
  }

  if (config.stripPii && result.props) {
    result.props = sanitizeProps(result.props);
  }

  if (config.stripQueryParams && result.url) {
    try {
      const u = new URL(result.url, "http://localhost");
      for (const p of config.stripQueryParams) {
        if (p.endsWith("*")) {
          const prefix = p.slice(0, -1);
          const keysToDelete = [...u.searchParams.keys()].filter((k) =>
            k.startsWith(prefix),
          );
          for (const k of keysToDelete) {
            u.searchParams.delete(k);
          }
        } else {
          u.searchParams.delete(p);
        }
      }
      result.url = u.pathname + (u.search || "");
    } catch {}
  }

  return result;
}
