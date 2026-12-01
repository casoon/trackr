// Validation of an incoming event body, shared by createHandler and the trackr API.

export interface ValidationError {
  field: string;
  message: string;
}

export interface RawIngestBody {
  siteId?: unknown;
  type?: unknown;
  name?: unknown;
  url?: unknown;
  host?: unknown;
  referrer?: unknown;
  utm?: unknown;
  props?: unknown;
  ts?: unknown;
  client?: unknown;
}

export interface ValidateOptions {
  /** `siteId` must be a non-empty string (multi-site setups). */
  requireSiteId?: boolean;
  /** Current time in Unix ms; `ts` must lie between a day before and five minutes after it. */
  now?: number;
}

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_AHEAD_MS = 5 * 60 * 1000;

const ALLOWED_TYPES = new Set(["pageview", "event", "engagement"]);
/** Seconds one engagement event may report (the session gap). */
const MAX_ENGAGEMENT_SECONDS = 1800;
const MAX_PROP_KEYS = 50;
const MAX_STRING_LENGTH = 512;
const MAX_URL_LENGTH = 2048;
const MAX_NAME_LENGTH = 255;
const CLIENT_LIMITS: Record<string, number> = {
  ip: 64,
  ua: 1024,
  country: 8,
  gpc: 1,
};

export function validateEvent(
  body: unknown,
  { requireSiteId = false, now = Date.now() }: ValidateOptions = {},
): ValidationError[] {
  const errors: ValidationError[] = [];

  if (typeof body !== "object" || body === null) {
    return [{ field: "body", message: "Body must be a JSON object" }];
  }

  const b = body as RawIngestBody;

  if (b.siteId !== undefined || requireSiteId) {
    if (
      typeof b.siteId !== "string" ||
      b.siteId.trim() === "" ||
      b.siteId.length > MAX_NAME_LENGTH
    ) {
      errors.push({ field: "siteId", message: "Required string" });
    }
  }

  if (typeof b.type !== "string" || !ALLOWED_TYPES.has(b.type)) {
    errors.push({
      field: "type",
      message: `Must be one of: ${[...ALLOWED_TYPES].join(", ")}`,
    });
  }

  if (typeof b.url !== "string" || b.url.length === 0) {
    errors.push({ field: "url", message: "Required string" });
  } else if (b.url.length > MAX_URL_LENGTH) {
    errors.push({ field: "url", message: `Max ${MAX_URL_LENGTH} characters` });
  }

  if (
    b.host !== undefined &&
    (typeof b.host !== "string" || b.host.length > 254)
  ) {
    errors.push({ field: "host", message: "String, max 254 characters" });
  }

  if (
    b.referrer !== undefined &&
    (typeof b.referrer !== "string" || b.referrer.length > MAX_URL_LENGTH)
  ) {
    errors.push({
      field: "referrer",
      message: `String, max ${MAX_URL_LENGTH} characters`,
    });
  }

  if (typeof b.ts !== "number" || !Number.isFinite(b.ts) || b.ts <= 0) {
    errors.push({ field: "ts", message: "Required positive number (Unix ms)" });
  } else if (b.ts < now - MAX_AGE_MS || b.ts > now + MAX_AHEAD_MS) {
    errors.push({ field: "ts", message: "Must be within the last 24 hours" });
  }

  if (b.name !== undefined) {
    if (typeof b.name !== "string" || b.name.length > MAX_NAME_LENGTH) {
      errors.push({
        field: "name",
        message: `String, max ${MAX_NAME_LENGTH} chars`,
      });
    }
  }

  if (b.client !== undefined) {
    if (
      typeof b.client !== "object" ||
      b.client === null ||
      Array.isArray(b.client)
    ) {
      errors.push({ field: "client", message: "Must be an object" });
    } else {
      for (const [k, v] of Object.entries(b.client)) {
        const max = CLIENT_LIMITS[k];
        if (max === undefined) {
          errors.push({ field: `client.${k}`, message: "Unknown field" });
        } else if (typeof v !== "string" || v.length > max) {
          errors.push({
            field: `client.${k}`,
            message: `String, max ${max} chars`,
          });
        }
      }
    }
  }

  if (b.utm !== undefined) {
    if (typeof b.utm !== "object" || b.utm === null || Array.isArray(b.utm)) {
      errors.push({ field: "utm", message: "Must be an object" });
    } else {
      const utm = b.utm as Record<string, unknown>;
      for (const k of Object.keys(utm)) {
        if (
          typeof utm[k] !== "string" ||
          (utm[k] as string).length > MAX_STRING_LENGTH
        ) {
          errors.push({
            field: `utm.${k}`,
            message: `String, max ${MAX_STRING_LENGTH} chars`,
          });
        }
      }
    }
  }

  if (b.props !== undefined) {
    if (
      typeof b.props !== "object" ||
      b.props === null ||
      Array.isArray(b.props)
    ) {
      errors.push({ field: "props", message: "Must be an object" });
    } else {
      const props = b.props as Record<string, unknown>;
      const keys = Object.keys(props);
      if (keys.length > MAX_PROP_KEYS) {
        errors.push({ field: "props", message: `Max ${MAX_PROP_KEYS} keys` });
      } else {
        for (const k of keys) {
          const v = props[k];
          if (typeof v === "string" && v.length > MAX_STRING_LENGTH) {
            errors.push({
              field: `props.${k}`,
              message: `Max ${MAX_STRING_LENGTH} chars`,
            });
          } else if (
            typeof v !== "string" &&
            typeof v !== "number" &&
            typeof v !== "boolean"
          ) {
            errors.push({
              field: `props.${k}`,
              message: "Must be string, number, or boolean",
            });
          }
        }
      }
    }
  }

  if (b.type === "engagement") {
    const seconds = (b.props as Record<string, unknown> | undefined)?.seconds;
    if (
      !Number.isInteger(seconds) ||
      (seconds as number) < 1 ||
      (seconds as number) > MAX_ENGAGEMENT_SECONDS
    ) {
      errors.push({
        field: "props.seconds",
        message: `Integer from 1 to ${MAX_ENGAGEMENT_SECONDS}`,
      });
    }
  }

  return errors;
}
