// The demo site (DEMO_SITE_ID in wrangler.toml) can be read without signing in: the
// public dashboard shows the visits of the trackr homepage. Without the variable no
// site is public.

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
