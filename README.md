# trackr

Privacy-first analytics for websites: no cookies, nothing stored on the visitor's device, personal data removed on the server before anything is stored.

Documentation: https://casoon.github.io/trackr/

## Repository

| Path | What | License |
|---|---|---|
| [`packages/trackr`](packages/trackr) | `@casoon/trackr` on npm: browser script, server handler, storage adapters | LGPL-3.0-or-later |
| [`apps/api`](apps/api) | API (Hono): ingest, stats, accounts, admin, links, pixel | AGPL-3.0-or-later |
| [`apps/dashboard`](apps/dashboard) | Portal: dashboard (Astro) with the API, as Cloudflare Worker or Node server (`Dockerfile`) | AGPL-3.0-or-later |
| [`packages/store`](packages/store) | Database layer on Kysely: Postgres and SQLite / Cloudflare D1 | LGPL-3.0-or-later |
| [`packages/shared`](packages/shared) | Types shared by API and dashboard | LGPL-3.0-or-later |
| [`site`](site), [`docs`](docs) | Project site on GitHub Pages | — |

API, dashboard and installation (Docker or Cloudflare): [apps/README.md](apps/README.md).

## Development

pnpm workspace (pnpm 9, Node 24):

```bash
pnpm install
pnpm build
pnpm test
pnpm typecheck
pnpm lint
```

The store tests run on SQLite; with a Postgres they wipe and use, they also run there and
compare both dialects:

```bash
TRACKR_TEST_PG=postgres://localhost/trackr_dev pnpm --filter @casoon/trackr-store test
```

The project site has its own lockfile and is installed outside the workspace:

```bash
cd site && pnpm install --ignore-workspace && pnpm dev
```

Changes: [CHANGELOG.md](CHANGELOG.md).

## Author

Built and maintained by [Jörn Seidel](https://www.casoon.de/joern-seidel/) ([CASOON](https://www.casoon.de/)). Background and design decisions are described in an article on Insights (in German): [Webseiten-Analytics ohne Cookies: Warum du keinen Cookie-Banner brauchst](https://insights.casoon.de/artikel/website-analytics-ohne-cookies-trackr-dsgvo/).
