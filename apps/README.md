# trackr API and dashboard

The API (`apps/api`) and the dashboard (`apps/dashboard`) of trackr, licensed under
AGPL-3.0-or-later (see `LICENSE` in this folder). The library in `packages/trackr` stays
LGPL-3.0-or-later.

## What it is

The trackr portal: it records the visits of every site in its database and shows them
to signed-in users. Admins see every site, viewers the sites assigned to them. One
site can be public (`DEMO_SITE_ID`): https://trackr-dashboard.casoon.dev shows the
visits of the trackr homepage (https://trackr.casoon.de) without signing in.

One origin: the API under `/api/*` (and link redirects under `/l/*`), the static
dashboard pages everywhere else (`apps/dashboard/src/portal.ts`). It runs on Cloudflare as
one worker with a nightly cron (`src/worker.ts`), or as a Node server in a Docker image
(`src/node/server.ts`).

The demo site id lives in `apps/dashboard/wrangler.toml` (`DEMO_SITE_ID`),
`apps/dashboard/src/demo.ts` and `apps/api/seeds/demo_site.sql`. Without
`DEMO_SITE_ID` no site is public.

## Global Privacy Control

A visitor whose browser sends `Sec-GPC: 1` is only counted: `daily_stats` gets one more
page view (source `gpc`) for the page and day, with no row for the visit, no session ID and
none of device, country or referrer. Orders keep their sums, but no order ID and no source.
`TRACKR_GPC` sets the behaviour: `count` (default), `drop` (store nothing) or `off`
(ignore the signal).

## Installation

### Docker (Node server, Postgres)

The image serves the pages and the API on port 3000, applies the migrations at start and
runs the nightly maintenance itself. `compose.yaml` in the repository root starts it with
a Postgres of its own:

```bash
POSTGRES_PASSWORD=<choose one> docker compose up -d
docker compose exec trackr trackr admin you@example.com   # prints the password once
```

Then sign in at http://localhost:3000/ and add the first site in the admin area. Any
Postgres 15 or newer works instead of the bundled one (Supabase, Neon, a server of your
own): run only the `trackr` service with your `DATABASE_URL`.

| Variable | |
|---|---|
| `DATABASE_URL` | `postgres://user:password@host:5432/db` (required) |
| `PUBLIC_URL` | The address users open, e.g. `https://trackr.example.com`. Set it behind a TLS-terminating proxy: the login cookie is then `Secure` and the origin check matches |
| `PORT` | Default `3000` |
| `DEMO_SITE_ID` | A site anyone may read without signing in (optional) |
| `TRACKR_GPC` | `count` (default), `drop` or `off`, see [Global Privacy Control](#global-privacy-control) |

`trackr migrate` applies the migrations without a restart; `trackr admin <email>` also
gives an existing account a new password and the admin role; `trackr import ga4` brings in
a site's history from Google Analytics 4 ([guide](../docs/guides/ga4-import.md)). Without Docker:
`pnpm --filter @trackr/dashboard build:node` puts the server, pages and migrations into
`apps/dashboard/dist-node/`; start it with `node dist-node/server.js` (the CLI is
`node dist-node/cli.js`).

### Cloudflare (Worker, D1 or Postgres)

One worker with the pages as static assets, the API and a cron trigger. In
`apps/dashboard/wrangler.toml`, set the worker `name`, the D1 `database_id` (from
`wrangler d1 create trackr --jurisdiction eu`; the jurisdiction keeps the data in the EU and can only be set at creation) or a Hyperdrive binding (see [Postgres](#postgres)), and
remove `DEMO_SITE_ID` unless one site should be public. Then:

```bash
pnpm install
pnpm --filter @casoon/trackr build
cd apps/dashboard
pnpm db:migrate:remote        # D1; Postgres: see below
pnpm run deploy
```

The first admin: `pnpm --filter @trackr/api user you@example.com` prints a password and
the SQL for it, run with `pnpm wrangler d1 execute DB --remote --command "<SQL>"`. On
Postgres, `DATABASE_URL=… node dist-node/cli.js admin you@example.com` (after
`pnpm build:node`) writes it directly.

## Accounts

Users sign in with email and password; the session is an HttpOnly cookie whose token
the database keeps only as a SHA-256 hash (`sessions`). A session ends after 30 days
without a visit; "Sign out everywhere" ends all sessions of the account. Passwords are
stored as PBKDF2-SHA-256 hashes (`users`). An admin sees every site; a viewer sees the
sites in `user_sites`.

After five failed sign-ins for one email, or twenty from one IP, within 15 minutes, the
sign-in answers `429` for 15 minutes. `login_failures` keeps a SHA-256 of the email and of
the IP with the day's secret salt, never the address itself, and forgets rows after a day.

The first admin comes from the command line ([Installation](#installation)). On D1 it
prints a new password and the SQL that stores its hash (an existing email keeps role and
sites):

```bash
pnpm --filter @trackr/api user you@example.com            # admin
pnpm --filter @trackr/api user customer@example.com viewer
cd apps/dashboard && pnpm wrangler d1 execute DB --remote --command "<printed SQL>"
```

## Dashboard

Signed-in users pick the site in the header (`?site=<id>` in the URL); without signing in
the dashboard shows the public demo site, or the sign-in page at `/login/` if there is none.
An admin of an installation without sites starts in the admin area.

The core reports are Overview, Pages & Content, Sources & AI, Quality & Bots,
Growth, and Insights. Each site can also show Topics & Interests, Conversions &
Funnels, E-commerce, and SEO & Search. The navigation follows the site's data and
rules. Search Console always requires an account with access to the site, including
on a public demo site.

Choose a date preset or custom range and compare it with the previous period or year.
Dates are UTC and comparisons align weekdays. Host, content group, and detailed
traffic source can be combined. They select sessions and funnels by their entry.
The site, dates, and filters are stored in the report URL. Shop financial metrics
cover the whole site. Search Console totals cover the whole property, and the host
filter narrows its page list. The dashboard shows site-wide daily unique visitors
with no entry filters. Migration 0017 preserves the detailed entry breakdowns on
each maintenance run while raw data is available.

Chartlet renders on the server for Worker and Node, with data tables and a
light-theme print view. The portal exposes
`GET /api/sites/:siteId/capabilities`, `GET /api/dashboard/:siteId/:view`,
`GET /api/insights/:siteId`, and `GET /api/charts/:siteId/:key` (optional
`view` and `format=html|svg|spec`). Reports share the date and filter parameters. Add `format=markdown` to a dashboard
report to download its metrics, tables, insights and chart data. In the portal,
**PDF exportieren** opens the print dialog, where **Save as PDF** creates a file
with light charts and the complete report tables. Both exports use the selected
website, date range, comparison and filters.

Insights are rule-based. Search Console quick wins use positions 4–15, the site's
minimum impressions and CTR below 1%. Contact findings require at least 20 contact
page views. Funnel findings require at least 20 sessions at the preceding step
and a drop of at least 50%. Referral findings require at least ten sessions and
95% bounce. Articles with 20 daily visitors and observed AI referrals or crawler
requests can produce recommendations. The report includes the observation,
priority and a concrete action for each finding.

## Parallel pilot

The CASOON deployment uses `apps/dashboard/wrangler.pilot.toml` with a separate,
EU-bound D1 database. There is no public demo in this installation. Its two
entries cover `casoon.de`, `www.casoon.de`, `insights.casoon.de`, and
`satower-mosterei.de` with its `www` host. Raw events have a 30-day retention.
The pilot discards requests that send Global Privacy Control.

1. Identify the existing analytics stream for each site and verify that both
   are producing data. Record the site, included hostnames, GA4 property time
   zone, and the contact or booking events used in the existing reports.
2. Connect the websites through the [first-party integration](../docs/guides/astro.md).
   Use the pilot's `/api/collect` and a distinct forwarding secret per site.
   Verify one navigation, one interaction and one GPC-enabled visit on each site.
   Keep the existing consent and measurement configuration active.
3. Compare complete days for the same hosts and page paths. Start with pageviews
   and sessions, then check contact or booking events and top referrers.
   Trackr counts visitors as daily uniques and GA4 may use a consented subset.
   Record those differences separately from missing events or broken forwarding.
4. Review the overlap with the site owners before removing the legacy measurement.
   Recheck the live pages and the Trackr collector after the cutover.


## Tech Stack

- **API:** Hono, under `/api` of the portal
- **Frontend:** Astro (static build), server-rendered Chartlet charts, and Alpine.js in account screens
- **Database:** Cloudflare D1 (`trackr`, binding `DB`) or Postgres through Hyperdrive (binding `HYPERDRIVE`); in Docker, Postgres (`DATABASE_URL`). Read and written only through `@casoon/trackr-store` (`packages/store`)
- **Deployment:** one Cloudflare Worker (`trackr-dashboard`), or the Docker image (`Dockerfile`, `compose.yaml`)

## Development

```bash
pnpm install

pnpm --filter @casoon/trackr build   # the API imports the library's build

# Dashboard and API with a local D1 (SQLite under apps/dashboard/.wrangler/, never the remote DB)
cd apps/dashboard
pnpm db:migrate:local          # wrangler d1 migrations apply DB --local
pnpm wrangler d1 execute DB --local --file ../api/seeds/demo_site.sql
pnpm dev:worker                # pages and API on http://localhost:8787/
pnpm dev                       # second terminal: pages with hot reload on :4321, API from :8787
```

Links of the demo site are rows in `links`, added with SQL, e.g.
`pnpm wrangler d1 execute DB --local --command "INSERT INTO links (code, site_id, url) VALUES (...)"`
(from `apps/dashboard`).

API tests (`cd apps/api && pnpm test`) apply the migrations to a throwaway local
D1 in `apps/api/.wrangler/test-state` and read it through `getPlatformProxy`;
they never reach the remote database.

## Migrations

The schema lives in `packages/store/migrations/`: `sqlite/` (also used by D1)
and `postgres/`, one file per change in both, same number and name. Wrangler
records applied D1 files in the `d1_migrations` table; on Postgres and SQLite
outside Cloudflare, `migrate()` from `@casoon/trackr-store/migrate` records them
in `trackr_migrations`. After adding a file:

```bash
cd apps/dashboard
pnpm db:migrate:local    # local D1
pnpm db:migrate:remote   # remote D1 "trackr" (before deploying code that needs it)
```

A new D1 database also needs the demo site row:
`pnpm wrangler d1 execute DB --local --file ../api/seeds/demo_site.sql` (or `--remote`).

## Postgres

The API uses Postgres instead of D1 when `apps/dashboard/wrangler.toml` has a Hyperdrive binding
named `HYPERDRIVE`; it then ignores `DB`. Any Postgres 15 or newer works (Supabase,
Neon, a server of your own).

```bash
# Apply the migrations (direct connection, not through Hyperdrive)
DATABASE_URL=postgres://user:password@host:5432/db pnpm --filter @casoon/trackr-store migrate:postgres

# Hyperdrive config in front of the same database
pnpm wrangler hyperdrive create trackr --connection-string="postgres://user:password@host:5432/db"
```

Then add the binding with the id wrangler prints, and insert the site rows
(`apps/api/seeds/demo_site.sql` works on Postgres too):

```toml
[[hyperdrive]]
binding = "HYPERDRIVE"
id = "<id>"
```

Locally, `wrangler dev` connects to the database in `localConnectionString` (or the
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` variable); the URL must
contain a user and a password, even if the server does not check it.

## Admin area

Admins manage sites and accounts at `/admin/`: add and delete sites, further domains,
retention and forwarding secrets; add accounts, set their role and sites, give them a new
password, delete them. New secrets and passwords are shown once and stored as hashes.
Each site shows the line that embeds it with the
[Astro integration](https://casoon.github.io/trackr/docs/guides/astro/).

## Sites

A site row has a primary `domain`; further domains it may send from go into
`site_domains` (`site_id`, `domain`). Subdomains of any of them are accepted.
`retention_days` (default 60) is how long raw events are kept. Raising it does not bring
deleted events back; their days keep showing the daily totals.

A server on the site's domain can forward events with the visitor's IP, User-Agent and
country ([Forwarding](https://casoon.github.io/trackr/docs/guides/forwarding/)). It needs a
secret whose SHA-256 is in `site_secrets`, created in the admin area (or with
`pnpm --filter @trackr/api site-secret <siteId>`, which prints the secret and the `INSERT`
for its hash). A new secret can be added before the old one is revoked, for rotation.

## Daily totals and retention

Raw events are kept for `retention_days`; after that only daily totals remain, in
`daily_stats` (one row per site, UTC day, dimension and value). `/stats` reads days within
the retention from raw events and older days from `daily_stats`, counting both the same way:

- visitors: distinct daily session IDs (they rotate daily, so a range shows the sum of daily visitors)
- sessions: events of one visitor with gaps of at most 30 minutes, with at least one pageview
- engaged: a session with 2+ pageviews, a custom event or more than 10 visible seconds (`engagement` events); a bounce is a session that is not engaged
- channels: per session from its first pageview's referrer and UTM parameters
- pageviews: events of type `pageview` only

What these mean next to GA4: [trackr and GA4 metrics](https://casoon.github.io/trackr/docs/guides/ga4-metrics/).

Behaviour, e-commerce and link clicks read raw data only, so they cover the retention period.
E-commerce events are not deleted.

A cron trigger of the worker (`[triggers]` in `apps/dashboard/wrangler.toml`, 02:15 UTC) runs
`maintain()` from the store: daily totals for yesterday, then daily totals and deletion
of raw events past the retention. To run it by hand, or without Workers, call
`store.maintain()`; the Docker image runs it itself at the same time. On Postgres the same
steps are SQL functions, so `pg_cron` can run them instead:

```sql
SELECT cron.schedule('trackr-maintain', '15 2 * * *', 'SELECT trackr_maintain()');
```

## Deploy

```bash
pnpm --filter @casoon/trackr build
cd apps/dashboard && pnpm run deploy    # worker trackr-dashboard: pages, /api, cron
docker build -t trackr .                # or the Docker image
```

## API Endpoints

Paths are relative to `/api` (`/l/:code` also answers without it). Ingest (`/collect`,
`/pixel.gif`, `/ecommerce/track`) accepts every site in the database from its domains, or
forwarded with its secret (the pixel without an origin check); read routes answer
`404` for sites the request may not read.

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/auth/login` | Sign in with `{ email, password }`; sets the session cookie |
| `POST` | `/auth/logout` | End the session |
| `POST` | `/auth/logout-all` | End every session of the signed-in account |
| `GET` | `/auth/me` | The signed-in account, or 401 |
| `GET` | `/sites` | Sites the request may read (the demo site is marked `demo`) |
| `GET`, `POST`, `PATCH`, `DELETE` | `/admin/sites…`, `/admin/users…` | Admin area (admins only) |
| `POST` | `/collect` | Ingest a tracking event |
| `GET` | `/pixel.gif?siteId=&url=` | Transparent GIF pageview |
| `POST` | `/ecommerce/track` | Ingest an e-commerce event |
| `GET` | `/l/:code` | Redirect a short link + record click |
| `GET` | `/stats/:siteId` | Aggregated analytics |
| `GET` | `/behavior/:siteId` | Behavior metrics |
| `GET` | `/ecommerce/:siteId?compare=previous\|year` | E-commerce metrics, optionally with a comparison period ([guide](../docs/guides/ecommerce.md)) |
| `GET` | `/links/:siteId` | Links of a site with click counts |

Admins manage sites, accounts and short links in the admin area (`/admin/`); link codes
are unique across sites.

### Stats Response Shape

```json
{
  "overview": { "visitors": 2401, "sessions": 2950, "pageviews": 8142, "events": 310,
                "engagement_rate": 54.8, "bounce_rate": 45.2, "avg_duration": 134, "live": 12,
                "imported_days": 0 },
  "channels": [{ "channel": "Organic Search", "sessions": 1200, "engaged_sessions": 700, "visitors": 1100 }, ...],
  "events": [{ "name": "signup", "count": 40, "visitors": 38 }, ...],
  "timeseries": [{ "date": "2026-11-01", "visitors": 80, "pageviews": 240, "source": "trackr" }, ...],
  "top_pages": [...],
  "top_countries": [...],
  "devices": { "desktop": 60, "mobile": 35, "tablet": 5 },
  "browsers": [{ "browser": "Chrome", "visitors": 1200 }, ...],
  "os": [{ "os": "Windows", "visitors": 900 }, ...],
  "sources": [...],
  "utm_campaigns": [{ "campaign": "...", "source": "...", "medium": "...", "visitors": 42 }]
}
```

`detailed_sources` reports sessions and engaged sessions by first-page source,
including AI Search & Assistants, Google Organic Search, Other Search Engines,
GitHub and LinkedIn. An explicit UTM source takes precedence over the referrer.
The report uses the same source rollups as `channels` and covers trackr sessions
with source information. Imported GA4 channel totals still appear in `channels`.

`landing_pages` lists the top 10 entry pages as `{ host, url, sessions }`. A
session counts once, at its first pageview. Older events without a hostname can
appear with `host: null`. `host_transitions` lists `{ from_host, to_host, transitions }`
for consecutive pageviews on different known hosts within the same UTC-day session.
A transition is counted at the destination pageview. Both reports use trackr
events and their daily rollups. Days whose raw events expired before these
reports were rolled up have no navigation figures.

### Period comparisons

`/stats/:siteId` and `/behavior/:siteId` accept `compare=previous|year|none`.
Previous moves the inclusive range back by the minimum number of whole weeks
that covers its length. Year moves it back by 52 weeks. The response includes
the prior range and report under `comparison`, plus `prev` and `delta_pct` maps
on current rows and metric blocks. A missing row from the prior report or a
zero baseline yields a null percentage. Live visitors are outside the comparison.
Behavior comparisons require raw data for both periods. If either starts before
the retention cutoff, `comparison.available` is false.

### Traffic quality

`GET /quality/:siteId?from=&to=` returns session quality by UTC day and by
landing host, country and source. Single-page, zero-second sessions and
non-engaged sessions are separate signals. Totals survive raw-data retention.
Historic days without a quality rollup have no quality data.

Recognized crawler and scraper requests reaching collection or the pixel are
counted by UTC day, hostname, category and canonical bot name and excluded from
visit events. The bot report includes whole days even for partial-day ranges.
The User-Agent signature identifies bots heuristically. The counters store
no raw User-Agent, IP address or session ID.

### Site rules and funnels

New sites can select a preset in the admin. For an existing site, use
`GET /admin/sites/:id/rules` to read the configuration and
`PATCH /admin/sites/:id/rules` to replace it. Send a preset such as
`{ "preset": "b2b-content" }` or a full configuration with arrays named
`content_groups`, `intent_rules`, `interest_weights`, `key_events` and `funnels`.
The optional `source_overrides` array maps sources to custom labels in
`/stats`, using entries such as
`{ "label": "Code hosting", "sources": ["github.com", "github"] }`.

Path rules match an exact path or a prefix ending in `*`. Higher priority wins
and list order breaks ties. Content rules have a `name` and a `businessRelevant`
flag. Intent rules have a `name`. Interest rules have a `score` from 0 to 100.
Key events have an `eventName`, `label` and `category`. Classification and
key-event flags are saved as events arrive.

`GET /intent/:siteId` reports interest scores, key-event counts, content groups,
intents and pages marked as business relevant. `GET /funnels/:siteId` reports
consecutive steps reached by timestamp within a UTC day and a 30-minute inactivity
window. A step accepts paths, content groups (`field: "content_group"`), named
events or shop event types via its `match` array. Each event can advance one step.
An example booking funnel is:

```json
{
  "id": "booking",
  "name": "Appointment booking",
  "steps": [
    { "label": "Appointments", "type": "pageview", "match": ["/termine*"] },
    { "label": "Select", "type": "event", "match": ["booking_slot_select"] },
    { "label": "Confirm", "type": "event", "match": ["booking_confirm"] }
  ]
}
```

The built-in shop funnel appears when shop events are present. Shop visits
with a visitor User-Agent use the same daily session hash as pageviews.
Global Privacy Control count mode keeps aggregate shop totals without a
session hash or key event. Archived days use the stored funnel counts for
the current definition's revision. Changing the steps recomputes retained
raw data and starts a new history for archived days. Funnel ranges cover
whole UTC days.

### Google Search Console

Configure each site in **Admin → Google Search Console**. The portal uses
an encrypted service-account key and imports finalized web search data during
its nightly maintenance. **Sync now** runs the same bounded daily import.
`GET /seo/:siteId` serves the SEO report to users with explicit site access.
Setup, query classification, ranking thresholds and report parameters are
documented in [Google Search Console](../docs/guides/search-console.md).

## Database Schema

See `packages/store/migrations/`: `sites`, `site_domains`, `site_secrets`, `events`, `salts`,
`daily_stats`, `daily_bots`, `site_rules`, `business_daily`, `funnel_daily`, `site_gsc_config`, `gsc_site_daily`, `gsc_query_daily`, `gsc_page_daily`, `links`, `ecommerce_events`, `daily_ecommerce`, `users`, `user_sites`, `sessions`, `login_failures`. `ts` is Unix milliseconds (INTEGER), `created_at`
an ISO 8601 UTC string, `props` a JSON object stored as TEXT and read with
`json_extract()`.

## Integration

`POST /api/collect` runs the library's `createHandler` and expects
`{ siteId, type, url, referrer?, utm?, props?, ts }`. From a browser, `Origin` must be a domain
of the site; a forwarding server sends `Authorization: Bearer <secret>` and
`client: { ip, ua, country }` instead. Pageviews are stored with path and query only.

## Related Projects

- [@casoon/trackr](https://github.com/casoon/trackr) — Privacy-first analytics client library
- [trackr-demo](https://github.com/casoon/trackr-demo) — Demo implementation on Cloudflare D1

## License

LGPL-3.0-or-later
