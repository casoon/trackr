// Central event validation for all ingest paths (collect, pixel, links)

export interface ValidationError {
  field: string;
  message: string;
}

export interface RawIngestBody {
  siteId?: unknown;
  type?: unknown;
  name?: unknown;
  url?: unknown;
  referrer?: unknown;
  utm?: unknown;
  props?: unknown;
  ts?: unknown;
}

const ALLOWED_TYPES = new Set(["pageview", "event"]);
const MAX_PROP_KEYS = 50;
const MAX_STRING_LENGTH = 512;
const MAX_URL_LENGTH = 2048;
const MAX_NAME_LENGTH = 255;

export function validateIngestBody(body: unknown): ValidationError[] {
  const errors: ValidationError[] = [];

  if (typeof body !== "object" || body === null) {
    return [{ field: "body", message: "Body must be a JSON object" }];
  }

  const b = body as RawIngestBody;

  if (typeof b.siteId !== "string" || b.siteId.trim() === "") {
    errors.push({ field: "siteId", message: "Required string" });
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

  if (typeof b.ts !== "number" || !Number.isFinite(b.ts) || b.ts <= 0) {
    errors.push({ field: "ts", message: "Required positive number (Unix ms)" });
  }

  if (b.name !== undefined) {
    if (typeof b.name !== "string" || b.name.length > MAX_NAME_LENGTH) {
      errors.push({
        field: "name",
        message: `String, max ${MAX_NAME_LENGTH} chars`,
      });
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

  return errors;
}
