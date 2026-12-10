# Tasks: POI Source Integration

> Execution checklist. A ticked box is merged work; everything else is not started. Each phase is one small pull request (two where noted), independently verifiable, in dependency order. SQL verifiers run in CI on an in-process PostgreSQL with PostGIS (PGlite); "disposable branch" means a throwaway copy-on-write Neon branch, needed only where a task says it needs the real corpus. No phase runs against production, deploys a Worker or flips `NEON_SPATIAL_ENABLED`. Requirement ids refer to `requirements.md`; design sections to `design.md`.

## Phase 0 - Owner decisions and samples (no code)

- [ ] **T0.1** Record the owner's answers to OD2 to OD8 (`design.md`, "Decisions") with date and rationale, as a "Decision" column in the open-decisions table. OD3 names the writer role.
  -> Every decision has an answer or an explicit "deferred"; phases that depend on a deferred decision stay unstarted. (R1.3, R9.3)
- [ ] **T0.2** If OD2 is yes: take a one-off Singapore bounding-box extract of Overture Places on a developer machine with tooling that is not a repo dependency, and report the descriptive counts: records per relevant category, share with a name, share with confidence above stated cut-offs, overlap with the NEA, NParks and MOE records by postal code or distance. No accuracy figure.
  -> The Overture items in the "Not verified" list of PR #428 are closed; the acceptance criteria OD2 asked for are stated, not assumed. (R12.1)
- [x] **T0.3** ~~If OD1 is B or C: obtain an OSM extract~~ Not needed: OD1 was decided on 2026-10-10 as option A, OpenStreetMap is not used.
  -> Nothing is left to do for OpenStreetMap. (R1.3)
- [ ] **T0.4** Ask LTA about the DataMall static layers if OD5 is yes; record the answer.
  -> The Train Station layer is either admitted as an `lta`-group source or listed as unavailable.

## Phase 1 - Registry, publication and observation schema

- [x] **T1.1** Add `sql/neon/002_poi_provenance.sql`: `poi_source`, `poi_publication` (with the one-accepted-per-source partial index), `poi_observation` (generated `location`, `loc_svy21` and `footprint_svy21`), `poi_match`, `poi_entity`, `poi_entity_member`, `poi_entity_alias`, `poi_rule_set`, with a preflight that mirrors `001`'s (the nine tables and migration 001's two, the runtime role, PostGIS installed, `pg_trgm` available, EPSG:3414 known, no earlier version), one transaction, and no grant to anyone. It names no writer role: the tables belong to the role that runs the file, and the writer's DML grant waits for OD3.
  -> In CI (`tests/unit/poi-schema.test.ts`) it applies atomically on the fixture database with migration 001; the nine publisher-scanned tables are byte-identical afterwards (schema, rows and row versions); `NeonPlanningStore.inspectSchema()` still accepts them. (R9.1, R9.2)
- [x] **T1.2** Add `sql/neon/verify_poi_schema.sql`. Unlike `verify_nearby_spatial_sql.sql` it runs in a **writable** transaction that always ends in `ROLLBACK`, in CI or on a disposable branch, never on a serving branch, and refuses to run in a read-only one: a read-only transaction rejects every insert with SQLSTATE `25006` before any constraint is evaluated, so the probes would prove nothing. Each probe runs one invalid statement inside a subtransaction and asserts the SQLSTATE and the constraint it must fail with: `23505` for a second accepted publication of a source, `23514` for `lng` out of range, for `admission = excluded` without a code and for `obs_a >= obs_b`, and the others listed in the file. A probe that succeeds, or fails with any other SQLSTATE or constraint, fails the verifier. It also checks that `loc_svy21` equals a direct `ST_Transform`.
  -> Every invalid insert is rejected by its own constraint; a mutant schema without one of the constraints fails the verifier; the script ends in `ROLLBACK` and leaves no row. (R3.3, R4.1, R14.2)
- [x] **T1.3** Add the typed row shapes and Zod schemas in `shared/poi/types.ts` and `scripts/lib/poi-schemas.ts` with a parity test that fails when one changes without the other (steering requires the pair to move together).
  -> `vp run typecheck` and the parity test pass; the test also holds both to the columns and CHECK lists of the migration. (R9.2)
