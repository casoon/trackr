// trackr-api is a public, read-only demo: it only records and shows the visits
// of the trackr homepage (trackr.casoon.de). DEMO_SITE_ID is set in wrangler.toml.
// Without it every site id is rejected (fail-closed).

export type DemoEnv = {
  DEMO_SITE_ID?: string;
};

export function isDemoSite(
  env: DemoEnv | undefined,
  siteId: string | undefined,
): boolean {
  const demoSiteId = env?.DEMO_SITE_ID;
  return Boolean(demoSiteId) && siteId === demoSiteId;
}
