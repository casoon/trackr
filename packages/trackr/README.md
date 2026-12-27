# @casoon/trackr

Privacy-first, GDPR-native analytics for static sites. No cookies, no persistent IDs, self-hosted.

## Live Demo

- [Homepage (Pageview)](https://trackr-demo.casoon.dev/)
- [Shop (E-Commerce Events)](https://trackr-demo.casoon.dev/shop)
- [Landing (Lead Forms)](https://trackr-demo.casoon.dev/landing)
- [Stats (Raw Data)](https://trackr-demo.casoon.dev/stats)

**UTM-Parameter Test:**
- [With UTM params](https://trackr-demo.casoon.dev/?utm_source=github&utm_medium=readme&utm_campaign=trackr)

## Features

- **Privacy by Default** - No cookies, no localStorage, no fingerprinting
- **Lightweight** - Client script < 1KB gzipped
- **Self-Hosted** - Your data stays on your infrastructure
- **UTM Tracking** - Automatic extraction of campaign parameters
- **SPA Support** - Auto-tracks navigation with the History API and hash routes (`#/about`); anchors on a page are not counted
- **OS Detection** - Server-side detection (Android, iOS, Windows, macOS, Linux, ChromeOS)
- **Bot Filtering** - Common crawlers and headless browsers excluded
- **Flexible Storage** - Postgres, external API, GA4 Measurement Protocol, or fan-out multi-adapter
- **Webhook** - Forward events to any HTTP endpoint with HMAC-SHA256 signing and retry
- **Batching** - Buffer events and flush in batches (size- or time-based) to reduce network calls
- **Pixel Tracking** - Transparent GIF endpoint for email/no-JS contexts
- **Astro-First** - Designed for Astro, works with any static site

## Installation

```bash
npm install @casoon/trackr
```

## Quick Start

### Astro site with a trackr portal

One line in `astro.config.mjs` adds the client script and a tracking route on the site's own
domain, which forwards events to the portal:

```js
// astro.config.mjs
import cloudflare from "@astrojs/cloudflare";
import trackr from "@casoon/trackr/astro";

export default defineConfig({
  adapter: cloudflare(),
  integrations: [
    trackr({ siteId: "your-site-id", endpoint: "https://trackr.example.com/api/collect" }),
  ],
});
```

The site's forwarding secret comes from the environment (`wrangler secret put TRACKR_FORWARD_SECRET`).
Details: [Astro integration](https://casoon.github.io/trackr/docs/guides/astro/).

### Zaraz tool with a trackr portal

On a site with Cloudflare Zaraz, trackr runs as a Zaraz tool without code in the site: deploy
the bundled component (`npx managed-component-to-cloudflare-worker node_modules/@casoon/trackr/zaraz.js trackr`)
and add it under Third-party tools. Details: [Zaraz](https://casoon.github.io/trackr/docs/guides/zaraz/).

### Library only: your own endpoint and storage

#### 1. Add the client script

```astro
---
// src/components/Analytics.astro
---
<script>
  import { init } from "@casoon/trackr/client";
  init({ endpoint: "/api/track" });
</script>
```

#### 2. Create the API endpoint

```typescript
// src/pages/api/track.ts
import { createHandler, memorySalt } from "@casoon/trackr/server";
import { postgres } from "@casoon/trackr/storage/postgres";

const handler = createHandler({
  storage: postgres(import.meta.env.DATABASE_URL),
  privacy: { anonymizeIp: true, stripPii: true },
  botFilter: true,
  salt: memorySalt(), // daily session ID; without a salt provider there is none
});

export const POST = async ({ request }) => handler(request);
```

#### 3. Set up the database

Run the bundled migrations against your Postgres instance, in this order:

```bash
cd node_modules/@casoon/trackr/migrations
psql "$DATABASE_URL" -f 001_create_trackr_events.sql
psql "$DATABASE_URL" -f 002_engagement_events.sql
psql "$DATABASE_URL" -f 003_event_hosts.sql
```

They create the `trackr_events` table with all required columns and indexes. See [Production Setup](#production-setup) for details.
All of them can run again: on a table from an earlier version, apply them before updating the package.

## Custom Events

```typescript
import { track } from "@casoon/trackr/client";

track("signup_click", { plan: "pro" });
```

## Storage Adapters

### Postgres (recommended for GDPR compliance)

```typescript
import { postgres } from "@casoon/trackr/storage/postgres";
const storage = postgres(process.env.DATABASE_URL);
```

### External API

```typescript
import { api } from "@casoon/trackr/storage/api";
const storage = api({
  url: "https://plausible.io/api/event",
  transform: (event) => ({ ... })
});
```

### GA4 Measurement Protocol (optional, privacy proxy)

Forwards events server-side — the GA script never loads in the user's browser.

```typescript
import { ga4 } from "@casoon/trackr/storage/ga4";
const storage = ga4({
  measurementId: "G-XXXXXXXXXX",
  apiSecret: process.env.GA4_API_SECRET,
  nonPersonalizedAds: true,   // default true
  stripQueryParams: ["ref", "fbclid*"], // remove these params from URLs
  debug: false
});
```

> **GDPR note:** GA4 forwarding sends anonymized session IDs. Enable only if you have a legal basis or user consent for GA4 data transfer to Google's US servers.

### Webhook

Forward events to any HTTP endpoint. Supports HMAC-SHA256 payload signing and retry with exponential backoff.

```typescript
import { webhook } from "@casoon/trackr/storage/webhook";

const storage = webhook({
  url: "https://api.example.com/events",
  secret: process.env.WEBHOOK_SECRET,        // signs payload → X-Trackr-Signature header
  headers: { Authorization: "Bearer ..." },
  retry: { attempts: 3, baseDelay: 500 },    // retries on 5xx with exponential backoff
});
```

### Multi (fan-out to multiple adapters)

```typescript
import { multi } from "@casoon/trackr/storage/multi";
import { postgres } from "@casoon/trackr/storage/postgres";
import { ga4 } from "@casoon/trackr/storage/ga4";

const storage = multi(
  postgres(process.env.DATABASE_URL),
  ga4({ measurementId: "G-XXXXXXXXXX", apiSecret: process.env.GA4_API_SECRET })
);
```

### Batch (buffer & flush)

Wraps any adapter. Buffers events in memory and flushes on size threshold or time interval. Uses `saveBatch()` when the wrapped adapter supports it (e.g. webhook), otherwise calls `save()` for each event.

```typescript
import { batch } from "@casoon/trackr/storage/batch";
import { webhook } from "@casoon/trackr/storage/webhook";

const storage = batch(
  webhook({ url: "https://api.example.com/events", secret: "s3cret" }),
  { maxSize: 20, maxWait: 10_000 }          // flush every 20 events or 10s
);

// Graceful shutdown
process.on("SIGTERM", () => storage.flush());
```

## Pixel Tracking

For email open tracking or no-JS environments:

```typescript
import { createPixelHandler } from "@casoon/trackr/server/pixel";
import { postgres } from "@casoon/trackr/storage/postgres";

const pixelHandler = createPixelHandler({
  storage: postgres(process.env.DATABASE_URL),
  privacy: { anonymizeIp: true }
});

// Returns a transparent 1x1 GIF + records a pageview
export const GET = async ({ request }) => pixelHandler(request);
```

```html
<img src="https://your-api.com/pixel.gif?url=https://your-site.com/page" width="1" height="1" />
```

## Privacy Features

- **Salted Session ID** - Hash of a secret daily salt, site, IP and User-Agent; the salt is deleted after the day, the IP is never stored
- **IP Anonymization** - With `anonymizeIp` (default), the last octet is removed before hashing
- **PII Filtering** - Email, phone, tokens stripped from URLs; email addresses also from the referrer, UTM values and properties
- **No Cookies** - Nothing is stored on the visitor's device
- **Multi-Site** - `siteId` from the client, checked against the site's domains (`resolveSite`)
- **Bot Filtering** - Common crawlers excluded
- **UTM Extraction** - Campaign params captured client-side (prefix stripped: `utm_source` → `source`)
- **OS Detection** - Server-side from User-Agent, not stored raw

## Production Setup

### Database migration

The three migration files are included in the package under `migrations/`. Together they create this `trackr_events` table and all recommended indexes:

```sql
CREATE TABLE IF NOT EXISTS trackr_events (
  id          UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  ts          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  type        TEXT        NOT NULL CHECK (type IN ('pageview', 'event', 'engagement')),
  name        TEXT,
  url         TEXT        NOT NULL,
  host        TEXT,
  referrer_domain TEXT,
  country     TEXT,
  device      TEXT        CHECK (device IN ('desktop', 'mobile', 'tablet')),
  browser     TEXT,
  os          TEXT,
  session_id  TEXT,
  utm         JSONB       DEFAULT NULL,
  props       JSONB       DEFAULT '{}'
);
```

Apply them in order with any Postgres client, for example all at once:

```bash
cat node_modules/@casoon/trackr/migrations/*.sql | psql "$DATABASE_URL"
```

### Recommended indexes

The migrations already include these indexes:

| Index | Purpose |
|-------|---------|
| `idx_trackr_events_ts` | Time-range queries (most common) |
| `idx_trackr_events_type` | Filter pageviews vs. custom events |
| `idx_trackr_events_url` | Per-page analytics |
| `idx_trackr_events_utm` | GIN index on `utm` JSONB for campaign attribution |
| `idx_trackr_events_props` | GIN index on `props` JSONB for custom event filtering |

### Data retention

trackr stores no PII — session IDs rotate daily and IPs are never persisted. For compliance or storage reasons you may still want to schedule a periodic cleanup:

```sql
-- Delete events older than 90 days (run via pg_cron or a scheduled job)
DELETE FROM trackr_events WHERE ts < NOW() - INTERVAL '90 days';
```

### Example analytics queries

```sql
-- Pageviews per day (last 30 days)
SELECT DATE_TRUNC('day', ts) AS day, COUNT(*) AS views
FROM trackr_events
WHERE type = 'pageview' AND ts > NOW() - INTERVAL '30 days'
GROUP BY 1 ORDER BY 1;

-- Top pages
SELECT url, COUNT(*) AS views
FROM trackr_events
WHERE type = 'pageview'
GROUP BY url ORDER BY views DESC LIMIT 20;

-- UTM source breakdown
SELECT utm->>'source' AS source, COUNT(*) AS sessions
FROM trackr_events
WHERE utm IS NOT NULL
GROUP BY 1 ORDER BY 2 DESC;

-- Custom event counts
SELECT name, COUNT(*) AS fires
FROM trackr_events
WHERE type = 'event'
GROUP BY name ORDER BY fires DESC;
```

## License

LGPL-3.0-or-later
