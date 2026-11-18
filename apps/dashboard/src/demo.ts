// The API runs in the same Worker under /api (src/worker.ts). The pages show the sites
// that /api/sites lists; without signing in, that is the public demo site (DEMO_SITE_ID
// in wrangler.toml), the trackr homepage, which the demo note below links to.
export const API_URL = "/api";
export const DEMO_SITE_NAME = "trackr.casoon.de";
export const DEMO_SITE_URL = "https://trackr.casoon.de/";
