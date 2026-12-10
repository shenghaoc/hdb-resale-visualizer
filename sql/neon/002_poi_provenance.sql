-- Neon/PostgreSQL only. D1 migrations remain unchanged. Requires sql/neon/001_postgis_nearby.sql.
-- Run only on a disposable copy-on-write Neon branch. The file is one transaction: it applies whole or not at all.
--
--   psql "$DISPOSABLE_BRANCH_URL" -v ON_ERROR_STOP=1 -f sql/neon/002_poi_provenance.sql
--
-- Adds the provenance model of .kiro/specs/poi-source-integration (design sections 2 to 4, 8 to 10): a source
-- registry, publications, observations, pair decisions, entities and rule sets. It adds no row, no view and no
-- grant, and it touches none of the nine tables NeonPlanningStore.inspectSchema() scans, nor poi_locations, which
-- stays the MRT surface. sql/neon/verify_poi_schema.sql and sql/neon/verify_poi_crs.sql are its verifiers.
--
-- Roles. The tables belong to the role that runs this file. No privilege is granted to anyone: the SELECT-only
-- runtime role reads nothing here until a later numbered file grants it the serving views, and the build-time
-- writer role is an open owner decision (OD3), so no writer is named and none is granted DML.
BEGIN;

DO $preflight$
DECLARE required_table text; existing_table text;
BEGIN
  FOREACH required_table IN ARRAY ARRAY[
    'transactions', 'blocks', 'block_details', 'comparisons',
    'town_flat_type_trends', 'mrt_geojson', 'manifest',
    'geocode_cache', 'walking_time_cache',
    'block_locations', 'poi_locations'
  ] LOOP
    IF to_regclass(format('public.%I', required_table)) IS NULL THEN
      RAISE EXCEPTION 'POI provenance prerequisite missing: public.%', required_table;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hdb_benchmark_runtime') THEN
    RAISE EXCEPTION 'POI provenance prerequisite missing: SELECT-only role hdb_benchmark_runtime';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname='postgis') THEN
    RAISE EXCEPTION 'POI provenance prerequisite missing: extension postgis (apply 001_postgis_nearby.sql first)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name='pg_trgm') THEN
    RAISE EXCEPTION 'POI provenance prerequisite missing: extension pg_trgm is not available on this server';
  END IF;
  IF (SELECT count(*) FROM public.spatial_ref_sys WHERE srid IN (3414, 4326)) <> 2 THEN
    RAISE EXCEPTION 'POI provenance prerequisite missing: EPSG:3414 and EPSG:4326 in spatial_ref_sys';
  END IF;
  FOREACH existing_table IN ARRAY ARRAY[
    'poi_source', 'poi_publication', 'poi_observation', 'poi_match',
    'poi_entity', 'poi_entity_member', 'poi_entity_alias', 'poi_rule_set'
  ] LOOP
    IF to_regclass(format('public.%I', existing_table)) IS NOT NULL THEN
      RAISE EXCEPTION 'POI provenance already present: public.% exists; this file does not upgrade an earlier version', existing_table;
    END IF;
  END LOOP;
  IF to_regprocedure('public.poi_assert_svy21(geometry)') IS NOT NULL
    OR to_regprocedure('public.poi_observation_is_immutable()') IS NOT NULL
    OR to_regprocedure('public.poi_publication_accepted_needs_admitted_source()') IS NOT NULL
    OR to_regprocedure('public.poi_source_admitted_while_accepted()') IS NOT NULL THEN
    RAISE EXCEPTION 'POI provenance already present: a poi_* function exists; this file does not upgrade an earlier version';
  END IF;
END
$preflight$;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- The guard for every planar computation (blocking radius, DBSCAN eps, tolerance bands, containment). It returns
-- its argument unchanged when that is an SVY21 (EPSG:3414) geometry lying inside the SVY21 image of the admission
-- box, and raises otherwise, so degrees can never be read as metres and a relabelled point never passes.
-- The bounds are the bounding rectangle of the ST_Transform image of the admission box (lng 103.55 to 104.15,
-- lat 1.15 to 1.47, the constants of shared/poi/region.ts), widened outwards to whole metres;
-- sql/neon/verify_poi_crs.sql recomputes them with ST_Transform.
CREATE FUNCTION public.poi_assert_svy21(g geometry)
RETURNS geometry LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog, public AS $function$
DECLARE
  envelope box2d;
