---
inclusion: always
---

# Technology Stack And Constraints

## Core Stack

- **Runtime and package manager**: Node.js 24 or newer, Vite+ (`vp`) over pnpm, `pnpm-lock.yaml` as the lockfile. Do not add `bun.lock`, `yarn.lock`, or `package-lock.json`.
- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, shadcn-style components with Radix primitives, and Lucide icons.
- **Deployment runtime**: Cloudflare Worker declared in `wrangler.jsonc` (`worker/index.ts`) serving static assets from `dist` and routing API, SEO, sitemap, and OG image requests.
- **Runtime API modules**: `functions/api/*` and `functions/_lib/*` contain the route handlers and their helpers, reused by the Worker router. Public data routes read only through the `PublicData` boundary (`functions/_lib/public-data.ts`); the shortlist routes are Pages Functions-style handlers on D1.
- **Database**: Cloudflare D1 binding named `DB`. D1 always holds private shortlist state. For public reads it is the code fallback when `PUBLIC_DATA_BACKEND` is unset, and the rollback target.
- **Production public-read backend**: Neon Postgres through the `HDB_PUBLIC_NEON` Hyperdrive binding, chosen per request by `PUBLIC_DATA_BACKEND`. The committed `wrangler.jsonc` sets it to `neon`; the code falls back to `d1` when it is unset. See `docs/architecture/public-read-backend.md`.
- **Validation**: Zod schemas for external data, API payloads, localStorage, and test fixtures.
- **Mapping**: MapLibre GL JS with OneMap Default (light theme) and Night (dark theme) raster tiles and required attribution.
- **Charts**: Recharts is the current charting library. Keep chart-heavy UI lazy-loaded where practical.
- **Search**: Local/browser fuzzy search may use deterministic libraries such as Fuse.js. Server-side suggest/search endpoints must stay deterministic database-backed logic (the same results on D1 or Neon, held by `tests/unit/public-data-parity.test.ts`).
- **PWA**: `vite-plugin-pwa` generates the service worker.

## Runtime Architecture

- The browser reads application data from same-origin `/api/*` endpoints. It must not fetch upstream official datasets directly.
- Public data routes read through `PublicData` (`functions/_lib/public-data.ts`), implemented for D1 (`worker/public-data-d1.ts`, the fallback when the selector is unset) and for Neon (`worker/public-data-neon.ts`, when `PUBLIC_DATA_BACKEND=neon`, which the committed configuration selects); they never see `env`. The only runtime database write path for user data is opt-in shortlist sync under `functions/api/shortlist/*`, which always uses D1.
- `worker/index.ts` owns Worker routing, static asset fallback, API dispatch, SEO rewrites, sitemap, OG images, and background cleanup via `ctx.waitUntil`.
- `scripts/sync-data.ts` is the build-time ingestion entry point for D1. It fetches official datasets and OneMap data, normalizes artifacts, and writes D1 through the Cloudflare API. `scripts/sync-neon.ts` is the manual Neon publisher and reuses the same modules.
- Persistent geocode and walking-time caches live in D1 tables and are upserted by the sync pipeline. Browsers and runtime API handlers never geocode or compute new OneMap routes.

## Hard Constraints

1. **No hosted AI runtime APIs**: Follow `no-ai-runtime.md`. Do not call OpenAI, Anthropic, Gemini, Groq, Mistral, Together, Perplexity, hosted embedding APIs, hosted reranking APIs, or any hosted model API from `src/`, `functions/`, `worker/`, service workers, API routes, or client-side code.
2. **Runtime data source boundary**: No runtime `fetch()` to data.gov.sg, OneMap data APIs, LTA dataset APIs, or other upstream data sources from `src/`, `functions/`, or `worker/`. Upstream data ingestion belongs in the build-time scripts (`scripts/sync-data.ts` and the manual Neon publisher `scripts/sync-neon.ts`).
3. **D1 schema discipline**: Add new numbered migrations in `migrations/*.sql`. Do not retroactively edit existing migrations. Schema changes must update D1 helpers, shared types, Zod schemas, sync storage, and tests together.
4. **Script/runtime import boundary**: Node-executed scripts must not import from `src/` or use Vite-only aliases. Shared cross-runtime code belongs in `shared/`.
5. **Date API compatibility**: Use the standard `Date` and `Intl` APIs. Do not add Temporal globals, polyfills, or `ESNext.Temporal` library declarations while Node 24 is the runtime baseline.
6. **Privacy**: Browser-local storage is the default. Cloud shortlist sync uses anonymous high-entropy sync codes; store only hashes server-side and never introduce account or PII requirements without a product spec.

## Standard Scripts

- `vp dev`: start Vite on `localhost:5173` for UI-only iteration.
- `vp run dev:functions`: build and run `wrangler dev` for the Worker/API/D1 stack (pinned to `PUBLIC_DATA_BACKEND=d1`, so no Neon connection is needed).
- `vp run check:boundaries`: enforce script/runtime boundaries.
- `vp run typecheck`: TypeScript verification.
- `vp run lint`: typed Oxlint.
- `vp run test`: Vitest unit and integration tests with `NODE_OPTIONS=--no-experimental-webstorage`.
- `vp run test:e2e`: Playwright Chromium E2E against a production build and fixture API.
- `vp run build`: production build with boundary check, TypeScript build, Vite build, and bundle check.
- `vp run build:deploy`: Cloudflare deployment build path. It fails if `public/api/` exists (fixtures staged by `vp run setup:fixtures`), because static assets are served before the Worker.
- `vp run build:full`: maintainer-only path that includes remote data sync.
- `vp run db:migrate:local` / `vp run db:migrate:remote`: D1 migrations.
- `vp run sync-data`: official dataset refresh into remote D1. It requires the three `CLOUDFLARE_*` variables; the upstream credentials are optional. OneMap Search and routing need `ONEMAP_TOKEN` (or `ONEMAP_EMAIL` with `ONEMAP_PASSWORD`).
- `vp run sync-data:neon`: manual-only Neon refresh (`scripts/sync-neon.ts`, `.github/workflows/refresh-neon.yml`), pinned to the isolated benchmark branch; it needs a captured Neon usage receipt and is never scheduled.

## CI Reality

GitHub CI uses Node 24 and Vite+ with the pnpm lockfile. The base job runs
`vp install` followed by the package-defined full gate, `vp run check`.
Conditional jobs run the Playwright smoke suite and Vitest Browser Mode in
Chromium when UI-affecting paths change. Local validation should use the same
package scripts instead of inventing substitute commands.
