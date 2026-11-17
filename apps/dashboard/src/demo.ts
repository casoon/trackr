// The dashboard is a public, read-only demo of a single site: the trackr
// homepage. The id must match DEMO_SITE_ID in apps/api/wrangler.toml.
// PUBLIC_TRACKR_API_URL overrides the API for local development.
export const API_URL: string =
  import.meta.env.PUBLIC_TRACKR_API_URL ??
  "https://trackr-api.casoon.workers.dev";
export const DEMO_SITE_ID = "2addac0b-14f6-4118-8bf5-36389b2c0c6f";
export const DEMO_SITE_NAME = "trackr.casoon.de";
export const DEMO_SITE_URL = "https://trackr.casoon.de/";
