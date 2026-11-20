import { describe, expect, it, vi } from "vitest";
import trackr from "../src/astro/index.js";

type Hook = (options: Record<string, unknown>) => void;

function setup(
  trailingSlash: string,
  options: Partial<Parameters<typeof trackr>[0]> = {},
) {
  const integration = trackr({
    siteId: "site-1",
    endpoint: "https://portal.example.com/api/collect",
    ...options,
  });
  const injectRoute = vi.fn();
  const injectScript = vi.fn();
  const updateConfig = vi.fn();
  (integration.hooks["astro:config:setup"] as unknown as Hook)({
    config: { trailingSlash },
    injectRoute,
    injectScript,
    updateConfig,
  });
  return { integration, injectRoute, injectScript, updateConfig };
}

describe("astro integration", () => {
  it("injects an on-demand route and the client posting to it", () => {
    const { injectRoute, injectScript } = setup("ignore");
    expect(injectRoute).toHaveBeenCalledWith(
      expect.objectContaining({ pattern: "/api/m", prerender: false }),
    );
    expect(injectScript).toHaveBeenCalledWith(
      "page",
      expect.stringContaining('init({"endpoint":"/api/m"})'),
    );
  });

  it("posts to the path with slash under trailingSlash: always", () => {
    const { injectScript } = setup("always", {
      route: "/stats/hit/",
      debug: true,
    });
    expect(injectScript.mock.calls[0][1]).toContain(
      'init({"endpoint":"/stats/hit/","debug":true})',
    );
  });

  it("hands endpoint, site id and secret name to the route, never the secret", async () => {
    const { updateConfig } = setup("ignore");
    const plugin = updateConfig.mock.calls[0][0].vite.plugins[0];
    const id = plugin.resolveId("virtual:trackr/config");
    expect(plugin.load(id)).toBe(
      'export default {"endpoint":"https://portal.example.com/api/collect","siteId":"site-1","secretEnv":"TRACKR_FORWARD_SECRET"};',
    );
  });

  it("refuses a route Astro would ignore", () => {
    expect(() => setup("ignore", { route: "/_trackr" })).toThrow(/_/);
  });

  it("requires an adapter", () => {
    const { integration } = setup("ignore");
    const done = integration.hooks["astro:config:done"] as unknown as Hook;
    expect(() => done({ config: {} })).toThrow(/adapter/);
    expect(() => done({ config: { adapter: { name: "x" } } })).not.toThrow();
  });
});
