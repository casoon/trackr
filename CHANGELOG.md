# Changelog

All notable changes to @casoon/trackr are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- **API:** `/collect` and `/ecommerce/track` accept events that a page on another domain sends straight to the portal; before, browsers blocked `sendBeacon` there and the events were lost.
- **Dashboard:** trend charts of traffic sources and topics also appear when there is only one source or topic; before, the report said the chart could not be created.
- **Docs:** the portal guide links the current installation section, and the package README and the overview no longer link demo pages that do not respond.

## [0.4.1] - 2026-12-28

### Changed

- **API:** `/ecommerce/track` checks its fields like `/collect`: events older than 24 hours or in the future, negative or non-numeric amounts, malformed currency codes and nested `props` get `400` with the fields listed. Details: [E-commerce](https://casoon.github.io/trackr/docs/guides/ecommerce/#sending-events).
- **Pages:** the project site uses the current shared theme (0.30.4).
- **Pages:** the footer links the matching CASOON service page.
- **Pages:** no links to the former product website any more; the project site is the place for trackr.

### Fixed

- **API:** `eur` and `EUR` are one currency in the e-commerce report, also for orders already stored; email addresses in the `props` and UTM values of shop events are redacted.
- **Client:** a page is counted once. Anchor links and routers that save the scroll position with `replaceState`, such as Astro's `ClientRouter`, no longer add pageviews, which made almost every visit look engaged. Hash routes (`#/about`) still count.
- **Docs:** the package README runs all three migrations on a fresh database and shows the right type for the GA4 adapter's `stripQueryParams`.
- **Portal:** the Docker image and the Node server respect `TRACKR_GPC`; before, they always used `count`.
- **Portal:** raising a site's retention no longer hides the days whose raw events were already deleted; the reports keep reading their daily totals.
- **Postgres adapter:** `postgres()` works with a connection URL in Node; before, the published package stopped with `Dynamic require of "events" is not supported`.
- **Server:** `stripPii` also redacts email addresses in query values, with an encoded `@`, in UTM values and in the referrer. `anonymizeIp` cuts compressed IPv6 addresses such as `2001:db8::1` to their network part.

## [0.4.0] - 2026-12-02

### Breaking

- **Client:** `init()` also sends an `engagement` event with the seconds a page was visible when it is hidden or left. The handler accepts the new type; a `trackr_events` table from an earlier version needs `migrations/002_engagement_events.sql`, custom storage adapters receive events of type `engagement`, and the GA4 adapter does not forward them.
- **Server:** The session ID needs a salt provider (`salt` in `createHandler()` and `createPixelHandler()`); without one, events carry no session ID. The hash now covers a secret daily salt, the site, the IP and the User-Agent, so it can no longer be traced back to an IP by trying all addresses. Details: [Privacy](https://casoon.github.io/trackr/docs/guides/privacy/).
- **Server:** `createSessionId()` takes `{ ip, ua, salt, siteId, anonymizeIp }` instead of `(ip, ua, date)`.
- **Server:** The handler refuses events whose `ts` is not within the last 24 hours, unknown `type` values, overlong fields and nested `props` with `400` and a JSON body listing the fields.
- **API:** `/collect` and `/pixel.gif` run the library's handlers: browser requests need an `Origin` on one of the site's domains, servers need forwarding mode with a secret. Responses and error bodies are the library's (`OK`, `{ error: "Invalid event", details }`). Pageview URLs are stored as path and query; migration 0006 converts stored absolute URLs.
- **API:** A bounce is now a session that is not engaged, as in GA4, and sessions count all events of a visitor; `avg_duration` is visible seconds per session. Migration 0009 recomputes daily totals with these rules. Details: [trackr and GA4 metrics](https://casoon.github.io/trackr/docs/guides/ga4-metrics/).

### Added

- **Client:** Optional interaction observers measure email, phone, outbound and download links and form submissions. The Astro integration enables them with `autoTrack`.
- **Client:** `init({ siteId })` sends the site id with every event.
- **Server:** `channelGroup()` assigns GA4's default channel groups from a referrer host and UTM parameters.
- **Server:** Forwarding mode: `createForwarder()` passes events from a server on the site's domain to a central endpoint, and `createHandler()` accepts them with the site's secret; `createSecret()` and `hashSecret()` create and hash secrets. Details: [Forwarding](https://casoon.github.io/trackr/docs/guides/forwarding/).
- **Server:** `memorySalt()` keeps a random salt per site and day in memory; `randomSalt()` creates one.
- **Server:** Multi-site: with `resolveSite`, the handler takes `siteId` from the body, refuses unknown sites and requests from foreign origins with `403`, and sets `siteId` on the event. The pixel takes `siteId` as a query parameter.
- **Server:** `country` is filled from the `CF-IPCountry` header (`countryHeader` to change or switch off).
- **Server:** `validateEvent()`, `getClientIp()`, `getCountry()`, `hostAllowed()`, `requestHost()` and `secretMatches()` are exported.
- **Server:** `detectDevice`, `detectBrowser` and `detectOs` are exported from `@casoon/trackr/server`.
- **Astro:** Integration `@casoon/trackr/astro`: one line in `astro.config.mjs` bundles the client and adds a tracking route on the site's own domain that forwards events to a trackr portal, with the secret read from the environment. Details: [Astro integration](https://casoon.github.io/trackr/docs/guides/astro/).
- **Zaraz:** trackr as a Cloudflare Zaraz tool: a Managed Component (`zaraz.js`, `@casoon/trackr/zaraz`) forwards pageviews and events to a trackr portal with the visitor's IP, User-Agent and country, without storing anything in the browser. Details: [Zaraz](https://casoon.github.io/trackr/docs/guides/zaraz/).
- **Store:** `salt(siteId, day)` keeps the daily salt in the database and deletes earlier days; events store the session ID (migration 0002).
- **Store:** A site can have further domains in `site_domains` and a `retention_days` setting (migration 0003); `getSite()` returns `domains` and `retention_days`.
- **Store:** `postgresStore()` from `@casoon/trackr-store/postgres` and `migrate:postgres` to apply the migrations to `DATABASE_URL`.
- **Store:** Daily totals in `daily_stats` (migration 0004): `rollup(siteId, day)` computes a day, `maintain()` rolls up yesterday and deletes raw events past each site's `retention_days` after rolling them up. On Postgres both are SQL functions (`trackr_rollup`, `trackr_maintain`) that `pg_cron` can call.
- **Store:** Accounts and sessions in `users`, `user_sites` and `sessions` (migration 0007, password and session token as hashes only); `listSites()`, `getUserByEmail()`, `createSession()`, `getSessionUser()`, `deleteSession()`.
- **Store:** Site and account management: `createSite()`, `updateSite()`, `deleteSite()`, `addDomain()`, `removeDomain()`, `listSecrets()`, `addSecret()`, `removeSecret()`, `listUsers()`, `createUser()`, `updateUser()`, `deleteUser()`, `createLink()`, `deleteLink()`.
- **Store:** `renewSession()` and `deleteUserSessions()`; `countLoginFailures()`, `recordLoginFailure()` and `clearLoginFailures()` on `login_failures` (migration 0008). `getLink(code)` resolves a code across sites.
- **Store:** `migratePostgres()` applies the Postgres migrations to a connection string, `migrate()` takes the migrations directory, and `postgresStore()` a pool size (`max`).
- **Store:** Forwarding secrets of a site in `site_secrets` (migration 0005, hashes only); `getSite()` returns `secret_hashes`. `pnpm --filter @trackr/api site-secret <siteId>` creates one.
- **Store:** `packages/store` (`@casoon/trackr-store`, not yet published) reads and writes all analytics data through one interface on Postgres and on SQLite / Cloudflare D1, with migrations for both. The API uses it on D1.
- **Portal:** `/stats` reports visitors and pageviews by hostname. Migration 0011 keeps hostname and hostname-plus-page totals after raw events expire. The standalone Postgres adapter requires migration 003 before updating.
- **Portal:** `/stats` reports session entries by hostname and page, and counts changes between hostnames within a session. Daily totals keep both reports after raw events expire.
- **Portal:** `/stats` reports detailed session sources, including AI assistants, Google organic search, other search engines, GitHub and LinkedIn. The existing source rollups cover historical trackr sessions.
- **Portal:** `/quality` reports non-engaged and single-page zero-second sessions, plus daily crawler and scraper counts. Migration 0014 adds bot counters and daily session quality rollups.
- **Portal:** Site rules configure content groups, intent, interest weights, key events and funnel steps. The admin offers presets for new sites, and migration 0015 adds archived funnel and intent reports.
- **Portal:** Connect Google Search Console per site and import finalized search metrics daily. The SEO API reports queries, pages, search intent, ranking opportunities and quick wins. Details: [Search Console](https://casoon.github.io/trackr/docs/guides/search-console/).
- **Portal:** E-commerce by channel, campaign and code: orders count for the source of their visit, with conversion rate per source and a comparison period in `/ecommerce`. Daily totals (migration 0010) keep the figures after the raw e-commerce events expire with the site's retention, which now applies to them too. Details: [E-commerce](https://casoon.github.io/trackr/docs/guides/ecommerce/).
- **Portal:** Visitors who send Global Privacy Control (`Sec-GPC: 1`) are only counted, without session ID, device, country or referrer; `TRACKR_GPC` switches to `drop` or `off`. The library has `respectGpc` and `StorageAdapter.count()`, and `createForwarder()` passes the signal on. Details: [Privacy policy and records](https://casoon.github.io/trackr/docs/guides/legal/#consent-and-legal-basis).
- **Portal:** Advertising costs per campaign and day (`POST /api/admin/sites/:id/costs`, JSON or CSV): the e-commerce report shows cost, ROAS and cost per order of each campaign. Admin page with CSV upload and cost columns in the campaign table. Migration 0018. Details: [E-commerce](https://casoon.github.io/trackr/docs/guides/ecommerce/#advertising-costs).
- **Portal:** `trackr import ga4` imports a site's daily numbers from a Google Analytics 4 property with a service-account key; days with trackr data of their own are skipped. `/stats` counts imported days, marks them in `timeseries` (`source`) and returns `imported_days`; the dashboard notes them as approximate. Details: [Import GA4 history](https://casoon.github.io/trackr/docs/guides/ga4-import/).
- **Portal:** Docker image (`Dockerfile`, `compose.yaml` with Postgres) with the dashboard, the API and the nightly maintenance; `trackr admin <email>` creates the first admin and `trackr migrate` applies migrations. Details: [Running the portal](https://casoon.github.io/trackr/docs/guides/portal/).
- **API:** `/stats` and `/behavior` support weekday-aligned comparisons with a previous period or the prior year.
- **API:** `/stats` returns `sessions`, `events` and `engagement_rate` in `overview`, `channels` (sessions, engaged sessions and users per channel group) and `events` (custom events by name). Details: [trackr and GA4 metrics](https://casoon.github.io/trackr/docs/guides/ga4-metrics/).
- **API:** Runs on Postgres through a Hyperdrive binding instead of D1; `/collect` accepts events from every domain of the site.
- **API:** A nightly cron trigger runs `maintain()`; `/stats` reads days past the retention from the daily totals.
- **API:** Accounts: `/auth/login`, `/auth/logout` and `/auth/me` with an HttpOnly session cookie; admins read every site, viewers the sites assigned to them, and everyone the public demo site. `/sites` lists the readable sites. `pnpm --filter @trackr/api user <email> [admin|viewer]` creates an account or resets its password.
- **API:** Login throttle: after five failed sign-ins for an email or twenty from an IP within 15 minutes, `/auth/login` answers `429` for 15 minutes. Only hashes of the email and of the salted IP are kept (migration 0008).
- **API:** Sessions renew while in use and end after 30 days without a visit; `/auth/logout-all` ends every session of the account.
- **Dashboard:** Prioritized analytics findings include measured evidence and recommended actions. Every report can be exported to Markdown or saved as a PDF through the browser’s print dialog.
- **Dashboard:** Ten adaptive reports with site-specific navigation, shareable filters and comparisons, server-rendered Chartlet diagrams with data tables, a light/dark theme, and a print view. Migration 0017 preserves entry-filtered analytics and funnel details after raw data expires.
- **Dashboard:** The overview uses GA4's terms (users, sessions, views, engagement rate, average engagement time); the traffic sources page lists channel groups.
- **Dashboard:** Sign-in page (`/login/`), a site switcher for users with several sites (`?site=<id>`), sign-out and "Sign out everywhere"; without signing in it shows the public demo site, and without one it sends visitors to the sign-in page, which then offers no demo link.
- **Dashboard:** Admin area at `/admin/`: sites with domains, retention, forwarding secrets, short links (own or random code) and the line to embed the site with the Astro integration, and accounts with role, sites and password reset; secrets and passwords are shown once. The API routes are under `/admin/`.
- **Docs:** [Privacy policy and records](https://casoon.github.io/trackr/docs/guides/legal/): what trackr processes and for how long, the legal basis, hosting choices, and templates for the privacy policy (German and English), the record of processing and the technical measures.
- **Docs:** [Running the portal](https://casoon.github.io/trackr/docs/guides/portal/): Cloudflare or Docker, what each needs, and the steps to the first measured page view.
- **Docs:** [Upgrading from 0.3](https://casoon.github.io/trackr/docs/guides/upgrading/): salt provider, database migrations, engagement events and the stricter validation, step by step.

### Changed

- **Server:** The client IP is read from `CF-Connecting-IP` first, then `X-Real-IP`, then `X-Forwarded-For`; `clientIp` replaces the lookup.
- **Pixel:** The pixel handler detects device, browser and OS like `createHandler()` and marks its events with `props.pixel = true`.
- **API:** `/collect` and `/pixel.gif` store a salted session ID and validate with `validateEvent()` from the library.
- **API:** `/collect`, `/pixel.gif` and `/ecommerce/track` accept every site in the database, no longer only the demo site; `/ecommerce/track` checks the origin or forwarding secret like `/collect`. `/l/:code` redirects links of every site. Read routes no longer send CORS headers and are cached privately.
- **API:** The API runs inside the dashboard's worker under `/api` (link redirects stay on `/l/:code`), with the nightly cron; the separate `trackr-api` worker is gone. The dashboard reads from `/api` on its own origin.
- **API:** `/stats` counts visitors by daily session ID, sessions by a 30-minute gap and bounces as sessions with one page; `pageviews` counts only pageviews, no longer all events.
- **Dashboard:** The pages are a static build: the worker serves them from its assets and the API under `/api`; the Astro Cloudflare adapter is gone. `pnpm dev` takes the API from `pnpm dev:worker` (port 8787).
- **Dashboard:** An admin of an installation without sites starts in the admin area instead of the sign-in page.
- **Docs:** the project site uses the current shared theme (0.19.0) and ends with a link to the quickstart.
- **Contributors:** The repository is a pnpm workspace: the library is in `packages/trackr`, the API and dashboard from the former trackr-dashboard repository are in `apps/` under AGPL-3.0-or-later.

### Fixed

- **Pixel:** `@casoon/trackr/server` no longer creates a `Response` when it is imported, which stopped Cloudflare Workers from starting.
- **API:** `/behavior` groups entry and exit pages, page flow and bounce rate per page by session instead of by timestamp, and lists custom events, which it missed before.

## [0.3.1] - 2026-10-27

### Fixed

- **npm:** `package.json` names the repository, homepage and issue tracker, which the npm page shows and which npm provenance requires.

### Changed

- **Releases:** the package is published from a release workflow with npm Trusted Publishing (provenance, no stored token), after approval in the `npm` environment.

## [0.3.0] - 2026-10-14

### Added

- `utm` on `TrackrEvent`: the server handler passes the UTM object from the request body through to storage.
- `migrations/001_create_trackr_events.sql` with the `trackr_events` table and its indexes, shipped in the package.

### Changed

- The Postgres adapter writes the `os` and `utm` (JSONB) columns.

## [0.2.0] - 2026-04-14

### Added

- `storage/ga4`: server-side forwarding to the GA4 Measurement Protocol, no GA script in the browser.
- `storage/multi`: fan-out of every event to several adapters.
- `storage/webhook`: POST events to any URL, with HMAC-SHA256 signature (`X-Trackr-Signature`) and retry with exponential backoff on 5xx.
- `storage/batch`: buffers events and flushes by size or time, using `saveBatch()` where the wrapped adapter has it.
- `server/pixel`: `createPixelHandler()` answers with a transparent 1×1 GIF and records a pageview.
- `os` on `TrackrEvent`, detected from the User-Agent on the server.
- SPA tracking: `pushState`, `replaceState`, `popstate` and `hashchange` record a pageview.
- `script.js`: browser build as an IIFE exposing `window.trackr`.
- PII key patterns for query parameters and `sanitizeProps()` for event properties; email addresses in URL paths and string properties are redacted.

### Changed

- Session IDs are a SHA-256 hash of anonymized IP, User-Agent and date (16 hex characters).
- Privacy protections (`anonymizeIp`, `stripPii`) are on by default.

### Fixed

- UTM keys are stored without the `utm_` prefix.
- `sendBeacon` sends `Content-Type: application/json`.

## [0.1.1] - 2025-12-13

### Added

- The client extracts `utm_source`, `utm_medium`, `utm_campaign`, `utm_term` and `utm_content` and sends the full path including the query string.

## [0.1.0] - 2025-12-13

### Added

- Client `init()` and `track()`, server `createHandler()` with bot filter and privacy options, Postgres and external-API storage adapters.
