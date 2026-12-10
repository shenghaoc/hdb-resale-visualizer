-- Constraint verifier for sql/neon/002_poi_provenance.sql (.kiro/specs/poi-source-integration, T1.2).
-- Run it in CI (tests/unit/poi-schema.test.ts, in-process PostgreSQL with PostGIS) or on a disposable Neon branch.
-- Never on a serving branch.
--
--   psql "$DISPOSABLE_BRANCH_URL" -v ON_ERROR_STOP=1 -f sql/neon/verify_poi_schema.sql
--
-- WRITABLE on purpose, and it always ends in ROLLBACK. A read-only transaction rejects every INSERT with SQLSTATE
-- 25006 before any constraint is evaluated, so read-only probes would prove nothing; the script refuses to run in
-- one. It inserts its own fixture rows, then one invalid row per probe inside a subtransaction, and requires each
-- probe to fail with the SQLSTATE and the constraint it names. A probe that is accepted, or that fails for any
-- other reason, fails the verifier. The final ROLLBACK removes everything, whatever the outcome.
BEGIN;

DO $verify$
DECLARE
  h constant text := repeat('0', 63);  -- ids below are h || one hex digit: 64 lowercase hex characters
  doc constant text := '{"fixture":"verify_poi_schema"}';
  rule_set constant text := encode(sha256(convert_to('{"fixture":"verify_poi_schema"}', 'UTF8')), 'hex');
  obs_columns constant text :=
    'observation_id, record_id, publication_id, source_id, kind, source_record_key, label_kind, lifecycle, '
    || 'lng, lat, position_method, admission, exclusion_code, licence_class';
  probe record;
  got_state text;
  got_constraint text;
  failures text[] := '{}';
  probes integer := 0;
  rows_before bigint;
  leaked bigint;
  runtime_privileges integer;
  definer_functions integer;
