# trackr

Privacy-first analytics for websites: no cookies, nothing stored on the visitor's device, personal data removed on the server before anything is stored.

Documentation: https://casoon.github.io/trackr/

## Repository

| Path | What | License |
|---|---|---|
| [`packages/trackr`](packages/trackr) | `@casoon/trackr` on npm: browser script, server handler, storage adapters | LGPL-3.0-or-later |
| [`apps/api`](apps/api) | API (Hono on Cloudflare Workers, D1): ingest, stats, links, pixel | AGPL-3.0-or-later |
| [`apps/dashboard`](apps/dashboard) | Dashboard (Astro) | AGPL-3.0-or-later |
| [`packages/shared`](packages/shared) | Types shared by API and dashboard | LGPL-3.0-or-later |
| [`site`](site), [`docs`](docs) | Project site on GitHub Pages | — |

API and dashboard: [apps/README.md](apps/README.md).

## Development

pnpm workspace (pnpm 9, Node 24):

```bash
pnpm install
pnpm build
pnpm test
pnpm typecheck
pnpm lint
```

The project site has its own lockfile and is installed outside the workspace:

```bash
cd site && pnpm install --ignore-workspace && pnpm dev
```

Changes: [CHANGELOG.md](CHANGELOG.md).
