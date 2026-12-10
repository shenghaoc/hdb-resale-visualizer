# AI Agent Quickstart (Kiro Workflow)

Use this file as a **thin router**. Keep task execution focused; treat deeper process docs as references only when relevant.

## 🚀 Core Mandate: Read Steering First

Before executing any directive, agents MUST read the authoritative steering files to maintain the project's strict architectural boundaries:

- [**Product Vision**](.kiro/steering/product.md) — Map-first, deterministic facts only.
- [**Technical Constraints**](.kiro/steering/tech.md) — Cloudflare Worker with static assets, public reads from Neon (through Hyperdrive) or D1, Node 24 + Vite+, no runtime geocoding.
- [**Data Pipeline**](.kiro/steering/pipeline.md) — `scripts/sync-data.ts` writes D1; `functions/api/*` reads through the public-read boundary (Neon in production, D1 otherwise).
- [**Repository Structure**](.kiro/steering/structure.md) — Naming conventions and project layout.
- [**UI/UX Standards**](.kiro/steering/ui-standards.md) — Shadcn composition and high-density standards.
- [**Review Policy**](.kiro/steering/review.md) — Formal PR review workflow and severity framework.

## 🛡️ Workspace MCP Config

Workspace MCP configuration lives in [`.kiro/settings/mcp.json`](.kiro/settings/mcp.json).
Use it for repo-relevant tool integrations such as shadcn MCP, but keep generic external tooling and personal machine setup out of the committed repository configuration.

## 🧠 Skills

Reusable agent skill packs live in [`.kiro/skills/`](.kiro/skills/). Each skill has a `SKILL.md` with YAML frontmatter (name, description, allowed-tools) and supporting rule/reference files.

- **shadcn** — Component composition, styling, forms, and CLI workflow rules.
- **composition-patterns** — React compound-component and state-lifting patterns.
- **react-best-practices** — Performance, rendering, async, and caching rules.
- **react-view-transitions** — View Transitions API patterns for React SPAs.
- **web-design-guidelines** — Vercel Web Interface Guidelines compliance checker.

## 📈 Specs

Specs are located in `.kiro/specs/` and follow the Kiro **Design → Requirements → Tasks** workflow (feature specs) or **Bugfix → Design → Tasks** workflow (bugfix specs). Each spec directory contains a `design.md`, `requirements.md` (or `bugfix.md`), and `tasks.md`. Kiro-generated specs also include a `.config.kiro` metadata file.

The lists below follow the checkboxes in each spec's `tasks.md`. Every directory under `.kiro/specs/` is listed once.

**Active** (work in progress; `tasks.md` has unticked tasks):

- [**Serving Data Refresh**](.kiro/specs/serving-data-refresh/tasks.md) — Repeatable, reviewed refresh of the serving Neon data: plan hash approval, benchmark-only publisher target, schema-version-aware admission, copy-on-write promotion and rollback.
- [**Geospatial Programme**](.kiro/specs/geospatial-programme/tasks.md) — Standing coordinate-system, provenance, determinism and safety rules for all geospatial work; the coordinate-system decisions and the prioritised roadmap.
- [**POI Source Integration**](.kiro/specs/poi-source-integration/tasks.md) — Multi-source provenance, deterministic entity resolution with explicit uncertainty, an SVY21 coordinate contract and quarantine for the PostGIS nearby kinds (design only; no source is admitted). The source analysis is in the description of PR #428.
- [**Nearby Search Production Gates**](.kiro/specs/nearby-search-production-gates/tasks.md) — Both fail-closed limiters and one labelled PostGIS statement per miss; no counter, public activation needs global cost control, and the deployed Worker → Hyperdrive → PostGIS verification that must precede opening `NEON_SPATIAL_ENABLED`.

**Unticked tasks remain** (`tasks.md` has unticked tasks and records no current work; whether each spec is finished is not recorded):

- [**Buyer-First Homepage**](.kiro/specs/buyer-first-homepage/tasks.md) — First screen states the buyer purpose and leads with the buyer actions; the map stays available.
- [**Buyer Listing Price Check**](.kiro/specs/buyer-listing-price-check/tasks.md) — The Check tab: asking-price check against comparable resale transactions.
- [**Buyer Workflow E2E Tests**](.kiro/specs/buyer-workflow-e2e-tests/tasks.md) — Playwright coverage for the listing-price-check flow (test-only).
- [**Transaction-Level Comparable Engine v2**](.kiro/specs/transaction-level-comparable-engine-v2/tasks.md) — Normalized `transactions` table and the transaction-level comparable engine.
- [**Time-Adjusted Comparable Prices**](.kiro/specs/time-adjusted-comparable-prices/tasks.md) — Shared time-adjustment module and `?adjust=time` on comparable transactions.
- [**Analysis Performance and Lazy Loading**](.kiro/specs/analysis-performance-and-lazy-loading/tasks.md) — Measured baselines and lazy loading for analysis code; the conditional follow-up tasks are open.
- [**Audit Bugfixes 2026-07-04**](.kiro/specs/audit-bugfixes-2026-07-04/tasks.md) — Audit fixes; three deferred items are open.

