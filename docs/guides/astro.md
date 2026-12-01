---
title: Astro integration
description: Add trackr to an Astro site with one line; script and endpoint run on the site's own domain and forward to a trackr portal.
order: 6
---

`@casoon/trackr/astro` puts the client script and a tracking route into an Astro site. The
route forwards every event to the collect endpoint of a trackr portal
([forwarding mode](../forwarding/)), so the browser only talks to the site's own domain:
no CDN, no request to another domain.

## Setup

```js
// astro.config.mjs
import cloudflare from "@astrojs/cloudflare";
import trackr from "@casoon/trackr/astro";
import { defineConfig } from "astro/config";

export default defineConfig({
  adapter: cloudflare(),
  integrations: [
    trackr({
      siteId: "your-site-id",
      endpoint: "https://trackr.example.com/api/collect",
    }),
  ],
});
```

Create a forwarding secret for the site in the portal's admin area and give it to the
site, never to the browser:

```bash
npx wrangler secret put TRACKR_FORWARD_SECRET
```

For `astro dev` and `wrangler dev`, put it into `.dev.vars` (and keep that file out of git).

## What the integration does

- Bundles the client into every page (`/_astro/…`) and calls `init()` with the route.
- Adds the route `/api/m` (`prerender = false`). It reads the secret with `getSecret()` from
  `astro:env/server` at request time and forwards with `createForwarder()`: the visitor's IP,
  User-Agent and country go along, the `siteId` is set on the site, foreign origins get `403`.
- Follows `trailingSlash`: with `"always"`, the client posts to `/api/m/`, because Astro
  redirects a POST to the path without slash.

The static pages stay static; only the route wakes the worker.

## Options

| Option | Default | |
|---|---|---|
| `siteId` | – | Site id in the portal. |
| `endpoint` | – | Collect endpoint of the portal. |
| `route` | `/api/m` | Path of the tracking route. Segments starting with `_` are refused, Astro ignores them. |
| `secretEnv` | `TRACKR_FORWARD_SECRET` | Environment variable with the forwarding secret. |
| `debug` | `false` | Log every event in the browser console. |

Custom events use the client as usual:

```ts
import { track } from "@casoon/trackr/client";

track("signup_click", { plan: "pro" });
```

## Requirements

- Astro 7 with an adapter. `@astrojs/cloudflare` is the tested case; any adapter that
  supports `getSecret()` works. Without an adapter the build stops with an error.
- Without a portal, use the library directly: an endpoint with `createHandler()` and your own
  storage ([Quickstart](../../getting-started/quickstart/)).
- A static site without an adapter can run the same `createForwarder()` in a Pages Function
  or a Worker route on its zone ([Forwarding](../forwarding/)).


## Optional interaction tracking

Enable only the observers the site uses:

```js
trackr({
  siteId: "your-site-id",
  endpoint: "https://analytics.example.com/api/collect",
  autoTrack: { mailto: true, tel: true, outbound: true, download: true, form: true },
})
```

The events are `mailto_click`, `tel_click`, `outbound_click`, `file_download`
and `form_submit`. Set `ownHosts` in `autoTrack` to exclude other site domains
from outbound tracking. Outbound links record the target hostname, downloads
record the file extension when recognized, and forms can include a static
`data-trackr-form` label. Email addresses, phone numbers and form values are
outside these event properties. For other bundlers, use
`observeInteractions(track, options)` from `@casoon/trackr/client/interactions`.
