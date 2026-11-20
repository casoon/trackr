declare module "virtual:trackr/config" {
  const config: import("./config.js").TrackrRouteConfig;
  export default config;
}

declare module "astro:env/server" {
  export function getSecret(key: string): string | undefined;
}