BEGIN
  IF ST_SRID(g) <> 3414 THEN
    RAISE EXCEPTION 'poi_assert_svy21: SRID % is not 3414; planar work needs ST_Transform(..., 3414)', ST_SRID(g)
      USING ERRCODE = 'data_exception';
  END IF;
  IF ST_IsEmpty(g) THEN
    RAISE EXCEPTION 'poi_assert_svy21: empty geometry' USING ERRCODE = 'data_exception';
  END IF;
  envelope := Box2D(g);
  IF ST_XMin(envelope) < -3533 OR ST_XMax(envelope) > 63246
    OR ST_YMin(envelope) < 14786 OR ST_YMax(envelope) > 50174 THEN
    RAISE EXCEPTION 'poi_assert_svy21: geometry lies outside the SVY21 image of the admission box'
      USING ERRCODE = 'data_exception';
  END IF;
  RETURN g;
END
$function$;

CREATE TABLE public.poi_rule_set (
  rule_set_version text PRIMARY KEY CHECK (rule_set_version ~ '^[0-9a-f]{64}$'),
  -- The exact bytes that were hashed: the rule table, bands, radii, group cap, lexicon, alias dictionaries,
  -- independence groups and anchor ranks. The version is their SHA-256, so the row proves itself.
  canonical_document text NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  CONSTRAINT poi_rule_set_version_is_document_hash
    CHECK (rule_set_version = encode(sha256(convert_to(canonical_document, 'UTF8')), 'hex'))
);
-- At most one active rule set: the one whose resolution output is in poi_entity.
CREATE UNIQUE INDEX poi_rule_set_one_active ON public.poi_rule_set ((true)) WHERE is_active;

CREATE TABLE public.poi_source (
  source_id text PRIMARY KEY CHECK (source_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  publisher text NOT NULL CHECK (length(trim(publisher)) > 0),
  dataset_id text NOT NULL CHECK (length(trim(dataset_id)) > 0),
  landing_page_url text NOT NULL CHECK (landing_page_url ~ '^https://'),
  licence_id text NOT NULL CHECK (length(trim(licence_id)) > 0),
  licence_text_url text NOT NULL CHECK (licence_text_url ~ '^https://'),
  licence_class text NOT NULL CHECK (licence_class IN ('permissive', 'attribution', 'share-alike')),
  attribution text NOT NULL CHECK (length(trim(attribution)) > 0),
  independence_group text NOT NULL CHECK (length(trim(independence_group)) > 0),
  anchor_rank integer NOT NULL CHECK (anchor_rank >= 0),
  access_method text NOT NULL CHECK (length(trim(access_method)) > 0),
  declared_crs text NOT NULL CHECK (length(trim(declared_crs)) > 0),
  position_method text NOT NULL CHECK (position_method IN
    ('source-point', 'source-polygon', 'derived-centroid', 'geocoded-cache', 'none')),
  record_key_spec text NOT NULL CHECK (length(trim(record_key_spec)) > 0),
  admission_status text NOT NULL CHECK (admission_status IN ('candidate', 'admitted', 'excluded')),
  -- The recorded owner decision that admits a share-alike source; without one it stays a candidate (R1.3).
  owner_decision text CHECK (length(trim(owner_decision)) > 0),
  CONSTRAINT poi_source_share_alike_needs_decision
    CHECK (admission_status <> 'admitted' OR licence_class <> 'share-alike' OR owner_decision IS NOT NULL)
);

CREATE TABLE public.poi_publication (
  publication_id text PRIMARY KEY CHECK (publication_id ~ '^[0-9a-f]{64}$'),
  source_id text NOT NULL REFERENCES public.poi_source (source_id),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  retrieved_at timestamptz NOT NULL,
  upstream_updated_at timestamptz,
  record_count integer NOT NULL CHECK (record_count >= 0),
  status text NOT NULL CHECK (status IN ('staged', 'accepted', 'quarantined', 'superseded')),
  validation_report jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(validation_report) = 'object'),
  rule_set_version text REFERENCES public.poi_rule_set (rule_set_version),
  CONSTRAINT poi_publication_content_once UNIQUE (source_id, content_sha256),
  -- The target of poi_observation's composite reference: an observation's source is its publication's source.
  CONSTRAINT poi_publication_source_pair UNIQUE (publication_id, source_id)
);