- [x] **T1.4** Document the new tables in `docs/architecture/postgis-nearby.md` ("Derived spatial model and ownership") and say that `poi_locations` stays the MRT surface until Phase 11.
  -> The release gates paragraph lists the new verifiers.

## Phase 2 - Coordinate-system contract

- [x] **T2.1** Add `shared/poi/region.ts` (admission box: same longitude and southern bounds as the request box in `shared/nearby-places.ts`, a lower northern bound, see design section 3) and `shared/poi/crs.ts` (swap detector, range checks, SVY21 attribute comparison returning the metres and a swapped flag, tolerance constants).
  -> Unit tests cover the adversarial cases of R4.5 on the TypeScript side, including official-record vectors (NEA 119477, NParks 120001) and the swapped NEA 119460 attribute pair, and hold the TypeScript projection to `ST_Transform` within 1 mm. (R4.3, R4.4, R4.5)
- [x] **T2.2** Add `sql/neon/verify_poi_crs.sql`: the PostGIS side of the R4.5 cases, including the mutants (`ST_SetSRID(..., 3414)`, `ST_DWithin` and DBSCAN on 4326 with metre values, mixed SRIDs) that must fail, the 1 mm round-trip check, and the checks of the `poi_assert_svy21` helper (the helper itself is created by migration 002, because the verifier is read-only).
  -> In CI (`tests/unit/poi-crs.test.ts`) every case passes, and the verifier refuses a migration whose guard or stored SVY21 column is broken. (R4.1, R4.2, R14.2)
- [x] **T2.3** Add a lint test that greps production SQL, that is the numbered migrations `sql/neon/[0-9]*.sql`, the publication steps `sql/neon/publish_*.sql` and `shared/poi/`, for `ST_SetSRID(` with any SRID other than 4326 and for planar functions applied to columns not typed `3414`. The `sql/neon/verify_*.sql` verifiers are not scanned by it: T2.2 requires `verify_poi_crs.sql` to contain exactly these mutants (the other verifiers are still scanned by `tests/unit/crs-contract.test.ts`).
  -> The test fails on a seeded violation in a migration, passes on the tree with `verify_poi_crs.sql` present, and fails if a file under `sql/neon/` is not a numbered migration, a `publish_*.sql` step or a `verify_*.sql` verifier. (R4.1)

## Phase 3 - Name normalisation

- [ ] **T3.1** Add `shared/poi/lexicon.ts` (versioned: stop words, subtype lexicons, abbreviation maps, level patterns, station-code pattern) and `shared/poi/normalize.ts` implementing design section 7.
  -> Table-driven tests built from real source strings (code labels, `Queen Street Blk 270 (Albert Centre)`, `ST. MARGARET'S SCHOOL (SECONDARY)`, `SENG KANG`, `PK`/`PG`/`OS`/`FC`, `<Null>`, trailing spaces) pass; level and subtype words are never dropped; the function is pure. (R6.1, R6.2, R6.4, R6.5)
- [ ] **T3.2** Add the name-channel function (`EXACT`, `ALIAS`, `NEAR_SPELL`, `NEAR_EXT`, `NEAR_SUBTYPE`, `DIFF`, `NA`).
  -> Tests include pairs that a trigram rule would get wrong (Zhenghua/Zhonghua, Chua/Yio Chu Kang, Yishun/Yishun Town) and assert they are not `EXACT` or `ALIAS`. (R6.3)

## Phase 4 - Candidate generation

- [x] **T4.1** Add the parameterised candidate query (DBSCAN partition with `minpoints = 1`, then `ST_DWithin` in SVY21, per-kind radii from one constants file) and the register blocking by postal code and name token.
  -> The group-size guard stops a run on an oversized group and reports it. The statement is `POI_CANDIDATE_SQL` in `shared/poi/candidates.ts`; the radii and the cap come from `shared/poi/constants.ts`; a test holds its output on a synthetic fixture to pairs derived by hand. (R5.1, R5.2, R5.4)
