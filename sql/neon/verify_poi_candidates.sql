-- Candidate-generation verifier for the POI tables (.kiro/specs/poi-source-integration, R5.1 to R5.4, T4.2).
-- Requires sql/neon/002_poi_provenance.sql and loaded observations. READ ONLY: it creates nothing, writes nothing,
-- and aborts up front unless `transaction_read_only` is on. It runs in CI on a synthetic fixture
-- (tests/unit/poi-candidates.test.ts, in-process PostgreSQL with PostGIS) and on any branch that has observations.
--
--   psql "$BRANCH_URL" -v ON_ERROR_STOP=1 -f sql/neon/verify_poi_candidates.sql
--
-- The `candidate_sql` literal below is a verbatim copy of POI_CANDIDATE_SQL (shared/poi/candidates.ts);
-- tests/unit/poi-candidates.test.ts fails when the copy drifts, so a passing run verifies the shipped statement.
-- The kind table below repeats shared/poi/constants.ts and is held to it by the same test.
--
-- For every kind, over the staged and accepted publications:
--   oracle   the shipped statement's rows equal a brute-force oracle's, with 0 missing and 0 extra. The oracle
--            shares no code with it: a plain join of every pair, no index, no clustering, ST_Distance <= radius
--            instead of ST_DWithin, COALESCE instead of CASE for the geometry, unnest instead of && for tokens.
--   order    the rows are the same under six different input orders of the observations.
-- Over all kinds, so that a passing run is not vacuous:
--   degrees  the statement with its geometries in WGS84 degrees and the SVY21 guard removed must NOT equal the
--            oracle, and with the guard left in place it must raise;
--   minpoints the statement with `minpoints := 3` must NOT equal the oracle (a pair with no third neighbour is
--            noise to DBSCAN then, and is lost).
-- If the loaded observations cannot tell either mutant from the shipped statement, the run fails.
BEGIN READ ONLY;

DO $verify$
DECLARE
  candidate_sql constant text := $candidate_sql$WITH obs AS MATERIALIZED (
  SELECT o.observation_id, o.source_id, o.postal_code, o.name_tokens,
    $3::double precision IS NOT NULL AND o.footprint_svy21 IS NOT NULL AS is_outline,
    CASE WHEN $3::double precision IS NOT NULL AND o.footprint_svy21 IS NOT NULL
      THEN public.poi_assert_svy21(o.footprint_svy21)
      ELSE public.poi_assert_svy21(o.loc_svy21) END AS geom
  FROM public.poi_observation AS o
  WHERE o.kind = $1::text AND o.admission = 'included' AND o.publication_id = ANY($5::text[])
  /* input order: unspecified */
), grouped AS (
  SELECT obs.*,
    ST_ClusterDBSCAN(public.poi_assert_svy21(obs.geom),
      eps := greatest($2::double precision, coalesce($3::double precision, 0)), minpoints := 1) OVER () AS component
  FROM obs WHERE obs.geom IS NOT NULL
), proposed AS (
  SELECT a.observation_id AS obs_a, b.observation_id AS obs_b, a.source_id = b.source_id AS same_source,
    true AS by_spatial, false AS by_postal, false AS by_token,
    ST_Distance(public.poi_assert_svy21(a.geom), public.poi_assert_svy21(b.geom)) AS distance_m
  FROM grouped AS a
  JOIN grouped AS b ON b.component = a.component AND a.observation_id COLLATE "C" < b.observation_id COLLATE "C"
  WHERE ST_DWithin(public.poi_assert_svy21(a.geom), public.poi_assert_svy21(b.geom),
    CASE WHEN a.is_outline OR b.is_outline THEN $3::double precision ELSE $2::double precision END)
  UNION ALL
  SELECT a.observation_id, b.observation_id, a.source_id = b.source_id, false, true, false, NULL
  FROM obs AS a
  JOIN obs AS b ON b.postal_code = a.postal_code AND a.observation_id COLLATE "C" < b.observation_id COLLATE "C"
  WHERE a.geom IS NULL OR b.geom IS NULL
  UNION ALL
  SELECT a.observation_id, b.observation_id, a.source_id = b.source_id, false, false, true, NULL
  FROM obs AS a
  JOIN obs AS b ON b.name_tokens && a.name_tokens AND a.observation_id COLLATE "C" < b.observation_id COLLATE "C"
  WHERE a.geom IS NULL OR b.geom IS NULL
), oversized AS (
  SELECT 'spatial' AS blocking, min(observation_id COLLATE "C") AS group_key, count(*) AS group_size
  FROM grouped GROUP BY component HAVING count(*) > $4::integer
  UNION ALL
  SELECT 'postal', postal_code, count(*)
  FROM obs WHERE postal_code IS NOT NULL
  GROUP BY postal_code HAVING count(*) > $4::integer AND bool_or(geom IS NULL)
  UNION ALL
  SELECT 'token', t.token, count(*)
  FROM obs CROSS JOIN LATERAL (SELECT DISTINCT unnest(obs.name_tokens) AS token) AS t
  GROUP BY t.token HAVING count(*) > $4::integer AND bool_or(obs.geom IS NULL)
)
SELECT r.* FROM (
SELECT 'oversized_group' AS row_type, NULL::text AS obs_a, NULL::text AS obs_b, NULL::boolean AS same_source,
  NULL::boolean AS blocked_spatial, NULL::boolean AS blocked_postal, NULL::boolean AS blocked_token,
  NULL::double precision AS distance_m, blocking AS group_blocking, group_key, group_size::integer AS group_size
FROM oversized
UNION ALL
SELECT 'pair', obs_a, obs_b, bool_and(same_source), bool_or(by_spatial), bool_or(by_postal), bool_or(by_token),
  max(distance_m), NULL, NULL, NULL
FROM proposed
WHERE NOT EXISTS (SELECT 1 FROM oversized)
GROUP BY obs_a, obs_b
) AS r
ORDER BY r.row_type, r.obs_a COLLATE "C", r.obs_b COLLATE "C", r.group_blocking, r.group_key COLLATE "C"$candidate_sql$;
  order_marker constant text := '/* input order: unspecified */';
  group_cap constant integer := 200;
  as_lines constant text := $lines$
    SELECT coalesce(array_agg(line ORDER BY line COLLATE "C"), '{}') FROM (
      SELECT concat_ws('|', row_type, coalesce(obs_a, '-'), coalesce(obs_b, '-'), coalesce(same_source::text, '-'),
        coalesce(blocked_spatial::text, '-'), coalesce(blocked_postal::text, '-'), coalesce(blocked_token::text, '-'),
        coalesce(round(distance_m::numeric, 3)::text, '-'), coalesce(group_blocking, '-'), coalesce(group_key, '-'),
        coalesce(group_size::text, '-')) AS line
      FROM (%s) AS shipped) AS lines$lines$;
  degrees_unguarded text;
  degrees_guarded text;
  minpoints_three text;
  publications text[];
  k record;
  seed text;
  got text[];
  want text[];
  other text[];
  missing text[];
  extra text[];
  failures text[] := '{}';
  summary text[] := '{}';
  degrees_detected boolean := false;
  minpoints_detected boolean := false;
  guard_refused boolean := false;