-- Only an admitted source may have an accepted publication (R1.1): a CHECK cannot read another table, so two
-- triggers hold the rule from both sides. Each reports SQLSTATE 23514 with a constraint name, as a CHECK would.
-- Not SECURITY DEFINER.
CREATE FUNCTION public.poi_publication_accepted_needs_admitted_source()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $function$
BEGIN
  -- The row lock makes a concurrent change of the source's admission wait for this transaction.
  IF NEW.status = 'accepted' AND NOT EXISTS (
    SELECT 1 FROM public.poi_source AS s
    WHERE s.source_id = NEW.source_id AND s.admission_status = 'admitted'
    FOR SHARE
  ) THEN
    RAISE EXCEPTION 'publication % cannot be accepted: source % is not admitted', NEW.publication_id, NEW.source_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'poi_publication_accepted_needs_admitted_source';
  END IF;
  RETURN NEW;
END
$function$;
CREATE TRIGGER poi_publication_accepted_source
  BEFORE INSERT OR UPDATE OF status, source_id ON public.poi_publication
  FOR EACH ROW EXECUTE FUNCTION public.poi_publication_accepted_needs_admitted_source();

CREATE FUNCTION public.poi_source_admitted_while_accepted()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $function$
BEGIN
  IF NEW.admission_status <> 'admitted' AND EXISTS (
    SELECT 1 FROM public.poi_publication AS p
    WHERE p.source_id = NEW.source_id AND p.status = 'accepted'
  ) THEN
    RAISE EXCEPTION 'source % has an accepted publication and must stay admitted until it is superseded or quarantined', NEW.source_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'poi_source_admitted_while_accepted';
  END IF;
  RETURN NEW;
END
$function$;
CREATE TRIGGER poi_source_admission_guard
  BEFORE UPDATE OF admission_status ON public.poi_source
  FOR EACH ROW EXECUTE FUNCTION public.poi_source_admitted_while_accepted();
-- One accepted publication per source. Promotion supersedes the previous one in the same transaction.
CREATE UNIQUE INDEX poi_publication_one_accepted
  ON public.poi_publication (source_id) WHERE status = 'accepted';

CREATE TABLE public.poi_observation (
  observation_id text PRIMARY KEY CHECK (observation_id ~ '^[0-9a-f]{64}$'),
  record_id text NOT NULL CHECK (record_id ~ '^[0-9a-f]{64}$'),
  publication_id text NOT NULL,
  source_id text NOT NULL REFERENCES public.poi_source (source_id),
  kind text NOT NULL CHECK (kind IN
    ('mrt_station', 'mrt_exit', 'school', 'supermarket', 'hawker_centre', 'park')),
  source_record_key text NOT NULL CHECK (length(trim(source_record_key)) > 0),
  raw_name text,
  -- Written by shared/poi/normalize.ts and persisted, so that SQL never re-implements normalisation (R6.1).
  normalised_name text,
  name_tokens text[] NOT NULL DEFAULT '{}',
  aliases text[] NOT NULL DEFAULT '{}',
  label_kind text NOT NULL CHECK (label_kind IN ('name', 'code', 'address', 'none')),
  postal_code text CHECK (postal_code ~ '^[0-9]{6}$'),
  station_codes text[] NOT NULL DEFAULT '{}',
  subtype text,
  lifecycle text NOT NULL CHECK (lifecycle IN
    ('operational', 'planned', 'under-construction', 'interim', 'closed', 'unknown')),
  raw_status text,
  -- WGS84, longitude then latitude, inside the admission box (shared/poi/region.ts), or both absent.
  lng double precision CHECK (lng BETWEEN 103.55 AND 104.15),
  lat double precision CHECK (lat BETWEEN 1.15 AND 1.47),
  position_method text NOT NULL CHECK (position_method IN
    ('source-point', 'source-polygon', 'derived-centroid', 'geocoded-cache', 'none')),
  geocoder text,
  geocode_cached_on date,
  coordinate_checks jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(coordinate_checks) = 'object'),
  footprint geometry(MultiPolygon,4326),
  admission text NOT NULL CHECK (admission IN ('included', 'excluded')),
  exclusion_code text CHECK (exclusion_code ~ '^[A-Z][A-Z0-9_]*$'),
  licence_class text NOT NULL CHECK (licence_class IN ('permissive', 'attribution', 'share-alike')),
  source_properties jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(source_properties) = 'object'),
  quality_flags text[] NOT NULL DEFAULT '{}',
  -- Generated columns are computed before CHECK constraints run. The CASE keeps an out-of-box pair away from
  -- PostGIS: a swapped pair would otherwise make the SVY21 conversion raise, or be coerced into range by the
  -- geography cast, before the range checks could reject the row by name.
  location geography(Point,4326) GENERATED ALWAYS AS (
    CASE WHEN lng BETWEEN 103.55 AND 104.15 AND lat BETWEEN 1.15 AND 1.47
      THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END) STORED,
  -- SVY21 exists only as the ST_Transform of the WGS84 value; nothing writes these two columns (R4.1).
  loc_svy21 geometry(Point,3414) GENERATED ALWAYS AS (
    CASE WHEN lng BETWEEN 103.55 AND 104.15 AND lat BETWEEN 1.15 AND 1.47
      THEN ST_Transform(ST_SetSRID(ST_MakePoint(lng,lat),4326),3414) END) STORED,
  footprint_svy21 geometry(MultiPolygon,3414)
    GENERATED ALWAYS AS (ST_Transform(footprint,3414)) STORED,
  CONSTRAINT poi_observation_publication_source
    FOREIGN KEY (publication_id, source_id) REFERENCES public.poi_publication (publication_id, source_id),
  CONSTRAINT poi_observation_record_once_per_publication UNIQUE (publication_id, record_id),
  CONSTRAINT poi_observation_lng_lat_together CHECK ((lng IS NULL) = (lat IS NULL)),
  CONSTRAINT poi_observation_position_method_matches
    CHECK ((position_method = 'none') = (lng IS NULL)),
  CONSTRAINT poi_observation_geocode_provenance
    CHECK ((position_method = 'geocoded-cache') = (geocoder IS NOT NULL AND geocode_cached_on IS NOT NULL)
      AND (geocoder IS NULL) = (geocode_cached_on IS NULL)),
  CONSTRAINT poi_observation_excluded_has_code
    CHECK ((admission = 'excluded') = (exclusion_code IS NOT NULL))
);
CREATE INDEX poi_observation_record ON public.poi_observation (record_id);
CREATE INDEX poi_observation_loc_svy21_gist ON public.poi_observation USING GIST (loc_svy21);
CREATE INDEX poi_observation_footprint_svy21_gist ON public.poi_observation USING GIST (footprint_svy21);
CREATE INDEX poi_observation_normalised_name_trgm
  ON public.poi_observation USING GIN (normalised_name gin_trgm_ops);
