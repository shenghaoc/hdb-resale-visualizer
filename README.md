> **Note for AI Agents:** Please read `AGENTS.md` before proposing or making any changes to this repository to ensure architecture and data pipeline invariants are strictly preserved.

# HDB Resale Visualizer

Map-first Singapore HDB resale explorer built for real buying decisions, not price prediction. The app uses official public datasets, stores them in a database (Neon Postgres in production, Cloudflare D1 as the fallback and rollback store), and serves a fast React UI through a Cloudflare Worker that reuses the handlers under `functions/api/*`.

## Stack

- Vite + React 19 + TypeScript (frontend)
- Cloudflare Worker routing same-origin API handlers from `functions/api/*`. Public reads are served from Neon via Hyperdrive: the committed `wrangler.jsonc` sets `PUBLIC_DATA_BACKEND` to `neon`. Cloudflare D1 is the fallback when the selector is unset, the rollback target, and the store for shortlist sync (see [public-read backend](docs/architecture/public-read-backend.md))
- MapLibre GL JS with OneMap Default (light theme) and Night (dark theme) raster tiles
- Shadcn-style card and list primitives for block results and shortlist comparison
- Recharts for block-level trend charts
- Node.js 24 + Vite+ (`vp`) for package management, scripts, and CI

## Kiro workflow and repository docs

This repo uses Kiro steering, specs, and skills. The canonical project intelligence lives in `.kiro/`:

- [`.kiro/steering/`](.kiro/steering/) — persistent product, architecture, and review rules (always loaded by Kiro)
- [`.kiro/specs/`](.kiro/specs/) — feature and bugfix specifications following the Design → Requirements → Tasks workflow
- [`.kiro/skills/`](.kiro/skills/) — reusable agent skill packs (shadcn, React patterns, view transitions)
- [`.kiro/settings/mcp.json`](.kiro/settings/mcp.json) — workspace MCP server configuration

Top-level Markdown keeps one canonical instruction source ([`AGENTS.md`](AGENTS.md)) and optional model-specific entrypoints ([`CLAUDE.md`](CLAUDE.md), [`GEMINI.md`](GEMINI.md)) that redirect to the same Kiro guidance.

## Screenshots

| Overview                                      | Filtered by town                                      |
| --------------------------------------------- | ----------------------------------------------------- |
| ![Overview](docs/screenshots/01-overview.png) | ![Filter panel](docs/screenshots/02-filter-panel.png) |

| Mobile view                               | Results list                                     |
| ----------------------------------------- | ------------------------------------------------ |
| ![Mobile](docs/screenshots/03-mobile.png) | ![Results](docs/screenshots/04-results-pane.png) |

| Block detail                                          | Shortlist                                   |
| ----------------------------------------------------- | ------------------------------------------- |
| ![Block detail](docs/screenshots/05-block-detail.png) | ![Shortlist](docs/screenshots/06-saved.png) |

## User guide

A full user guide is available in [docs/guide/user-guide.md](docs/guide/user-guide.md). The same content is rendered in-app via the help button (?) in the navigation bar.

## What it does

- Visualizes resale blocks as address points on a Singapore map
- Filters by town, flat type, flat model, budget, floor area, lease year, date window, and MRT distance
- Shows block-level median pricing, the latest 20 transactions, and selectable 2Y/5Y/10Y/all-history trends
- Uses one MRT overlay switch for stations and exits, plus selection-scoped nearby school markers
- Price heatmap mode colors the map by median $/sqm for at-a-glance comparisons
- Budget match badges highlight blocks within your target range
- Block detail drawer shows lease remaining, floor area range, transaction history, and a trend chart
- Stores a browser-local shortlist with per-block notes and target prices
- Reads all live data through same-origin Worker API routes (Neon in production, Cloudflare D1 as the fallback); the frontend never touches data.gov.sg or OneMap at runtime

## Official data sources

