# GitHub Copilot Instructions

Use `AGENTS.md` as the authoritative policy for this repository.

## Implementation rules

- Use Node.js 24 with Vite+ (`vp install`, `vp run ...`). pnpm is the underlying package manager and `pnpm-lock.yaml` is the only lockfile.
- Do not add backend mutation routes or server-side write paths. The opt-in shortlist sync under `functions/api/shortlist/*` is the only one.
- Keep data ingestion in the build-time scripts (`scripts/sync-data.ts`; `scripts/sync-neon.ts` is the manual Neon publisher).
- Frontend core data must come from the same-origin `/api/*` routes that the Cloudflare Worker serves (public reads from Neon in production, Cloudflare D1 as the fallback).
- Do not add runtime core-domain fetching from data.gov.sg or OneMap.
- Keep OneMap attribution visible whenever the map is rendered.
- This is not a price prediction product; do not add forecasting features.

## Completion checks

Run before submitting changes:

- `vp run check` (format check, lint, typecheck, unit tests, build)
- `vp run test:e2e` for UI-impacting changes.

If this file conflicts with `AGENTS.md`, follow `AGENTS.md`.