CREATE INDEX poi_observation_postal_code ON public.poi_observation (kind, postal_code)
  WHERE postal_code IS NOT NULL;

-- Observations are inserted, never updated in place: a later publication of the same record is a new row and the
-- earlier row is superseded through its publication's status (R3.3). Not SECURITY DEFINER.
CREATE FUNCTION public.poi_observation_is_immutable()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $function$
BEGIN
  RAISE EXCEPTION 'poi_observation rows are never updated in place (observation %)', OLD.observation_id
    USING ERRCODE = 'restrict_violation';
END
$function$;
CREATE TRIGGER poi_observation_no_update
  BEFORE UPDATE ON public.poi_observation
  FOR EACH ROW EXECUTE FUNCTION public.poi_observation_is_immutable();

CREATE TABLE public.poi_match (
  obs_a text NOT NULL REFERENCES public.poi_observation (observation_id),
  obs_b text NOT NULL REFERENCES public.poi_observation (observation_id),
  -- Decisions that outlive a publication (rejected pairs, owner overrides) are looked up by record ids.
  record_a text NOT NULL CHECK (record_a ~ '^[0-9a-f]{64}$'),
  record_b text NOT NULL CHECK (record_b ~ '^[0-9a-f]{64}$'),
  decision text NOT NULL CHECK (decision IN ('verified', 'rule-supported', 'ambiguous', 'rejected')),
  rule_ids text[] NOT NULL CHECK (cardinality(rule_ids) >= 1),
  rule_set_version text NOT NULL REFERENCES public.poi_rule_set (rule_set_version),
  features jsonb NOT NULL CHECK (jsonb_typeof(features) = 'object'),
  decided_by text NOT NULL CHECK (decided_by IN ('rules', 'owner-override')),
  PRIMARY KEY (obs_a, obs_b),
  CONSTRAINT poi_match_pair_is_ordered CHECK (obs_a COLLATE "C" < obs_b COLLATE "C")
);
CREATE INDEX poi_match_records ON public.poi_match (record_a, record_b);
CREATE INDEX poi_match_obs_b ON public.poi_match (obs_b);