- [Resale Flat Prices collection 189](<https://data.gov.sg/datasets?agencies=Housing+%26+Development+Board+(HDB)&resultId=189>)
- [HDB Property Information](https://data.gov.sg/datasets/d_17f5382f26140b1fdae0ba2ef6239d2f/view)
- [LTA MRT Station Exit (GEOJSON)](https://data.gov.sg/datasets/d_b39d3a0871985372d7e1637193335da5/view)
- [MOE School Directory](https://data.gov.sg/datasets/d_688b934f82c1059ed0a6993d2a829089/view)
- [NEA Hawker Centre Directory](https://data.gov.sg/datasets/d_4a086da0a5553be1d89383cd90d07ecd/view)
- [SFA Licensed Supermarkets](https://data.gov.sg/datasets/d_11edd0117280c5776651d7891114c88c/view)
- [NParks Parks and Nature Reserves](https://data.gov.sg/datasets/d_0542d48f0991541706b58059381a6eca/view)
- [data.gov.sg API docs](https://guide.data.gov.sg/developer-guide/api-overview)
- [OneMap basemap docs](https://www.onemap.gov.sg/docs/maps/)

## Local development

Install dependencies:

```bash
vp install
```

There are three local data modes. Mixing them up is the usual cause of empty maps and `/api/*` 404s.

| Mode          | Command                                                       | Data                                                                                  | Use when                                       |
| ------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------- |
| UI-only       | `vp dev`                                                      | No API. `/api/*` 404s.                                                                | Component / CSS / in-app `/docs` work          |
| E2E / preview | `vp run setup:fixtures` then `vp run build` then `vp preview` | JSON from `tests/fixtures/public-data/` copied into `public/api/` (no `.json` suffix) | Playwright, or a production-like UI without D1 |
| Full stack    | `vp run db:migrate:local` then `vp run dev:functions`         | Wrangler local D1 emulator                                                            | Worker, D1, or live `/api/*` work              |

`vp dev` serves the SPA on `http://localhost:5173`. Docs under `/docs` work here because they are bundled markdown, not D1.

`vp run setup:fixtures` is **not** a D1 seed. It stages fixture JSON for `vite preview` / Playwright. Those files are git-ignored (`public/api/`), so a deploy built from a clean checkout does not contain them. Static assets are served before the Worker, so a deployed copy would replace the `/api/*` routes: `build:deploy` (the build `wrangler deploy` runs) fails while `public/api/` exists. Remove it with `rm -rf public/api` before deploying from a machine that ran the E2E setup.

`vp run db:migrate:local` creates schema only. The emulator starts empty — there is no JSON→D1 importer in this repo. `wrangler d1 execute hdb-resale --local --file=<sql>` can load SQL you supply; `tests/fixtures/public-data/` is JSON, not that SQL. `vp run sync-data` always writes **remote** D1 via the Cloudflare HTTP API and does not fill the local emulator.

```bash
vp run db:migrate:local     # one-time: create the local D1 schema
vp run dev:functions        # builds, then runs `wrangler dev` against local D1
```

`dev:functions` pins `PUBLIC_DATA_BACKEND` to `d1`, so it uses the local emulator and needs no Neon connection even though the deployed configuration reads from Neon (see [public-read backend](docs/architecture/public-read-backend.md#local-development)).

### Manual remote D1 refresh

Nightly `refresh-data.yml` is gone (data.gov.sg rate limits and upcoming D1 rate enforcement). The D1 dataset stays at the last successful sync until a maintainer runs:

```bash
vp run sync-data
```

That needs `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_D1_DATABASE_ID`; the upstream credentials listed under Environment are optional. It truncates and rebuilds generated tables, upserts geocode and walking-time caches, and writes a new manifest. It refreshes D1 only: while Neon is selected, what the site serves does not change. Run one `sync-data` at a time. It marks the stored manifest as unfinished while it runs and clears the mark with the final manifest write, so an aborted run must be re-run to completion (see [the publication window](docs/architecture/public-read-backend.md#the-d1-publication-window)). The header reads it as follows:

- **Built** is `manifest.generatedAt`, the time of the sync run.
- **Synced** is `manifest.sources.lastUpdatedAt`, the last-updated time that data.gov.sg reports for the resale collection.
- **Data through** is `manifest.dataWindow.maxMonth`, the latest transaction month in the data.

## Scripts

```bash
vp install             # clean install from the lockfile (what CI runs)
vp dev                 # Vite dev server (UI-only)
vp run dev:functions   # build + Wrangler dev (UI + /api/* + local D1)
vp run check:boundaries # script/runtime import boundary check
vp run build           # production build (no D1 dependency)
vp run build:full      # build + remote D1 sync (maintainers only)
vp preview             # vite preview of the built bundle
vp run format          # write formatting fixes
vp run format:check    # check formatting only
vp run typecheck
vp run lint
vp run test
vp run test:listing-check  # targeted: listing verdict, confidence, caveats, evidence + Check panel
vp run test:comparables    # targeted: comparable engine, time-adjustment, transaction analysis
vp run test:buyer-workflow # targeted: shortlist + buyer-first homepage flows
vp run test:browser        # Vitest Browser Mode — real-browser component/integration tests
vp run test:browser:watch  # Browser Mode in watch mode (opens Chromium)
vp run test:e2e
vp run check               # full quality gate: format check + lint + typecheck + unit tests + build
vp run check:pr            # pre-PR gate: everything in `check` plus the Playwright E2E suite
vp run sync-data           # remote D1 sync (requires CF credentials)
vp run db:migrate:local
vp run db:migrate:remote
```

The targeted `test:*` scripts reuse the existing Vitest config and filter by
filename — they are fast feedback loops for buyer-critical listing-check and
comparable-engine work. Run `vp run check:pr` once before opening a pull
request; it is a plain package script with no Kiro-specific behaviour. Base CI
runs `vp install` followed by `vp run check`, so the local gate matches the
per-PR CI checks exactly (plus the Playwright suite).

The repo has three testing tiers:

- **`vp run test`** — fast Vitest unit/component tests running in jsdom (no real browser).
- **`vp run test:browser`** — Vitest Browser Mode tests running in a real Chromium browser via Playwright. Use for component/integration behavior that benefits from real browser APIs.
- **`vp run test:e2e`** — Playwright end-to-end tests covering full user flows across multiple pages.

Browser Mode tests live in `tests/browser/` and are excluded from the default
`vp run test` run. They are not part of the `vp run check` quality gate —
run them explicitly or via CI.

## Build and runtime guardrails

- `vp run check:boundaries` validates that any Node-executed code in `scripts/` stays isolated from runtime `src/` modules and does not use runtime-only aliases like `@/` and `@shared/`.
- `vp run build` is the default production build (`check:boundaries` + typecheck + compile + bundle budget check). It has no dependency on D1 — the static UI bundle is rebuilt from source only.
- `vp run build:full` is the live-refresh path for maintainers intentionally pulling fresh upstream data (`check:boundaries` + `sync-data` + typecheck + compile + bundle budget check).

## Data pipeline

`scripts/sync-data.ts` does the following:

1. Reads the HDB resale collection metadata from data.gov.sg.
2. Downloads CSV and GEOJSON source files for resale prices, properties, MRT stations, schools, hawker centres, supermarkets, and parks through the official dataset download API.
3. Validates raw rows with `zod`.
4. Normalizes addresses, prices, lease values, and monthly aggregates.
5. Loads existing geocodes from the `geocode_cache` D1 table; only addresses missing a cached row are sent to OneMap. New rows are upserted back to D1 in batches of 250.
6. Same one-time pattern for OneMap walking-time routes via the `walking_time_cache` table.
7. Computes block-level summaries, address details, comparisons, and town × flat-type trend aggregates.
8. Writes generated artifacts back to D1 (`manifest`, `blocks`, `block_details`, `comparisons`, `town_flat_type_trends`, `mrt_geojson`, `transactions`).

The Worker routes requests to the handlers under `functions/api/*`, which read
those tables through the public-read boundary: from Neon in production, from D1
when `PUBLIC_DATA_BACKEND` is `d1` or unset. `sync-data` writes D1 only; the
separate manual publisher (`vp run sync-data:neon`) writes the Neon tables on
the isolated benchmark branch only. Request contracts (including search, suggest,
comparable transactions, and shortlist sync) live in
[docs/architecture/artifact-contracts.md](docs/architecture/artifact-contracts.md).
The forward-only schema is the ordered set of files in `migrations/*.sql`;
later migrations add normalized transactions, search indexes, shortlist
storage, and per-flat-type cohort metadata to the initial schema.

## Environment

```bash
# Build-time / sync-data
DATA_GOV_API_KEY=...
ONEMAP_EMAIL=...
ONEMAP_PASSWORD=...
ONEMAP_TOKEN=...
GEOCODE_CONCURRENCY=10

# Cloudflare D1 (sync-data writes via the HTTP API)
CLOUDFLARE_ACCOUNT_ID=...
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_D1_DATABASE_ID=...
```

The three Cloudflare variables are required for `vp run sync-data`; everything else above is optional:

- `DATA_GOV_API_KEY` is recommended for production refresh jobs. Without it the sync still runs, but at the much lower anonymous data.gov.sg rate limits.
- `ONEMAP_TOKEN`, or `ONEMAP_EMAIL` with `ONEMAP_PASSWORD`, authenticates OneMap, which needs it for Search (geocoding) and for walking routes. Without one of them an address missing from `geocode_cache` is not geocoded, and the sync logs a warning and uses straight-line walking-time estimates for every pair. The Search and token requests are only ever made to OneMap's official endpoints, whatever `ONEMAP_SEARCH_ENDPOINT` or `ONEMAP_TOKEN_ENDPOINT` say.
- `GEOCODE_CONCURRENCY` only tunes how many geocoding requests run at once.

## Deployment

- **Application deploy**: Cloudflare Workers Builds deploys from the connected Git repository (`wrangler.jsonc` declares the D1 binding `DB` and runs `pnpm build:deploy` via the `build.command`). GitHub Actions does not run `wrangler deploy`. PR previews share the production D1 binding — there is no per-PR sync.
- **CI** (`.github/workflows/ci.yml`): `vp install` then `vp run check` (format check, typed lint, typecheck, unit/integration tests, production build) on every PR. E2E smoke (`.github/workflows/e2e.yml`) runs separately when UI-affecting paths change, staging fixtures to `public/api/` for preview only. No data artifact caching — runtime reads come from the database (Neon in production, D1 as the fallback).
- **Data refresh**: disabled. The nightly `refresh-data.yml` workflow was removed because data.gov.sg rate-limited the sync and Cloudflare has announced strict D1 rate enforcement. The dataset in D1 is frozen at its last successful sync; `vp run sync-data` can still be run manually against remote D1 if a one-off refresh is ever needed. The manual Neon publisher (`vp run sync-data:neon`, `.github/workflows/refresh-neon.yml`) is `workflow_dispatch`-only and pinned to the isolated Neon benchmark branch; nothing schedules it and it does not change what the site serves (see [docs/neon-monthly-refresh-policy.md](docs/neon-monthly-refresh-policy.md)).

## Notes

- This is not a prediction product.
- Coordinates are resolved during the build-time sync and persisted in D1; the browser never geocodes.
- OneMap attribution must remain visible when the map is rendered, and so must the data.gov.sg credit with its link to the Singapore Open Data Licence v1.0 (both are `src/components/DataAttribution.tsx`, pinned by `tests/components/DataAttribution.test.tsx`). The licence notice for each dataset is the guide page `src/features/docs/content/data-sources.md`; add a dataset there when the sync starts using one (`tests/unit/data-sources-doc.test.ts` fails if a sync dataset is missing).

## Troubleshooting

### `vp run build` fails on the boundary check

Run `vp run check:boundaries` to see script/runtime import violations. Common fix: move shared utilities to `shared/` and import from there instead of `src/`.

### `/api/*` returns 404 locally

You are running `vp dev` (Vite only). Switch to `vp run dev:functions` to build
and start `wrangler dev` with the D1 binding, or run the unit tests against
fixtures instead.

### Full-stack map or results are empty

`vp run db:migrate:local` only applies `migrations/*.sql`. Local D1 has no
blocks until you import SQL yourself. For UI with sample data, use
`vp run setup:fixtures` + `vp preview` (static `/api` files) rather than
expecting the JSON fixtures to appear in Wrangler D1.

### `vp` vs `pnpm`

Package scripts are defined in `package.json` and work with either
`vp run <script>` or `pnpm run <script>`. Docs and CI use `vp` (`vp install`,
`vp run check`, `vp run check:pr`). `vp run check:pr` is the pre-PR gate.
