---
title: Quickstart
description: From the client script to the first stored pageview, using Astro and Postgres as the example.
order: 2
---

This page uses the library on its own, with your own endpoint and Postgres. An Astro site
that sends to a trackr portal needs one line instead: [Astro integration](../../guides/astro/).

## 1. Load the client

Add the client once to the layout every page uses:

```astro
---
// src/components/Analytics.astro
---
<script>
  import { init } from "@casoon/trackr/client";
  init({ endpoint: "/api/track" });
</script>
```

`init()` sends a pageview right away and again when `pushState`, `replaceState`, `popstate`
or `hashchange` lead to another path, query or hash route (`#/about`). Anchors on a page and
history calls that stay on it are not counted. When a page is hidden or left, it sends an
`engagement` event with the seconds the page was visible. Pass `debug: true` to log each
event to the console.

Custom events:

```ts
import { track } from "@casoon/trackr/client";

track("signup_click", { plan: "pro" });
```

Property values are strings, numbers or booleans. `track()` before `init()` logs a warning and
sends nothing.

## 2. Add the endpoint

The handler takes a web `Request` and returns a `Response`, so it fits any framework with
that signature. In Astro the route has to run on request:

```ts
// src/pages/api/track.ts
import { createHandler, memorySalt } from "@casoon/trackr/server";
import { postgres } from "@casoon/trackr/storage/postgres";

export const prerender = false;

const handler = createHandler({
  storage: postgres(import.meta.env.DATABASE_URL),
  privacy: { anonymizeIp: true, stripPii: true },
  botFilter: true,
  salt: memorySalt(),
});

export const POST = async ({ request }) => handler(request);
```

Responses: `405` for anything but `POST`; `400` with `{ "error", "details" }` when the body
is not JSON, `type`, `url` or `ts` are missing or wrong, a field is too long or `ts` is not
within the last 24 hours; `403` for an unknown site or foreign origin (with `resolveSite`);
`500` when storage fails; otherwise `200 OK`. Requests the bot filter rejects
also get `200 OK`, but nothing is stored.

## 3. Create the table

The repository contains `migrations/001_create_trackr_events.sql`. It creates the
`trackr_events` table and its indexes:

```sh
psql "$DATABASE_URL" -f migrations/001_create_trackr_events.sql
psql "$DATABASE_URL" -f migrations/002_engagement_events.sql
psql "$DATABASE_URL" -f migrations/003_event_hosts.sql
```

The SQL files ship in the npm package
(`node_modules/@casoon/trackr/migrations/`). Details in
[Postgres](../../guides/database/).

## What gets stored

For a pageview with UTM parameters and an email address in the query string, the handler
stores this event (captured by `examples/capture.mjs`, more in the [showcase](../../../showcase/)):

```json
{
  "type": "pageview",
  "url": "/pricing?utm_source=newsletter&utm_medium=email&utm_campaign=october",
  "referrer": "news.ycombinator.com",
  "utm": {
    "source": "newsletter",
    "medium": "email",
    "campaign": "october"
  },
  "ts": 1791961200000,
  "device": "desktop",
  "browser": "Safari",
  "os": "macOS",
  "sessionId": "c4dee26d63506bd5"
}
```

The request carried `&email=jane@example.com` and the IP `203.0.113.42`; neither is in the
stored event. Why, and what else is removed: [Privacy](../../guides/privacy/).