CREATE TABLE public.poi_entity (
  entity_id text PRIMARY KEY CHECK (entity_id ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN
    ('mrt_station', 'mrt_exit', 'school', 'supermarket', 'hawker_centre', 'park')),
  rule_set_version text NOT NULL REFERENCES public.poi_rule_set (rule_set_version),
  anchor_record_id text NOT NULL CHECK (anchor_record_id ~ '^[0-9a-f]{64}$'),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  resolution_class text NOT NULL CHECK (resolution_class IN
    ('verified', 'rule-supported', 'ambiguous', 'unmatched')),
  corroboration_scope text NOT NULL CHECK (corroboration_scope IN
    ('multi-source', 'single-source-by-design', 'single-source-uncorroborated')),
  lifecycle text NOT NULL CHECK (lifecycle IN
    ('operational', 'planned', 'under-construction', 'interim', 'closed', 'unknown')),
  lng double precision CHECK (lng BETWEEN 103.55 AND 104.15),
  lat double precision CHECK (lat BETWEEN 1.15 AND 1.47),
  position_method text NOT NULL CHECK (position_method IN
    ('source-point', 'source-polygon', 'derived-centroid', 'geocoded-cache', 'none')),
  position_uncertainty_m double precision CHECK (position_uncertainty_m >= 0),
  caveats text[] NOT NULL DEFAULT '{}',
  ambiguous_with text[] NOT NULL DEFAULT '{}',
  parent_entity_id text REFERENCES public.poi_entity (entity_id) DEFERRABLE INITIALLY DEFERRED,
  location geography(Point,4326) GENERATED ALWAYS AS (
    CASE WHEN lng BETWEEN 103.55 AND 104.15 AND lat BETWEEN 1.15 AND 1.47
      THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END) STORED,
  CONSTRAINT poi_entity_lng_lat_together CHECK ((lng IS NULL) = (lat IS NULL)),
  CONSTRAINT poi_entity_position_method_matches CHECK ((position_method = 'none') = (lng IS NULL)),
  -- Only an ambiguous entity names the entities it could not be told apart from (R7.3).
  -- An ambiguous entity names the entities it is ambiguous with, and only an ambiguous entity does (R7.3).
  CONSTRAINT poi_entity_ambiguous_names_counterparts
    CHECK ((resolution_class = 'ambiguous') = (cardinality(ambiguous_with) > 0)),
  CONSTRAINT poi_entity_not_its_own_parent CHECK (parent_entity_id <> entity_id)
);
CREATE INDEX poi_entity_location_gist ON public.poi_entity USING GIST (location);
CREATE INDEX poi_entity_parent ON public.poi_entity (parent_entity_id) WHERE parent_entity_id IS NOT NULL;

CREATE TABLE public.poi_entity_member (
  entity_id text NOT NULL REFERENCES public.poi_entity (entity_id) ON DELETE CASCADE,
  observation_id text NOT NULL REFERENCES public.poi_observation (observation_id),
  PRIMARY KEY (entity_id, observation_id),
  -- poi_entity holds the output of one resolution, so an observation is a member of at most one entity.
  CONSTRAINT poi_entity_member_one_entity UNIQUE (observation_id)
);

CREATE TABLE public.poi_entity_alias (
  old_entity_id text NOT NULL CHECK (old_entity_id ~ '^[0-9a-f]{64}$'),
  new_entity_id text NOT NULL CHECK (new_entity_id ~ '^[0-9a-f]{64}$'),
  reason text NOT NULL CHECK (reason IN ('merge', 'split', 'anchor-change')),
  rule_set_version text NOT NULL REFERENCES public.poi_rule_set (rule_set_version),
  PRIMARY KEY (old_entity_id, new_entity_id),
  CONSTRAINT poi_entity_alias_is_a_change CHECK (old_entity_id <> new_entity_id)
);
CREATE INDEX poi_entity_alias_new ON public.poi_entity_alias (new_entity_id);

-- No grant, to anyone. A branch may carry default privileges that would hand new tables to the runtime role, so
-- its access is removed explicitly; the serving views get their own grant in the phase that first queries them.
REVOKE ALL ON TABLE
  public.poi_source, public.poi_publication, public.poi_observation, public.poi_match,
  public.poi_entity, public.poi_entity_member, public.poi_entity_alias, public.poi_rule_set
  FROM PUBLIC, hdb_benchmark_runtime;
REVOKE EXECUTE ON FUNCTION public.poi_observation_is_immutable() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.poi_publication_accepted_needs_admitted_source() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.poi_source_admitted_while_accepted() FROM PUBLIC;

COMMIT;