BEGIN
  IF current_setting('transaction_read_only') <> 'on' THEN
    RAISE EXCEPTION 'verify_poi_candidates.sql must run in a READ ONLY transaction';
  END IF;
  IF to_regclass('public.poi_observation') IS NULL OR to_regprocedure('public.poi_assert_svy21(geometry)') IS NULL THEN
    RAISE EXCEPTION 'verify_poi_candidates.sql needs sql/neon/002_poi_provenance.sql';
  END IF;
  -- Without the marker the six orders below would all be the same statement. (The two mutants need no such check:
  -- a mutant whose text is not found is the statement itself, and "cannot detect that mistake" reports it.)
  IF position(order_marker in candidate_sql) = 0 THEN
    RAISE EXCEPTION 'verify_poi_candidates.sql: the copied statement has no input-order marker';
  END IF;
  degrees_guarded := replace(replace(candidate_sql,
    'public.poi_assert_svy21(o.loc_svy21)', 'ST_Transform(o.loc_svy21, 4326)'),
    'public.poi_assert_svy21(o.footprint_svy21)', 'ST_Transform(o.footprint_svy21, 4326)');
  degrees_unguarded := replace(degrees_guarded, 'public.poi_assert_svy21(', '(');
  minpoints_three := replace(candidate_sql, 'minpoints := 1', 'minpoints := 3');

  publications := ARRAY(SELECT publication_id FROM public.poi_publication
    WHERE status IN ('staged', 'accepted') ORDER BY publication_id COLLATE "C");

  FOR k IN SELECT * FROM (VALUES
      ('mrt_station', 500::double precision, 300::double precision),
      ('mrt_exit', 100, NULL),
      ('school', 600, NULL),
      ('supermarket', 400, NULL),
      ('hawker_centre', 400, NULL),
      ('park', 800, 300)) AS kinds(kind, point_metres, outline_metres)
  LOOP
    EXECUTE format(as_lines, candidate_sql) INTO got
      USING k.kind, k.point_metres, k.outline_metres, group_cap, publications;

    SELECT coalesce(array_agg(line ORDER BY line COLLATE "C"), '{}') INTO want FROM (
      SELECT concat_ws('|', 'pair', a.observation_id, b.observation_id, (a.source_id = b.source_id)::text,
        f.spatial::text, f.postal::text, f.token::text,
        CASE WHEN f.spatial THEN round(f.metres::numeric, 3)::text ELSE '-' END, '-', '-', '-') AS line
      FROM public.poi_observation AS a
      JOIN public.poi_observation AS b ON a.observation_id COLLATE "C" < b.observation_id COLLATE "C"
      CROSS JOIN LATERAL (SELECT
        public.poi_assert_svy21(CASE WHEN k.outline_metres IS NULL THEN a.loc_svy21
          ELSE COALESCE(a.footprint_svy21::geometry, a.loc_svy21::geometry) END) AS ga,
        public.poi_assert_svy21(CASE WHEN k.outline_metres IS NULL THEN b.loc_svy21
          ELSE COALESCE(b.footprint_svy21::geometry, b.loc_svy21::geometry) END) AS gb,
        k.outline_metres IS NOT NULL AND (a.footprint_svy21 IS NOT NULL OR b.footprint_svy21 IS NOT NULL) AS outline
      ) AS g
      CROSS JOIN LATERAL (SELECT
        g.ga IS NOT NULL AND g.gb IS NOT NULL AS positioned,
        ST_Distance(public.poi_assert_svy21(g.ga), public.poi_assert_svy21(g.gb)) AS metres) AS d
      CROSS JOIN LATERAL (SELECT
        d.metres,
        d.positioned AND d.metres <= CASE WHEN g.outline THEN k.outline_metres ELSE k.point_metres END AS spatial,
        NOT d.positioned AND coalesce(a.postal_code = b.postal_code, false) AS postal,
        NOT d.positioned AND EXISTS (
          SELECT 1 FROM unnest(a.name_tokens) AS t(token) WHERE t.token = ANY (b.name_tokens)) AS token
      ) AS f
      WHERE a.kind = k.kind AND b.kind = k.kind
        AND a.admission = 'included' AND b.admission = 'included'
        AND a.publication_id = ANY (publications) AND b.publication_id = ANY (publications)
        AND (f.spatial OR f.postal OR f.token)
    ) AS oracle;

    missing := ARRAY(SELECT unnest(want) EXCEPT SELECT unnest(got) ORDER BY 1);
    extra := ARRAY(SELECT unnest(got) EXCEPT SELECT unnest(want) ORDER BY 1);
    IF cardinality(missing) > 0 OR cardinality(extra) > 0 THEN
      failures := failures || format('%s: %s missing, %s extra (first missing %s; first extra %s)',
        k.kind, cardinality(missing), cardinality(extra), coalesce(missing[1], 'none'), coalesce(extra[1], 'none'));
    END IF;
    summary := summary || format('%s %s', k.kind, cardinality(want));

    FOREACH seed IN ARRAY ARRAY['a', 'b', 'c', 'd', 'e', 'f'] LOOP
      EXECUTE format(as_lines,
        replace(candidate_sql, order_marker, format('ORDER BY md5(o.observation_id || %L)', seed))) INTO other
        USING k.kind, k.point_metres, k.outline_metres, group_cap, publications;
      IF md5(array_to_string(other, E'\n')) IS DISTINCT FROM md5(array_to_string(got, E'\n')) THEN
        failures := failures || format('%s: input order %s gives a different pair digest', k.kind, seed);
      END IF;
    END LOOP;

    EXECUTE format(as_lines, degrees_unguarded) INTO other
      USING k.kind, k.point_metres, k.outline_metres, group_cap, publications;
    degrees_detected := degrees_detected OR other IS DISTINCT FROM want;
    EXECUTE format(as_lines, minpoints_three) INTO other
      USING k.kind, k.point_metres, k.outline_metres, group_cap, publications;
    minpoints_detected := minpoints_detected OR other IS DISTINCT FROM want;
    BEGIN
      EXECUTE format(as_lines, degrees_guarded) INTO other
        USING k.kind, k.point_metres, k.outline_metres, group_cap, publications;
    EXCEPTION WHEN data_exception THEN
      guard_refused := true;
    END;
  END LOOP;

  IF NOT degrees_detected THEN
    failures := failures || 'degrees: the statement run on WGS84 degrees equals the oracle, so these observations cannot detect that mistake'::text;
  END IF;
  IF NOT guard_refused THEN
    failures := failures || 'degrees: the SVY21 guard did not refuse WGS84 geometry for any kind'::text;
  END IF;
  IF NOT minpoints_detected THEN
    failures := failures || 'minpoints: the statement with minpoints := 3 equals the oracle, so these observations cannot detect that mistake'::text;
  END IF;

  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'FAIL poi candidates: %', array_to_string(failures, '; ');
  END IF;
  RAISE NOTICE 'POI candidates hold: the shipped statement equals the brute-force oracle for every kind (pairs: %), under six input orders; the degrees and minpoints mutants are detected',
    array_to_string(summary, ', ');
END
$verify$;

ROLLBACK;