BEGIN
  IF current_setting('transaction_read_only') <> 'off' THEN
    RAISE EXCEPTION 'verify_poi_schema.sql needs a writable transaction: a read-only one rejects every probe with 25006 before any constraint runs, so nothing would be verified';
  END IF;
  IF to_regclass('public.poi_observation') IS NULL THEN
    RAISE EXCEPTION 'verify_poi_schema.sql needs sql/neon/002_poi_provenance.sql';
  END IF;
  IF EXISTS (SELECT 1 FROM public.poi_source WHERE source_id LIKE 'verify-fixture-%') THEN
    RAISE EXCEPTION 'verify_poi_schema.sql: fixture source ids already exist; refusing to run';
  END IF;

  SELECT (SELECT count(*) FROM public.poi_observation) + (SELECT count(*) FROM public.poi_publication)
    + (SELECT count(*) FROM public.poi_entity) + (SELECT count(*) FROM public.poi_match)
    + (SELECT count(*) FROM public.poi_rule_set) + (SELECT count(*) FROM public.poi_source)
    + (SELECT count(*) FROM public.poi_entity_member) + (SELECT count(*) FROM public.poi_entity_alias)
    INTO rows_before;

  -- Fixture: 17 valid rows. Each must be accepted, or the probes below would fail for the wrong reason.
  -- The fixture rule set is the active one unless the branch already has an active rule set.
  INSERT INTO public.poi_rule_set (rule_set_version, canonical_document, is_active)
  VALUES (rule_set, doc, NOT EXISTS (SELECT 1 FROM public.poi_rule_set WHERE is_active));
  INSERT INTO public.poi_source (source_id, publisher, dataset_id, landing_page_url, licence_id, licence_text_url,
    licence_class, attribution, independence_group, anchor_rank, access_method, declared_crs, position_method,
    record_key_spec, admission_status)
  VALUES
    ('verify-fixture-a', 'Fixture', 'd_a', 'https://example.invalid/a', 'SODL-1.0', 'https://example.invalid/l',
      'attribution', 'Fixture A', 'group-a', 10, 'anonymous-download', 'EPSG:4326', 'source-point', 'OBJECTID',
      'admitted'),
    ('verify-fixture-b', 'Fixture', 'd_b', 'https://example.invalid/b', 'SODL-1.0', 'https://example.invalid/l',
      'attribution', 'Fixture B', 'group-b', 20, 'anonymous-download', 'EPSG:4326', 'source-polygon', 'OBJECTID',
      'admitted'),
    -- Not admitted: it may stage a publication, and may not have it accepted.
    ('verify-fixture-n', 'Fixture', 'd_n', 'https://example.invalid/n', 'SODL-1.0', 'https://example.invalid/l',
      'attribution', 'Fixture N', 'group-n', 40, 'anonymous-download', 'EPSG:4326', 'source-point', 'OBJECTID',
      'candidate');
  INSERT INTO public.poi_publication (publication_id, source_id, content_sha256, retrieved_at, record_count, status)
  VALUES
    (h || 'a', 'verify-fixture-a', h || '1', '2026-12-01T00:00:00Z', 2, 'accepted'),
    (h || 'b', 'verify-fixture-b', h || '2', '2026-12-01T00:00:00Z', 1, 'accepted'),
    (h || 'c', 'verify-fixture-a', h || '3', '2026-11-01T00:00:00Z', 2, 'superseded'),
    (h || '7', 'verify-fixture-n', h || '5', '2026-12-01T00:00:00Z', 0, 'staged');
  INSERT INTO public.poi_observation (observation_id, record_id, publication_id, source_id, kind,
    source_record_key, label_kind, lifecycle, lng, lat, position_method, admission, exclusion_code, licence_class)
  VALUES
    (h || '1', h || '1', h || 'a', 'verify-fixture-a', 'hawker_centre', '1', 'name', 'operational',
      103.8198, 1.3521, 'source-point', 'included', NULL, 'attribution'),
    (h || '2', h || '2', h || 'a', 'verify-fixture-a', 'hawker_centre', '2', 'name', 'under-construction',
      103.9, 1.33, 'source-point', 'excluded', 'STATUS_NOT_EXISTING', 'attribution'),
    (h || '3', h || '3', h || 'b', 'verify-fixture-b', 'school', '3', 'name', 'operational',
      NULL, NULL, 'none', 'included', NULL, 'attribution'),
    -- The same record in an earlier publication is its own row (R3.3, R8.1).
    (h || '4', h || '1', h || 'c', 'verify-fixture-a', 'hawker_centre', '1', 'name', 'operational',
      103.8198, 1.3521, 'source-point', 'included', NULL, 'attribution');
  INSERT INTO public.poi_observation (observation_id, record_id, publication_id, source_id, kind,
    source_record_key, label_kind, lifecycle, lng, lat, position_method, admission, licence_class, footprint)
  VALUES (h || '5', h || '5', h || 'b', 'verify-fixture-b', 'mrt_station', '5', 'none', 'unknown',
    103.85, 1.3, 'source-polygon', 'included', 'attribution',
    ST_Multi(ST_MakeEnvelope(103.8495, 1.2995, 103.8505, 1.3005, 4326)));
  INSERT INTO public.poi_match (obs_a, obs_b, record_a, record_b, decision, rule_ids, rule_set_version, features, decided_by)
  VALUES (h || '1', h || '3', h || '1', h || '3', 'rejected', ARRAY['R-REJ-NO-EVIDENCE'], rule_set, '{}', 'rules');
  INSERT INTO public.poi_entity (entity_id, kind, rule_set_version, anchor_record_id, name, resolution_class,
    corroboration_scope, lifecycle, lng, lat, position_method)
  VALUES (h || 'e', 'hawker_centre', rule_set, h || '1', 'Fixture Centre', 'unmatched',
    'single-source-by-design', 'operational', 103.8198, 1.3521, 'source-point');
  INSERT INTO public.poi_entity_member (entity_id, observation_id) VALUES (h || 'e', h || '1');
  INSERT INTO public.poi_entity_alias (old_entity_id, new_entity_id, reason, rule_set_version)
  VALUES (h || 'd', h || 'e', 'anchor-change', rule_set);

  -- Generated geometry. SVY21 is the ST_Transform of the WGS84 value and nothing else (R4.1).
  IF EXISTS (
    SELECT 1 FROM public.poi_observation AS o
    CROSS JOIN LATERAL (SELECT ST_Transform(ST_SetSRID(ST_MakePoint(o.lng,o.lat),4326),3414) AS svy) AS direct
    WHERE o.lng IS NOT NULL AND (
      o.location IS NULL OR o.loc_svy21 IS NULL OR ST_SRID(o.loc_svy21) <> 3414
      OR ST_X(o.loc_svy21) <> ST_X(direct.svy) OR ST_Y(o.loc_svy21) <> ST_Y(direct.svy)
      OR ST_X(o.location::geometry) <> o.lng OR ST_Y(o.location::geometry) <> o.lat)
  ) THEN
    failures := failures || 'generated: loc_svy21 is not the direct ST_Transform of (lng, lat), or location is not (lng, lat)'::text;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.poi_observation WHERE lng IS NULL AND (location IS NOT NULL OR loc_svy21 IS NOT NULL)
  ) THEN
    failures := failures || 'generated: an observation without coordinates has a point'::text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.poi_observation
    WHERE observation_id = h || '5' AND ST_SRID(footprint_svy21) = 3414
      AND ST_OrderingEquals(footprint_svy21, ST_Transform(footprint, 3414))
      AND ST_Area(footprint_svy21) BETWEEN 11000 AND 13000  -- about 111 m by 111 m; in degrees it would be 1e-6
  ) THEN
    failures := failures || 'generated: footprint_svy21 is not the ST_Transform of footprint'::text;
  END IF;

  -- Probes: one invalid statement each. `obs` builds a poi_observation row from the columns that vary.
  FOR probe IN
    SELECT * FROM (VALUES
      ('a second accepted publication of one source', '23505', 'poi_publication_one_accepted',
        format($s$INSERT INTO public.poi_publication (publication_id, source_id, content_sha256, retrieved_at, record_count, status)
          VALUES (%L, 'verify-fixture-a', %L, '2026-12-02T00:00:00Z', 1, 'accepted')$s$, h || 'd', h || '4')),
      ('the same content published twice', '23505', 'poi_publication_content_once',
        format($s$INSERT INTO public.poi_publication (publication_id, source_id, content_sha256, retrieved_at, record_count, status)
          VALUES (%L, 'verify-fixture-a', %L, '2026-12-02T00:00:00Z', 1, 'staged')$s$, h || 'd', h || '1')),
      ('an unknown publication status', '23514', 'poi_publication_status_check',
        format($s$INSERT INTO public.poi_publication (publication_id, source_id, content_sha256, retrieved_at, record_count, status)
          VALUES (%L, 'verify-fixture-a', %L, '2026-12-02T00:00:00Z', 1, 'live')$s$, h || 'd', h || '4')),
      ('an id that is not 64 hex characters', '23514', 'poi_observation_observation_id_check',
        format($s$INSERT INTO public.poi_observation (%s) VALUES ('not-a-hash', %L, %L, 'verify-fixture-a',
          'park', '9', 'name', 'operational', 103.8, 1.3, 'source-point', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || 'a')),
      ('lng out of range', '23514', 'poi_observation_lng_check',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'park', '9', 'name', 'operational', 104.16, 1.3, 'source-point', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('lat above the admission box', '23514', 'poi_observation_lat_check',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'park', '9', 'name', 'operational', 103.8, 1.48, 'source-point', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      -- Both range checks fail; PostgreSQL evaluates check constraints in name order and reports the first.
      ('longitude and latitude swapped', '23514', 'poi_observation_lat_check',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'park', '9', 'name', 'operational', 1.3521, 103.8198, 'source-point', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('lng without lat', '23514', 'poi_observation_lng_lat_together',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'park', '9', 'name', 'operational', 103.8, NULL, 'source-point', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('a position method without a position', '23514', 'poi_observation_position_method_matches',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'park', '9', 'name', 'operational', NULL, NULL, 'source-point', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('a geocoded position without its geocoder and date', '23514', 'poi_observation_geocode_provenance',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'school', '9', 'name', 'operational', 103.8, 1.3, 'geocoded-cache', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('admission = excluded without a code', '23514', 'poi_observation_excluded_has_code',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'park', '9', 'name', 'operational', 103.8, 1.3, 'source-point', 'excluded', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('an exclusion code on an included row', '23514', 'poi_observation_excluded_has_code',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'park', '9', 'name', 'operational', 103.8, 1.3, 'source-point', 'included', 'PARK_CLASS_PLAYGROUND', 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('a kind outside the six', '23514', 'poi_observation_kind_check',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'hdb_block', '9', 'name', 'operational', 103.8, 1.3, 'source-point', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('an unknown licence class', '23514', 'poi_observation_licence_class_check',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'park', '9', 'name', 'operational', 103.8, 1.3, 'source-point', 'included', NULL, 'odbl')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('one record twice in one publication', '23505', 'poi_observation_record_once_per_publication',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-a',
          'hawker_centre', '1', 'name', 'operational', 103.8, 1.3, 'source-point', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '1', h || 'a')),
      ('an observation whose source is not its publication''s', '23503', 'poi_observation_publication_source',
        format($s$INSERT INTO public.poi_observation (%s) VALUES (%L, %L, %L, 'verify-fixture-b',
          'park', '9', 'name', 'operational', 103.8, 1.3, 'source-point', 'included', NULL, 'attribution')$s$,
          obs_columns, h || '9', h || '9', h || 'a')),
      ('an observation updated in place', '23001', NULL,
        format($s$UPDATE public.poi_observation SET raw_name = 'changed' WHERE observation_id = %L$s$, h || '1')),
      ('obs_a = obs_b', '23514', 'poi_match_pair_is_ordered',
        format($s$INSERT INTO public.poi_match (obs_a, obs_b, record_a, record_b, decision, rule_ids, rule_set_version, features, decided_by)
          VALUES (%1$L, %1$L, %1$L, %1$L, 'rejected', ARRAY['R-REJ-NO-EVIDENCE'], %2$L, '{}', 'rules')$s$, h || '2', rule_set)),
      ('obs_a > obs_b', '23514', 'poi_match_pair_is_ordered',
        format($s$INSERT INTO public.poi_match (obs_a, obs_b, record_a, record_b, decision, rule_ids, rule_set_version, features, decided_by)
          VALUES (%2$L, %1$L, %2$L, %1$L, 'rejected', ARRAY['R-REJ-NO-EVIDENCE'], %3$L, '{}', 'rules')$s$, h || '2', h || '3', rule_set)),
      ('a decision without a rule id', '23514', 'poi_match_rule_ids_check',
        format($s$INSERT INTO public.poi_match (obs_a, obs_b, record_a, record_b, decision, rule_ids, rule_set_version, features, decided_by)
          VALUES (%1$L, %2$L, %1$L, %2$L, 'rejected', '{}', %3$L, '{}', 'rules')$s$, h || '2', h || '3', rule_set)),
      ('a pair-level class the table does not have', '23514', 'poi_match_decision_check',
        format($s$INSERT INTO public.poi_match (obs_a, obs_b, record_a, record_b, decision, rule_ids, rule_set_version, features, decided_by)
          VALUES (%1$L, %2$L, %1$L, %2$L, 'unmatched', ARRAY['R-UNM-NO-CANDIDATE'], %3$L, '{}', 'rules')$s$, h || '2', h || '3', rule_set)),
      ('a decision under an unknown rule set', '23503', 'poi_match_rule_set_version_fkey',
        format($s$INSERT INTO public.poi_match (obs_a, obs_b, record_a, record_b, decision, rule_ids, rule_set_version, features, decided_by)
          VALUES (%1$L, %2$L, %1$L, %2$L, 'rejected', ARRAY['R-REJ-NO-EVIDENCE'], %3$L, '{}', 'rules')$s$, h || '2', h || '3', h || 'f')),
      ('a rule set whose version is not the hash of its document', '23514', 'poi_rule_set_version_is_document_hash',
        format($s$INSERT INTO public.poi_rule_set (rule_set_version, canonical_document) VALUES (%L, '{"other":1}')$s$, h || 'f')),
      ('a second active rule set', '23505', 'poi_rule_set_one_active',
        $s$INSERT INTO public.poi_rule_set (rule_set_version, canonical_document, is_active)
          VALUES (encode(sha256(convert_to('{"other":1}', 'UTF8')), 'hex'), '{"other":1}', true)$s$),
      ('a share-alike source admitted without an owner decision', '23514', 'poi_source_share_alike_needs_decision',
        $s$INSERT INTO public.poi_source (source_id, publisher, dataset_id, landing_page_url, licence_id, licence_text_url,
            licence_class, attribution, independence_group, anchor_rank, access_method, declared_crs, position_method,
            record_key_spec, admission_status)
          VALUES ('verify-fixture-c', 'Fixture', 'd_c', 'https://example.invalid/c', 'ODbL-1.0', 'https://example.invalid/l',
            'share-alike', 'Fixture C', 'group-c', 30, 'anonymous-download', 'EPSG:4326', 'source-point', 'id', 'admitted')$s$),
      ('an unknown admission status', '23514', 'poi_source_admission_status_check',
        $s$INSERT INTO public.poi_source (source_id, publisher, dataset_id, landing_page_url, licence_id, licence_text_url,
            licence_class, attribution, independence_group, anchor_rank, access_method, declared_crs, position_method,
            record_key_spec, admission_status)
          VALUES ('verify-fixture-c', 'Fixture', 'd_c', 'https://example.invalid/c', 'SODL-1.0', 'https://example.invalid/l',
            'attribution', 'Fixture C', 'group-c', 30, 'anonymous-download', 'EPSG:4326', 'source-point', 'id', 'approved')$s$),
      ('accepting a publication of a source that is not admitted', '23503', 'poi_publication_accepted_needs_admitted_source',
        format($s$UPDATE public.poi_publication SET status = 'accepted' WHERE publication_id = %L$s$, h || '7')),
      ('a new accepted publication of a source that is not admitted', '23503', 'poi_publication_accepted_needs_admitted_source',
        format($s$INSERT INTO public.poi_publication (publication_id, source_id, content_sha256, retrieved_at, record_count, status)
          VALUES (%L, 'verify-fixture-n', %L, '2026-12-02T00:00:00Z', 1, 'accepted')$s$, h || 'd', h || '4')),
      ('withdrawing the admission of a source that has an accepted publication', '23503', 'poi_publication_accepted_needs_admitted_source',
        $s$UPDATE public.poi_source SET admission_status = 'candidate' WHERE source_id = 'verify-fixture-a'$s$),
      ('an ambiguous entity that names no counterpart', '23514', 'poi_entity_ambiguous_names_counterparts',
        format($s$INSERT INTO public.poi_entity (entity_id, kind, rule_set_version, anchor_record_id, name, resolution_class,
            corroboration_scope, lifecycle, lng, lat, position_method)
          VALUES (%L, 'hawker_centre', %L, %L, 'Fixture', 'ambiguous', 'multi-source', 'operational', 103.8, 1.3,
            'source-point')$s$, h || 'f', rule_set, h || '2')),
      ('an ambiguous entity whose only counterpart is NULL', '23514', 'poi_entity_ambiguous_with_are_ids',
        format($s$INSERT INTO public.poi_entity (entity_id, kind, rule_set_version, anchor_record_id, name, resolution_class,
            corroboration_scope, lifecycle, lng, lat, position_method, ambiguous_with)
          VALUES (%L, 'hawker_centre', %L, %L, 'Fixture', 'ambiguous', 'multi-source', 'operational', 103.8, 1.3,
            'source-point', ARRAY[NULL]::text[])$s$, h || 'f', rule_set, h || '2')),
      ('an ambiguous entity whose counterpart is not an id', '23514', 'poi_entity_ambiguous_with_are_ids',
        format($s$INSERT INTO public.poi_entity (entity_id, kind, rule_set_version, anchor_record_id, name, resolution_class,
            corroboration_scope, lifecycle, lng, lat, position_method, ambiguous_with)
          VALUES (%L, 'hawker_centre', %L, %L, 'Fixture', 'ambiguous', 'multi-source', 'operational', 103.8, 1.3,
            'source-point', ARRAY['x'])$s$, h || 'f', rule_set, h || '2')),
      ('an entity that lists ambiguous partners without being ambiguous', '23514', 'poi_entity_ambiguous_names_counterparts',
        format($s$INSERT INTO public.poi_entity (entity_id, kind, rule_set_version, anchor_record_id, name, resolution_class,
            corroboration_scope, lifecycle, lng, lat, position_method, ambiguous_with)
          VALUES (%L, 'hawker_centre', %L, %L, 'Fixture', 'verified', 'multi-source', 'operational', 103.8, 1.3,
            'source-point', ARRAY[%L])$s$, h || 'f', rule_set, h || '2', h || 'e')),
      ('a pair-level class on an entity', '23514', 'poi_entity_resolution_class_check',
        format($s$INSERT INTO public.poi_entity (entity_id, kind, rule_set_version, anchor_record_id, name, resolution_class,
            corroboration_scope, lifecycle, lng, lat, position_method)
          VALUES (%L, 'hawker_centre', %L, %L, 'Fixture', 'rejected', 'multi-source', 'operational', 103.8, 1.3,
            'source-point')$s$, h || 'f', rule_set, h || '2')),
      ('one observation in two entities', '23505', 'poi_entity_member_one_entity',
        format($s$WITH second AS (
            INSERT INTO public.poi_entity (entity_id, kind, rule_set_version, anchor_record_id, name, resolution_class,
              corroboration_scope, lifecycle, lng, lat, position_method)
            VALUES (%1$L, 'hawker_centre', %2$L, %3$L, 'Fixture', 'unmatched', 'single-source-by-design', 'operational',
              103.8, 1.3, 'source-point') RETURNING entity_id)
          INSERT INTO public.poi_entity_member (entity_id, observation_id) SELECT entity_id, %3$L FROM second$s$,
          h || 'f', rule_set, h || '1')),
      ('an alias from an id to itself', '23514', 'poi_entity_alias_is_a_change',
        format($s$INSERT INTO public.poi_entity_alias (old_entity_id, new_entity_id, reason, rule_set_version)
          VALUES (%1$L, %1$L, 'merge', %2$L)$s$, h || 'e', rule_set))
    ) AS p(label, expected_state, expected_constraint, statement)
  LOOP
    probes := probes + 1;
    BEGIN
      EXECUTE probe.statement;
      failures := failures || format('%s: accepted (expected SQLSTATE %s)', probe.label, probe.expected_state);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS got_state = RETURNED_SQLSTATE, got_constraint = CONSTRAINT_NAME;
      IF got_state <> probe.expected_state THEN
        failures := failures || format('%s: SQLSTATE %s (expected %s): %s', probe.label, got_state, probe.expected_state, SQLERRM);
      ELSIF probe.expected_constraint IS NOT NULL AND got_constraint IS DISTINCT FROM probe.expected_constraint THEN
        failures := failures || format('%s: rejected by %s (expected %s)', probe.label, got_constraint, probe.expected_constraint);
      END IF;
    END;
  END LOOP;

  -- Every probe ran in a subtransaction that rolled back, so only the fixture rows may exist.
  SELECT (SELECT count(*) FROM public.poi_observation) + (SELECT count(*) FROM public.poi_publication)
    + (SELECT count(*) FROM public.poi_entity) + (SELECT count(*) FROM public.poi_match)
    + (SELECT count(*) FROM public.poi_rule_set) + (SELECT count(*) FROM public.poi_source)
    + (SELECT count(*) FROM public.poi_entity_member) + (SELECT count(*) FROM public.poi_entity_alias)
    - rows_before - 17
    INTO leaked;
  IF leaked <> 0 THEN
    failures := failures || format('rows: a probe left %s rows behind', leaked);
  END IF;

  -- Privileges: 002 grants nothing, and nothing it creates is SECURITY DEFINER.
  SELECT count(*) INTO runtime_privileges
  FROM unnest(ARRAY['poi_source', 'poi_publication', 'poi_observation', 'poi_match', 'poi_entity',
    'poi_entity_member', 'poi_entity_alias', 'poi_rule_set']) AS t
  WHERE has_table_privilege('hdb_benchmark_runtime', 'public.' || t,
      'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
    -- A grant on one column gives no table privilege, so columns are asked separately.
    OR has_any_column_privilege('hdb_benchmark_runtime', 'public.' || t, 'SELECT, INSERT, UPDATE, REFERENCES');
  IF runtime_privileges <> 0 THEN
    failures := failures || format('privileges: hdb_benchmark_runtime holds a privilege on %s poi_* tables', runtime_privileges);
  END IF;
  SELECT count(*) INTO definer_functions
  FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'poi\_%' AND prosecdef;
  IF definer_functions <> 0 THEN
    failures := failures || format('privileges: %s poi_* functions are SECURITY DEFINER', definer_functions);
  END IF;

  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'FAIL poi schema (% of % probes and checks): %', cardinality(failures), probes + 5,
      array_to_string(failures, '; ');
  END IF;
  RAISE NOTICE 'POI schema holds: % invalid statements each rejected by its own constraint; generated SVY21 equals ST_Transform; no privilege granted', probes;
END
$verify$;

ROLLBACK;