- [x] **T4.2** Add `sql/neon/verify_poi_candidates.sql`: brute-force oracle, equality of pair sets for every kind, identical pair digests under at least six input orders, and the degrees-as-metres and `minpoints > 1` mutants that must fail.
  -> In CI (`tests/unit/poi-candidates.test.ts`) on a synthetic fixture the generator equals the oracle with 0 missing and 0 extra, and the verifier refuses the statement with one rule broken. It has not run on real observations: none is loaded before Phase 6. (R5.3)

## Phase 5 - Decision engine, identifiers, entities (pure TypeScript)

- [ ] **T5.1** Add `shared/poi/decide.ts`: pair features in, class and rule ids out, implementing the tiers, exclusivity and the rule table of design section 8, plus the intra-source policy and the two collapse forms; `rule_set_version` is the SHA-256 of one canonical document that holds every input able to change an output: the rule table, the band thresholds, the candidate radii and group cap, the lexicon and alias dictionaries, and the independence groups and anchor ranks.
  -> One test per rule id on constructed feature rows; a totality test over every combination of `key`, name channel, `geo` and `life` that requires exactly one class, with named cases for the coordinate-free pairs (`key = EQ`, name `DIFF`, `geo = NA` is `ambiguous`; `key = NA`, name `DIFF`, `geo = NA` is `rejected`); one test per input class showing that changing only a threshold, a radius, a lexicon entry, an alias or an independence group changes `rule_set_version`; precedence tests (first match wins); tests that an `EXACT` partner dominates `NEAR_*` competitors and that equal-strength competitors are `ambiguous`; a test that shuffling candidate order never changes any class. (R7.1, R7.2, R7.3, R7.4, R7.5)
- [ ] **T5.2** Add `shared/poi/ids.ts` (record, observation and entity ids, alias rows, digest) and `shared/poi/entities.ts` (conflict-checked entity construction, anchor, class, scope, position, caveats).
  -> The same record in two publications has one record id and two observation ids, and the entity id does not change; A–B and B–C `rule-supported` with A–C `ambiguous` never yields one entity, and the result is the same under every input order; both sides of an `ambiguous` pair are `ambiguous`, not `unmatched`, also when each is a single observation; the 100-shuffle property test yields one digest; a lower-ranked observation joining leaves ids unchanged; a higher-ranked one produces an alias row; hand-computed hash vectors are asserted. (R8.1, R8.2, R8.3, R8.4, R7.6)
- [ ] **T5.3** Add the feature-row builder that turns SQL candidate rows into decider inputs (no coordinates cross the boundary).
  -> A test asserts the decider module imports no database, `fetch` or geometry code.
- [ ] **T5.4** Add the independence (copy) audit to the resolution runner: per pair of admitted sources in different groups, the share of mutual pairs whose points coincide within 0.5 m with equal names (the label-free copy signal of design section 2). The runner writes the report for every run, and promotion of a run that resolved two groups against each other is refused when its report is missing. This is here, before Phase 7 resolves the first two sources, so that no multi-source promotion happens without it.
  -> The report is a table for the owner in the pull request text; tests assert that it never changes a class or writes to `poi_match`, and that promotion without a report fails. (R1.6)

## Phase 6 - First adapter: NEA hawker centres, end to end (two PRs)

- [ ] **T6.1** Adapter without a database: `scripts/poi/adapters/nea-hawker.ts` (fetch via the existing paced helpers, Zod parse, allow-list, status gate, SVY21 attribute check, key `OBJECTID`), a publication writer that emits SQL, and the validation report (H1 to H9).
  -> Tests on a small typed fixture cut from the real file shape: the gate admits exactly `Existing`, `Existing (new)` and `Existing (replacement)` and excludes `Under Construction`, `Interim Centre` and an unknown value that starts with `Existing` (for example `Existing (closed)`); the swapped-pair row is flagged and the geometry used; a mutated file (duplicate key, swapped coordinates, more than 10 % attribute mismatches) is rejected whole. (R2.2, R2.3, R3.1, R3.2, R4.3, R11.1)
- [ ] **T6.2** Load, quarantine and promote on a disposable branch: `sql/neon/verify_poi_quarantine.sql` proves a failing publication changes nothing served and that promotion supersedes atomically; the runner builds singleton entities and the `poi_serving_v1` and `poi_serving_generation_v1` views.
  -> The view returns the included NEA records (all but those the status gate excludes) and nothing from a quarantined publication; no nearby route change yet. (R2.1, R2.4, R9.2)