**Completed** (every task is ticked or marked skipped):

- [**UX Docs, Accessibility, and Locale Coherence**](.kiro/specs/ux-docs-a11y-and-locale/tasks.md) — Localized Listing Check presentation, operable buyer controls, and truthful CI/docs contracts.
- [**Feature-First Refactor**](.kiro/specs/feature-first-refactor/tasks.md) — Incremental ownership migration across listing check, shortlist, map explorer, search profile, block detail, entities, and shared modules.
- [**Confidence & Caveats System**](.kiro/specs/confidence-and-caveats-system/tasks.md) — Unified evidence-based confidence scoring + machine-readable caveats.
- [**Comparable Evidence Table**](.kiro/specs/comparable-evidence-table/tasks.md) — High-density buyer evidence table for listing price check.
- [**Shortlist Offer Board**](.kiro/specs/shortlist-offer-board/tasks.md) — Buyer decision board with negotiation fields, decision workflow, and side-by-side comparison.
- [**Data Quality & Source Transparency**](.kiro/specs/data-quality-and-source-transparency/tasks.md) — Freshness, provenance, and caveat consistency across views.
- [**UX Evidence and Control Coherence**](.kiro/specs/ux-evidence-and-control-coherence/tasks.md) — Bugfix spec for evidence presentation and control coherence.
- [**Mobile Buyer Usability**](.kiro/specs/mobile-buyer-usability/tasks.md) — Phone-first listing-check entry and one-handed flow.
- [**In-App User Guide**](.kiro/specs/in-app-user-guide/tasks.md) — The `/docs` route: full-page user guide with navigation and search.
- [**CI Quality Gate Refinement**](.kiro/specs/ci-quality-gate-refinement/tasks.md) — CI gate after the buyer-listing work and the feature-first restructure.
- [**Repo Quality Scripts Refinement**](.kiro/specs/repo-quality-scripts-refinement/tasks.md) — Targeted Vitest scripts plus one package-defined pre-PR gate.
- [**UX Recovery and Filter State**](.kiro/specs/ux-recovery-and-filter-state/tasks.md) — Honest error recovery, normalized URL filters, controlled sorting, race-safe town comparison, and textual compact affordability status.
- [**Analyst's Workbench Design System**](.kiro/specs/analyst-workbench-design-system/tasks.md) — Opaque workbench UI, tokenized typography, responsive controls, and exact shortlist removal recovery.
- [**Platform Parity Extraction**](.kiro/specs/platform-parity-extraction/tasks.md) — Deterministic buyer/filter/search/profile logic moved to shared product core.
- [**Product Core Adapter Parity**](.kiro/specs/product-core-adapter-parity/tasks.md) — Focused adapter-vs-shared parity tests for future Swift/macOS mirroring.
- [**Global Search Typeahead**](.kiro/specs/search-typeahead/tasks.md) — Ranked suggest endpoint + combobox UI.
- [**Header & Map Control Fixes**](.kiro/specs/header-blocks-map-controls/tasks.md) — Pointer-events fix + UI polish.
- [**UI Redesign**](.kiro/specs/redesign-ui/tasks.md) — Location scope, visual grounding, amenity data.
- [**IME Composition Input**](.kiro/specs/ime-composition-input/tasks.md) — CJK input composition bugfix.

## ⚙️ Useful local commands

```bash
vp install             # Clean install from the lockfile (what CI runs)
vp dev                 # Start development server (localhost:5173)
vp run dev:functions   # Build and run the Worker/API against local D1
vp run sync-data       # Refresh remote D1 from official sources
vp run sync-data:neon  # Manual Neon refresh (isolated benchmark branch only; see docs/neon-monthly-refresh-policy.md)
vp run check:boundaries # Enforce script/runtime import boundaries
vp run format          # Write formatting fixes
vp run format:check    # Check formatting only
vp run typecheck       # Strict TypeScript verification
vp run lint            # Oxlint with type-aware rules
vp run test            # Run Vitest unit/integration tests
vp run test:listing-check  # Focused listing-check suite
vp run test:comparables    # Focused comparable-engine suite
vp run test:buyer-workflow # Focused shortlist/buyer flow suite
vp run test:browser    # Vitest Browser Mode in Chromium
vp run test:e2e        # Run Playwright end-to-end tests
vp run build           # Production build
vp run check           # Full quality gate: format check + lint + typecheck + tests + build
vp run check:pr        # Pre-PR gate: full check + Playwright E2E
```

The targeted `test:*` scripts reuse the existing Vitest config (filename
filters, no new runner) for fast feedback on buyer-critical listing-check and
comparable-engine work. `check:pr` is the single documented pre-PR command and
is a plain package script with no Kiro-specific behaviour. Base CI
(`.github/workflows/ci.yml`) runs `vp install` followed by `vp run check`; the
Playwright smoke subset runs in a separate workflow
(`.github/workflows/e2e.yml`) when UI-affecting paths change.

## 🏗️ Architectural Boundary

1. **Runtime API**: The frontend (`src/`) loads all data from same-origin `/api/*` routes. `worker/index.ts` routes to the handlers under `functions/api/*`. Public data routes read only through the public-read boundary (`PublicData` in `functions/_lib/public-data.ts`), implemented for D1 (`worker/public-data-d1.ts`, the code fallback when `PUBLIC_DATA_BACKEND` is unset, and the rollback target) and for Neon through Hyperdrive (`worker/public-data-neon.ts`), and selected per request by `PUBLIC_DATA_BACKEND`; the committed `wrangler.jsonc` sets it to `neon`, so production reads Neon. Shortlists always use the D1 binding. See `docs/architecture/public-read-backend.md`.
2. **Build-Time Ingestion**: `scripts/sync-data.ts` fetches data.gov.sg / OneMap and writes to D1. Geocoding and walking-time computation are one-time and persisted in `geocode_cache` / `walking_time_cache` D1 tables — they never re-run for an already-cached address or pair. `scripts/sync-neon.ts` (manual only) is the second build-time entry point: it reads the same sources and writes only the isolated Neon benchmark branch.
3. **Schema Migrations**: D1 schema lives in `migrations/*.sql`. Apply with `vp run db:migrate:remote` (prod) or `vp run db:migrate:local` (Wrangler emulator).
4. **Persistence**: User state is browser-local (`localStorage`) by default and works fully offline. The shortlist additionally supports **opt-in** cloud sync via an anonymous sync code (no account, no PII), persisted in the `shortlists` D1 table and written at runtime by `functions/api/shortlist/*`. This is the _only_ runtime D1 write path for user data. The one other runtime D1 write is the Worker's daily cron (`0 3 * * *`), which deletes shortlist rows not updated for 180 days. Every other D1 write stays build-time (`scripts/sync-data.ts`).
5. **Agent Context**: Agents MUST NOT read, glob, index, summarize, or load `public/data/` into context unless explicitly asked. Respect `.gitignore` by default. Use `tests/fixtures/public-data/` if data schema analysis is required.

## 🔍 Code Review Policy

This policy applies to **all review agents** (Claude, Gemini, Kiro, Codex). Platform-specific tooling is configured separately per agent (see below).

### Review Process

1. **Read ALL changed files** in full — never comment on a diff excerpt in isolation.
2. **Cross-reference existing automated reviews** — confirm which flagged issues are already fixed in the latest commit and which remain open. Acknowledge both explicitly.
3. **Trace semantic dependencies** — when a refactor splits or merges state, find every consumer of the old shape and verify each condition is correctly updated.
4. **Inspect CSS against the real DOM hierarchy** — descendant selectors require the target to be _inside_ the ancestor in JSX; a conditionally applied class needs a compound selector (`.a.b`), not a descendant one.
5. **Scan for dead code** — computed values, compat shims, or returned properties that no consumer uses.
6. **Audit edge cases** — independent-state combinations, keyboard interactions, mobile vs desktop branches, empty inputs, boundary values.

### What to Check

**Code quality & React correctness**

- Semantic bugs in derived/composed state (e.g. `!panelOpen` that should now be `!leftOpen && !rightOpen`)
- Missing or incorrect `useEffect` dependency arrays; unnecessary re-renders from unstable references
- `type` over `interface`; no `any`; named constants instead of magic values
- Dead backwards-compat code with no remaining consumers

**Performance** (hot paths run against 10 000+ block records)

- Per-iteration allocations: `new RegExp(...)`, `.trim().toUpperCase()`, inline object literals inside filter/search loops
- Short-circuit opportunities on empty query or empty filter set
- Memoisation gaps; unbounded caches without eviction
- MapLibre: source mutations that force full re-renders instead of `setFilter`/`setPaintProperty`

**Security**

- URL parameter payloads parsed without a size guard (client-side DoS)
- CSV export formula injection — sanitisation must target the start of the field; avoid the `m` flag to prevent over-sanitising multi-line cell values
- `dangerouslySetInnerHTML` or dynamic `href`/`src` from user input
- `localStorage` reads without Zod validation

**Test coverage**

- Non-trivial new logic without a Vitest unit test
- Missing edge-case tests: empty input, oversized payload, invalid data
- Module-level cache mutations without `resetFilteringCachesForTests()` in teardown
- Brittle E2E assertions on computed CSS values — prefer visible text, aria roles, `data-testid`

**Architecture** (hard constraints — any violation blocks merge)

- `fetch()` in `src/` or `functions/` targeting external domains (OneMap, data.gov.sg) — critical (those calls belong only in the build-time scripts under `scripts/`: `scripts/sync-data.ts` and the manual Neon publisher `scripts/sync-neon.ts`)
- Geocoding or MRT distance calculations in `src/` or `functions/` — critical (build-time only). Two reviewed runtime straight-line distance paths exist and are not violations: the browser near-me filter (`shared/product/filtering.ts`) and the gated PostGIS read behind `GET /api/nearby-places` (`worker/nearby-spatial-query.ts`)
- D1 schema changes in `migrations/*.sql` without matching updates to `scripts/lib/sync/store.ts`, `functions/_lib/d1.ts`, both public-read implementations (`worker/public-data-d1.ts`, `worker/public-data-neon.ts`) and their parity test, `shared/data-types.ts`, and `scripts/lib/schemas.ts`
- `scripts/lib/schemas.ts` changed without matching update to the corresponding TypeScript types in `shared/data-types.ts` (or vice versa)
- `bun.lock`, `yarn.lock`, or `package-lock.json` present — Node 24 + pnpm

### Output Format

The following structured format applies to the overall PR review summary comment, not individual inline line-level comments:

- **Overview** — one paragraph on the approach and whether it is sound.
- **Automated Review Status** — which bot-flagged issues are resolved vs. still open.
- **Issues Found** — severity (**Critical/High/Medium/Low**), `file:line`, before/after snippet (where applicable), impact, concrete fix.
- **Positives** — what the PR does well.
- **Summary** — two to three sentences on real bugs found, correctness, and overall quality.

### Do Not Approve PRs That

- Fetch data from external APIs (OneMap, data.gov.sg) at runtime — those calls belong only in the build-time scripts (`scripts/sync-data.ts`, `scripts/sync-neon.ts`)
- Bypass D1 by hand-editing static data files or hosting JSON elsewhere
- Modify `migrations/*.sql` files retroactively — add a new numbered migration instead
- Break existing deployment assumptions or map attribution requirements
- Include `bun.lock`, `yarn.lock`, or `package-lock.json` (Node 24 + pnpm project)

### Review priorities

P1 (must fix before merge):

- Missing or outdated user-facing documentation in `docs/guide/` for user-visible changes.

### Platform-Specific Review Tooling

- **Claude**: triggered via `@claude review` PR comment.
- **Kiro**: review hooks configured in `.kiro/`.
- **Gemini / Codex**: triggered via PR comments (`/gemini review`, `@codex review`).

## Cursor Cloud specific instructions

### Environment

- **Node.js 24** is required (`engines.node >= 24.15.0`). Cursor Cloud's VM bootstrap script installs it via nvm and sets it as the default.
- **Vite+** (`vp`) is the package manager and task runner. `pnpm-lock.yaml` is the lockfile.

### Local data dev

The app loads all data from Worker-routed `/api/*` handlers. Public reads come from Neon in production (`PUBLIC_DATA_BACKEND` is `neon` in `wrangler.jsonc`) and from Cloudflare D1 when the selector is `d1` or unset. For local development:

- **UI-only iteration**: `vp dev` (Vite on `localhost:5173`) — useful for component work that doesn't exercise live data.
- **Full stack with D1**: `vp run dev:functions` builds the app and runs `wrangler dev --var PUBLIC_DATA_BACKEND:d1` against the local D1 emulator, so it never needs a Neon connection even though production selects Neon (the Hyperdrive binding carries a local placeholder connection string; see `docs/architecture/public-read-backend.md`). `vp run db:migrate:local` creates the schema only: the repository has no importer from the JSON fixtures in `tests/fixtures/public-data/` into D1, so the emulator starts empty until you load SQL yourself (see `README.md`).
- **Production sync**: `vp run sync-data` writes directly to remote D1; requires `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_D1_DATABASE_ID` env vars. No workflow runs it; a maintainer runs it manually. It refreshes D1 only, so it does not change what production serves while Neon is selected.

### Running services

- `vp dev` starts Vite on `localhost:5173` for UI work.
- `vp run dev:functions` builds the app and starts `wrangler dev` with the D1 binding, pinned to `PUBLIC_DATA_BACKEND=d1`.
- Playwright E2E tests mock the `/api/*` handlers (see `tests/e2e/fixtures.ts`); they do not require a live D1 binding.
- Unit tests use `NODE_OPTIONS=--no-experimental-webstorage` (already wired into `vp run test`).

### Standard commands

All lint/test/build/typecheck commands are listed in the "Useful local commands" section above and in `README.md`. Playwright E2E tests use Chromium exclusively.
