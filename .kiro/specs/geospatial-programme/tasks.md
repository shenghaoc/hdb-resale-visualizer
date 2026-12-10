# Tasks: Geospatial Programme

> Roadmap in priority order, set by the owner on 2026-10-10: data freshness first,
> then the production gates for nearby search, then multi-source POI integration
> and the standalone Go experiment (in parallel), then benchmarks, planning
> hierarchy and address search. Each item names its pull request or spec, its
> acceptance check, its approvals and its main risk. `[x]` means merged or fully
> evidenced; `[~]` means open as a draft, blocked, or parked at an archive tag.

## Phase P0 — Data freshness (`serving-data-refresh`)

- [~] **TP0.1** Land the recovered publisher: core (#423). The benchmark harness stays
  in the recovery snapshot (`b804464`); #424 only points the nearby document at it.
  -> The gate result is in each PR's description. Approval: owner review and merge.
  Risk: 40k lines of unversioned work reviewed late.

- [~] **TP0.2** Spec and evidence (#422), including the schema-trigger trap, the
  cadence-versus-guard numbers and the Hyperdrive flip.
  -> Decided 2026-10-10: blue/green publication (decision 1) and a weekly cadence
  under the existing 1,000 guard (decision 2), the latter confirmed to fit the
  monthly transfer allowance (about 0.50 GB of 5 GB for the mirror-verified
  procedure). Still open: the COPY ceiling or split rule, cache-only coverage and
  the number of serving children (decisions 3 to 5 in that spec's `design.md`).

- [ ] **TP0.3** Target registry, server-side target assertion, plan-hash approval
  (Phase 2 of that spec).
  -> Unit tests for every refused target. Approval: none (offline).

- [ ] **TP0.4** Routine plan builder with derived pins (Phase 3), mirror digest
  proof, 24-month replay for guard and ceiling numbers, local executor rehearsal.
  -> Receipts for each executor mode on local PostgreSQL. Risk: the preparation
  scripts are one-shot research code and need real refactoring.

- [ ] **TP0.5** Rehearsal on one disposable Neon fork, promotion runbook, rollback
  drill (Phases 4 and 5).
  -> Measured wall time, WAL and storage. Approvals: fork and quota; each external
  step.

- [ ] **TP0.6** First refresh (Phase 6).
  -> Public manifest shows the new publication; previous child kept. Approval: the
  plan hash, the apply, the Hyperdrive origin change.

## Phase G — Production gates for nearby search (`nearby-search-production-gates`)

- [~] **TG.1** Rate limiting (#421).
  -> The gate result is in the PR description; the Free-plan Hyperdrive query budget
  is documented and unprotected (T4.2 in that spec).

- [~] **TG.2** Deployed-path verification on a disposable fork with a temporary
  Worker and Hyperdrive. The harness is no longer in
  #421; its last version is commit `c7b2f6b` in that PR's history.
  -> Equality with the shipped SQL for the recorded cases, cache and limiter paths
  observed, latency distribution. Decided 2026-10-15: no deployed-path run is made.

- [ ] **TG.3** Verify that the serving branch has migration 001. Nothing is applied
  here: under blue/green, `serving-data-refresh` applies the migration to the new,
  unserved child and then promotes that child (its runbook step 8, TP0.6 above),
  so after Phase P0 the live branch already has it. Re-running the migration on
  the live branch would replace its triggers and backfill the spatial tables in
  place, and is not done. If nearby search is wanted before TP0.6, the migration
  still goes to a new child that is then promoted.
  -> Read-only: PostGIS, the two triggers, the three functions and the derived
  tables are present on the promoted child, row counts match, and
  `sql/neon/verify_nearby_spatial_sql.sql` passes on a disposable fork of it.
  Approval: owner (the fork).

- [ ] **TG.4** Open `NEON_SPATIAL_ENABLED`. **Not authorised.** All three must hold
  first: TG.3 verified; a separately approved global cost control implemented
  and verified (`nearby-search-production-gates` R4.1; no such proposal exists,
  and the runtime statement counter was rejected); and a successful
  deployed-path verification (TG.2, which the owner decided on 2026-10-15 not to
  run). Until the owner changes those two decisions the flag stays `"false"`
  (R5.2).
  -> Approval: owner, only after all three.

## Phase 1 — Multi-source POI integration (`poi-source-integration`)

- [~] **T1.1** Source inventory, licence analysis and admission recommendation
  (#428, draft).
  -> Each licence read from its primary text; owner decisions OD1 to OD8. OD1 is
  decided (2026-10-10): OpenStreetMap is not used. Second sources are now proposed
  with their licences stated (URA rail outlines and Land Use under SODL, Overture
  Places under CDLA-Permissive-2.0, Apache-2.0 and CC0-1.0 per provider); only
  `mrt_station` has two sampled, licence-clear, anonymous sources. The label
  proposals are unapproved and stay in the closed #429 (commit `f6daac3`); no metric
  uses them before the owner approves them.
  Risk: licence obligations that conflict with storing derived rows.

- [~] **T1.2** CRS contract tests (the contract in `design.md` 1.4; the two haversine
  implementations disagree with the geodesic by up to +0.56% and −0.11%) (#427, draft).
  -> Static CI guard plus a read-only PostGIS verifier (swap, relabel,
  degrees-as-metres, SVY21 round trip); passes locally and on a Neon fork.

- [ ] **T1.3** Ingestion of admitted sources (build-time) with provenance columns;
  MRT preflight validation so one bad feature cannot block a publication.
  -> Deterministic IDs; unchanged public contract. Approval: source admission.

- [ ] **T1.4** Resolution pipeline: SVY21 blocking, DBSCAN as candidate generator
  only, name similarity, the five decision classes.
  -> Property tests for determinism and order independence.

- [ ] **T1.5** Ground truth: owner-approved labels only (proposal exists, marked
  unapproved).
  -> No precision or recall before approval (R7.1). Approval: owner labels.

## Phase 2 — Standalone Go nearby-search experiment

- [~] **T2.1** Experiment in a separate local workspace (in progress): pure
  functions with golden vectors from the TypeScript implementation, a PostGIS
  backend running the same SQL, an in-memory backend with an ellipsoidal inverse,
  equivalence tests, load tests, KNN disagreement.
  -> Mismatches classified by cause; every number reproducible. No repository, no
  deployment, not a dependency of the website.

- [ ] **T2.2** Decision record: does the experiment justify anything beyond a
  report?
  -> Owner decision.

## Phase 3 — Benchmarks on local PostgreSQL/PostGIS

- [~] **T3.1** Methodology and harness: synthetic datasets at 10k, 100k and 1M
  points, fixed seeds, p50/p95/p99, plans with buffers, hardware and version
  capture, noise detection (#426, closed: the harness is in that PR's head, commit
  `71f294d`; warm runs only, no cold run).
  -> One command regenerates the report. Risk: laptop numbers are not edge
  numbers; the report says so.

- [~] **T3.2** Exact versus KNN candidate strategy with its disagreement rate
  (measured in #426; the figures are in that PR's closing description); a grid
  strategy is not measured.
  -> Extends the 500-block KNN comparison recorded in the description of #425.

## Phase 4 — Planning hierarchy

- [ ] **T4.1** Verify what planning data exists for the current Master Plan
  (subzone-level data found so far is Master Plan 2019 and 2014; 2025 is
  available at planning-area and region level only), its licence and version.
  -> Version and attribution kept per row. Approval: source admission.

## Phase 5 — Address search

- [~] **T5.1** Trigram search with exact re-ranking; compare any KNN shortcut with
  the exact baseline and inspect plans. Measured on a synthetic corpus only: 10,000
  seeded, HDB-shaped addresses and generated queries, in in-process PostgreSQL
  (PGlite) with pg_trgm. `vp run experiment:address-search` regenerates the report;
  `tests/unit/address-search-experiment.test.ts` pins the method. The report is in
  the description of the pull request that adds them. Not measured: the published
  block list, queries users type, PostgreSQL on Neon.
  -> Disagreement reported; no change to the public contract without a spec.

## Phase D — Documentation reconciliation

- [ ] **TD.1** Fix the seventeen documentation discrepancies listed as items 1 to 17
  of the register in the description of #425, in one scoped pull request after #423
  merges (it edits the same files).
  -> Link and path check; a review against the code, line by line.

- [ ] **TD.2** Document the data-licence attribution once the licence is read (the
  app's credit names no licence and links none; register item 25 in the description
  of #425).
  -> `docs/guide/` updated in the same PR (R8.3).

## Phase Z — Case study

- [ ] **TZ.1** Technical case study: what was built, what was measured, what
  failed, what remains.
  -> Every figure traceable to a command or a source.