## Phase 7 - MRT: second source for stations, code labels, exits

- [ ] **T7.1** URA adapter (`scripts/poi/adapters/ura-rail-stations.ts`): outlines transformed to `footprint_svy21`, null and `<Null>` names to `NA`, footprint-sibling collapse, `lifecycle = unknown`.
  -> Tests: 257 outlines in, 9 unnamed, the Dhoby Ghaut siblings collapse to one logical candidate. (R11.5)
- [ ] **T7.2** LTA observations as publications (`lta-mrt-exit-geojson`) from the same file `sync-data` already fetches: one exit observation per `OBJECTID`, one station observation per `STATION_NA` label with `derived-centroid`, code-label flags, registry aliases (`R-COLLAPSE-REGISTRY`), and the LTA code registry as a reviewed alias dictionary. The MRT trigger and `poi_locations` are untouched.
  -> Unit tests classify the seven code labels as design section 7 describes for the admitted sources (two through the registry rule, five through the spatial-only rule); exit collisions are flagged `KEY_COLLISION`, never merged. (R6.4, R8.1)
- [ ] **T7.3** Resolve `mrt_station` and `mrt_exit` (membership against outlines, `parent_entity_id`) on a disposable branch and compare the station entities with the stations currently in `poi_locations`.
  -> Every existing station has an entity; any difference is listed, not hidden; the T5.4 report for the LTA and URA groups is in the pull request, and promotion was refused without it.

## Phase 8 - Nearby API exposure behind a flag

- [ ] **T8.0** Add a numbered `sql/neon/00N_poi_serving_grant.sql` that grants the runtime role `SELECT` on `poi_serving_v1` and `poi_serving_generation_v1` and nothing else (Phase 1 grants it nothing, and a new view is not readable until granted), and extend the verifier with a check run as that role (`SET ROLE`).
  -> On a disposable branch the runtime role reads both views, and a `SELECT` on `poi_observation`, `poi_match` or `poi_entity` fails with SQLSTATE `42501`. Without this the flag-on path fails with a permission error. (R9.3)
- [ ] **T8.1** Extend `shared/nearby-places.ts` and `worker/nearby-spatial-query.ts` to read `poi_serving_v1` for the new kinds and to group exits by `parent_entity_id`; add `PoiResolution` to the response type and Zod schema together; decide the `types` surface (presets or the restated cache-key bound); read `poi_serving_generation_v1` in the same statement and make the cache label the pair (manifest hash, POI generation).
  -> Two answers computed from different POI generations under one manifest never share a cache label, and a promotion changes the label with no deployment (a cache test with a stubbed statement, and a check on a disposable branch that promotes between two requests). A recomputation that changes only resolution configuration (a threshold, an alias dictionary or an independence group), with every accepted publication unchanged, also changes the label, and its entities and active rule-set version become visible together (the same two tests, with the rule set changed instead of a publication; R2.4, R7.5). With the flag off, responses are byte-identical to today (golden test); with it on the block is present; `tests/unit/nearby-places*.test.ts` and the Worker gate test pass; `MAX_NEARBY_CACHE_KEYS` and its test are restated. (R10.1 to R10.4)
- [ ] **T8.2** Extend `sql/neon/verify_nearby_spatial_sql.sql` (or add a sibling) so the shipped query is still compared with a brute-force oracle including ambiguous entities and code-named exits.
  -> 0 mismatches on a disposable branch; the group-before-limit mutants still fail.

## Phase 9 - Interface and user documentation

- [ ] **T9.1** Show class, scope and caveats in the block-detail nearby list with the existing caveat-copy adapter pattern; add the attribution lines to the existing source-information surface.
  -> Component tests plus a Playwright check on the keyboard and mobile paths; no raw caveat codes reach the screen. (R13.1)
- [ ] **T9.2** Update `docs/guide/user-guide.md` (what "verified", "rule-supported", "ambiguous" and "single source" mean; that distances are straight-line) and the README data-source list (including the NParks and NEA/SFA dataset names).
  -> `docs-manifest` test passes; this is the P1 documentation requirement for a visible change. (R10.4, R14.3)

