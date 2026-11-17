# trackr API and dashboard

The API (`apps/api`) and the dashboard (`apps/dashboard`) of trackr, licensed under
AGPL-3.0-or-later (see `LICENSE` in this folder). The library in `packages/trackr` stays
LGPL-3.0-or-later.

## What it is

A public, read-only live demo of trackr: the dashboard at
https://trackr-dashboard.casoon.dev shows the visits that trackr records on the
trackr homepage itself (https://trackr.casoon.de). It has no sign-in, no site
management and no write endpoints; the browser holds no keys.

The demo site id lives in `apps/api/wrangler.toml` (`DEMO_SITE_ID`),
`apps/dashboard/src/demo.ts` and `apps/api/migrations/0002_demo_site.sql`. Ingest and read
endpoints reject every other site id; without `DEMO_SITE_ID` they reject all.

## Dashboard

- Overview: visitors, pageviews, bounce rate, avg. time, live visitors, trend chart (24h / 7d / 30d / 90d), top pages, countries, browsers, OS
- Traffic sources: referrers, UTM campaigns, countries
- User behavior: scroll depth, engagement time, entry and exit pages, page flow, custom events
- E-commerce: revenue, orders, funnel, top products

## Tech Stack

- **API:** Hono on Cloudflare Workers
- **Frontend:** Astro + Alpine.js + Chart.js
- **Database:** Cloudflare D1 (`trackr`, binding `DB`)
- **Deployment:** Cloudflare Workers

## Development

```bash
pnpm install

# API with a local D1 (SQLite under apps/api/.wrangler/, never the remote DB)
cd apps/api
pnpm db:migrate:local          # wrangler d1 migrations apply DB --local
pnpm build && pnpm dev         # http://localhost:8787

# Dashboard against the local API
cd apps/dashboard && PUBLIC_TRACKR_API_URL=http://localhost:8787 pnpm dev
```

Links of the demo site are rows in `links`, added with SQL, e.g.
`pnpm wrangler d1 execute DB --local --command "INSERT INTO links (code, site_id, url) VALUES (...)"`.

API tests (`cd apps/api && pnpm test`) apply the migrations to a throwaway local
D1 in `apps/api/.wrangler/test-state` and read it through `getPlatformProxy`;
they never reach the remote database.

## Migrations

`apps/api/migrations/*.sql` (SQLite) is the schema; Wrangler records applied
files in the `d1_migrations` table. Add a new numbered file for every change,
then:

```bash
cd apps/api
pnpm db:migrate:local    # local D1
pnpm db:migrate:remote   # remote D1 "trackr" (before deploying code that needs it)
```

`apps/api/migrations/postgres-legacy/` keeps the old Postgres schema for
reference only.

## Deploy

```bash
cd apps/api && pnpm build && pnpm run deploy        # worker trackr-api
cd apps/dashboard && pnpm run deploy                # worker trackr-dashboard
```

## API Endpoints

All `:siteId` / `siteId` values must be the demo site id; anything else answers 404 (read) or 403 (ingest).

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/collect` | Ingest a tracking event |
| `GET` | `/pixel.gif?siteId=&url=` | Transparent GIF pageview |
| `POST` | `/ecommerce/track` | Ingest an e-commerce event |
| `GET` | `/l/:code` | Redirect an existing link of the demo site + record click |
| `GET` | `/stats/:siteId` | Aggregated analytics |
| `GET` | `/behavior/:siteId` | Behavior metrics |
| `GET` | `/ecommerce/:siteId` | E-commerce metrics |
| `GET` | `/links/:siteId` | Links of the demo site with click counts |

Sites and links are managed with SQL (see `apps/api/migrations/`), not over the API.

### Stats Response Shape

```json
{
  "overview": { "visitors": 2401, "pageviews": 8142, "bounce_rate": 45.2, "avg_time": 134 },
  "live": { "visitors": 12 },
  "timeseries": [...],
  "top_pages": [...],
  "top_countries": [...],
  "devices": { "desktop": 60, "mobile": 35, "tablet": 5 },
  "browsers": [{ "browser": "Chrome", "visitors": 1200 }, ...],
  "os": [{ "os": "Windows", "visitors": 900 }, ...],
  "sources": [...],
  "utm_campaigns": [{ "campaign": "...", "source": "...", "medium": "...", "visitors": 42 }]
}
```

## Database Schema

D1 (SQLite), see `apps/api/migrations/0001_init.sql`: `sites`, `events`,
`links`, `ecommerce_events`. `ts` is Unix milliseconds (INTEGER), `created_at`
an ISO 8601 UTC string, `props` a JSON object stored as TEXT and read with
`json_extract()`.

## Integration

`POST /collect` expects `{ siteId, type, url, referrer?, utm?, props?, ts }` with `url`
as an absolute URL on the site's domain.

## Related Projects

- [@casoon/trackr](https://github.com/casoon/trackr) — Privacy-first analytics client library
- [trackr-demo](https://github.com/casoon/trackr-demo) — Demo implementation on Cloudflare D1

## License

LGPL-3.0-or-later