## Phase 10 - Remaining kinds, one PR each

- [ ] **T10.1** Parks: NParks points adapter with the versioned suffix class table and `PARK_CLASS_*` gates; the polygon layer as a geometry-quality input if sampled.
  -> Tests on NParks-shaped data: every class-excluded record is counted, none silently. (R11.2)
- [ ] **T10.2** Schools: MOE register adapter (allow-list, postal padding, shared-campus rows kept apart), joined to the frozen geocode cache with `position_method = geocoded-cache`.
  -> No personal-data column survives; `POSITION_GEOCODED_FROZEN` appears on every school entity. (R3.2, R3.4, R11.3)
- [ ] **T10.3** Optional land-mask guard from an admitted polygon source (URA Land Use after its metadata and licence are verified).
  -> Offshore and cross-border points that pass the admission box are rejected; documented otherwise as a limit of the box guard.
- [ ] **T10.4** Supermarkets: register adapter with the OD4 allow-list, legal-entity check, `NO_USABLE_ADDRESS` and the stale-source horizon.
  -> Natural-person licensees are never stored; the `0na` record is excluded with its code. (R11.4)
- [ ] **T10.5** Overture Places adapter, only if OD2 allows (OpenStreetMap is excluded by OD1 = A), with a licence class and attribution string per provider and Foursquare's notice kept.
  -> No share-alike row exists in any view; each provider's credit line is available from the registry. (R1.3, R13.1)

## Phase 11 - Move MRT onto publications (owner-approved migration)

- [ ] **T11.1** Replace the MRT trigger path with publications, keeping the fail-closed intent at the publication level, with a rollback script and a parity check against the pre-migration `poi_locations` rows.
  -> Applied first to a disposable branch; the verifier shows source and derived digests unchanged for an unchanged document and the same rejection of malformed ones. (R2.5)

## Phase 12 - Evaluation tooling and guard

- [ ] **T12.1** `scripts/poi/sample-pairs.ts`: the two seeded samples from design's "Labelling protocol". The first is stratified over the real candidate set. The second is for misses and does not use the generator: a brute-force frame per kind and source pair (cross-group pairs within twice the kind's `rb`, or sharing a postal code, or with a name channel other than `DIFF`), minus the generated candidates, plus a sample of `unmatched` observations to search for by hand. Output is lists to review, never a metric.
  -> The same seed yields the same lists; the second list contains no generated candidate pair; a seeded true pair that the generator is made to miss appears in the second frame; the script refuses to run without an explicit `rule_set_version`.
- [ ] **T12.2** `tests/unit/poi-fixture-guard.test.ts` and the approved-label loader.
  -> The test fails if a test imports `PROPOSED-*` or an approved file holds an `unapproved` entry. (R12.3)
- [ ] **T12.3** `scripts/poi/report-metrics.ts`: reads only approved labels, prints false-merge and miss rates with Wilson intervals per kind, source pair and rule id, with the label-set hash. A miss rate uses the second frame of T12.1; without approved labels for that frame it is printed as "within candidates only".
  -> The script exits non-zero if given a file whose status is not approved. (R12.1, R12.4)
- [x] **T12.4** ~~`scripts/poi/audit-independence.ts`~~ Moved to T5.4: the independence audit is part of the resolution runner and a promotion prerequisite, so it exists before the first multi-source resolution (Phase 7) instead of after it.

## Phase 13 - Steering and architecture documents

- [ ] **T13.1** Update `.kiro/steering/pipeline.md` (new tables and the build-time publisher), `docs/architecture/postgis-nearby.md` (follow-up status), `AGENTS.md` (move the spec to Completed when done) and `docs/architecture/artifact-contracts.md` if the nearby response is documented there.
  -> The documents match the code that shipped.

## Verification for every phase

- Focused tests first, then `vp run check`; phases touching the Worker or nearby route also run the focused nearby suites; phases with SQL run their verifier on a disposable branch and attach the output to the PR.
- No phase reads `public/data/`; fixtures come from `tests/fixtures/`.
- No accuracy figure appears in any PR description unless it was computed from approved labels by `report-metrics.ts`.
