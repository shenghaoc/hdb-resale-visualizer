-- Coordinate-system verifier for the POI tables (.kiro/specs/poi-source-integration, R4.1 to R4.5, T2.2).
-- Requires sql/neon/002_poi_provenance.sql. READ ONLY: it reads no row of any table, creates nothing, and aborts up
-- front unless `transaction_read_only` is on. It runs in CI (tests/unit/poi-crs.test.ts, in-process PostgreSQL with
-- PostGIS) or on a disposable Neon fork that has 002. Never on a serving branch (R14.2): a read-only transaction
-- does not make a serving branch a place for verification.
--
--   psql "$DISPOSABLE_BRANCH_URL" -v ON_ERROR_STOP=1 -f sql/neon/verify_poi_crs.sql
--
-- sql/neon/verify_crs_contract.sql checks the general contract (axis order, label against conversion, units). This
-- file checks what the POI work adds: the admission box and its SVY21 image, the `poi_assert_svy21` guard, the
-- generated SVY21 columns, the 1 mm round trip and the official-record vectors. Each numbered block states the
-- mistake it guards against, shows that the mistake really produces a wrong answer on this PostGIS build (so the
-- case is not vacuous), and requires the guard to refuse it. Checks are IF ... THEN, not ASSERT, so they cannot be
-- switched off by `plpgsql.check_asserts`.
--
-- This file contains the forbidden forms on purpose; tests/unit/crs-contract.test.ts does not scan it.
BEGIN READ ONLY;

DO $verify$
DECLARE
  failures text[] := '{}';
  sg geometry := ST_SetSRID(ST_MakePoint(103.8198, 1.3521), 4326);
  far geometry := ST_SetSRID(ST_MakePoint(104.04, 1.47), 4326);
  sg_svy geometry := ST_Transform(ST_SetSRID(ST_MakePoint(103.8198, 1.3521), 4326), 3414);
  far_svy geometry := ST_Transform(ST_SetSRID(ST_MakePoint(104.04, 1.47), 4326), 3414);
  relabelled geometry := ST_SetSRID(ST_MakePoint(103.8198, 1.3521), 3414);  -- the mistake: degrees labelled SVY21
  image geometry;
  refused boolean;
  state text;
  clusters_degrees integer;
  clusters_metres integer;
  worst_round_trip_m double precision;
  round_trip_points integer;
  vector record;
  metres double precision;
BEGIN
  IF current_setting('transaction_read_only') <> 'on' THEN
    RAISE EXCEPTION 'verify_poi_crs.sql must run in a READ ONLY transaction';
  END IF;
  IF to_regprocedure('public.poi_assert_svy21(geometry)') IS NULL THEN
    RAISE EXCEPTION 'verify_poi_crs.sql needs sql/neon/002_poi_provenance.sql';
  END IF;

  -- 1. The guard's bounds are the SVY21 image of the admission box (lng 103.55..104.15, lat 1.15..1.47).
  -- The box edges are densified first: a projected edge is a curve, and its extreme need not be at a corner.
  image := ST_Transform(ST_Segmentize(ST_MakeEnvelope(103.55, 1.15, 104.15, 1.47, 4326), 0.001), 3414);
  IF floor(ST_XMin(image)) <> -3533 OR ceil(ST_XMax(image)) <> 63246
    OR floor(ST_YMin(image)) <> 14786 OR ceil(ST_YMax(image)) <> 50174 THEN
    failures := failures || format('1 image: ST_Transform puts the admission box at x %s..%s, y %s..%s, not -3533..63246, 14786..50174',
      floor(ST_XMin(image)), ceil(ST_XMax(image)), floor(ST_YMin(image)), ceil(ST_YMax(image)));
  END IF;
  -- Inside: the whole image and an ordinary point. Outside: two metres beyond each side of the rectangle.
  BEGIN
    PERFORM public.poi_assert_svy21(image), public.poi_assert_svy21(sg_svy);
  EXCEPTION WHEN OTHERS THEN
    failures := failures || format('1 image: the guard refuses a geometry inside the image: %s', SQLERRM);
  END;
  FOR vector IN SELECT * FROM (VALUES
      ('west', -3535::float8, 30000::float8), ('east', 63248, 30000),
      ('south', 30000, 14784), ('north', 30000, 50176)) AS v(side, x, y)
  LOOP
    BEGIN
      PERFORM public.poi_assert_svy21(ST_SetSRID(ST_Point(vector.x, vector.y), 3414));
      failures := failures || format('1 image: the guard accepts a point 2 m outside the %s side', vector.side);
    EXCEPTION WHEN data_exception THEN NULL;
    END;
  END LOOP;

  -- The image is not a rectangle in SVY21. At longitude 103.76 the northern edge (lat 1.47) projects to a northing
  -- below the rectangle's 50174, so a point 0.000001 degrees (about 0.11 m) north of the edge is inside the
  -- rectangle and outside the box. The guard accepts the edge and refuses the point beyond it.
  IF ST_Y(ST_Transform(ST_SetSRID(ST_MakePoint(103.76, 1.470001), 4326), 3414)) >= 50174 THEN
    failures := failures || '1 image: not vacuous check failed; (103.76, 1.470001) should be inside the rectangle'::text;
  END IF;
  BEGIN
    PERFORM public.poi_assert_svy21(ST_Transform(ST_SetSRID(ST_MakePoint(103.76, 1.47), 4326), 3414));
  EXCEPTION WHEN OTHERS THEN
    failures := failures || '1 image: the guard refuses a point on the northern edge of the admission box'::text;
  END;
  BEGIN
    PERFORM public.poi_assert_svy21(ST_Transform(ST_SetSRID(ST_MakePoint(103.76, 1.470001), 4326), 3414));
    failures := failures || '1 image: the guard accepts (103.76, 1.470001), inside the rectangle and outside the admission box'::text;
  EXCEPTION WHEN data_exception THEN NULL;
  END;

  -- 2. Longitude and latitude swapped: an error, never a row.
  BEGIN
    PERFORM ST_Transform(ST_SetSRID(ST_MakePoint(1.3521, 103.8198), 4326), 3414);
    failures := failures || '2 swap: ST_Transform accepted a latitude of 103.8198'::text;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  -- 3. SRID relabel: ST_SetSRID(point in degrees, 3414) is a label, not a conversion.
  IF ST_Distance(relabelled, sg_svy) < 40000 THEN
    failures := failures || '3 relabel: not vacuous check failed; the relabelled point should be tens of kilometres off'::text;
  END IF;
  BEGIN
    PERFORM public.poi_assert_svy21(relabelled);
    failures := failures || '3 relabel: the guard accepts degrees labelled as SVY21'::text;
  EXCEPTION WHEN data_exception THEN NULL;
  END;

  -- The reverse relabel: SVY21 metres labelled 4326. The numbers are inside the guard's bounds, so only the SRID
  -- check can refuse it.
  BEGIN
    PERFORM public.poi_assert_svy21(ST_SetSRID(sg_svy, 4326));
    failures := failures || '3 relabel: the guard accepts a geometry whose SRID is not 3414'::text;
  EXCEPTION WHEN data_exception THEN NULL;
  END;

  -- 4. Degrees passed as metres: on SRID 4326 geometry a radius of 50 is 50 degrees.
  IF NOT ST_DWithin(sg, far, 50) OR ST_DWithin(sg_svy, far_svy, 50)
    OR ST_Distance(sg_svy, far_svy) NOT BETWEEN 20000 AND 30000 THEN
    failures := failures || '4 units: not vacuous check failed; the two points should be about 28 km apart, "within 50" only in degrees'::text;
  END IF;
  BEGIN
    PERFORM ST_DWithin(public.poi_assert_svy21(sg), public.poi_assert_svy21(far), 50);
    failures := failures || '4 units: the guard lets ST_DWithin read 4326 geometry'::text;
  EXCEPTION WHEN data_exception THEN NULL;
  END;
  IF ST_DWithin(public.poi_assert_svy21(sg_svy), public.poi_assert_svy21(far_svy), 50) THEN
    failures := failures || '4 units: guarded ST_DWithin in SVY21 calls points 28 km apart "within 50 m"'::text;
  END IF;

  -- 5. DBSCAN with a metre value on 4326 geometry: eps = 400 degrees, so everything is one group.
  -- 169 points on a 0.005-degree grid (about 550 m apart) are 169 groups at 400 m and one group at 400 degrees.
  WITH grid AS (
    SELECT ST_SetSRID(ST_MakePoint(103.80 + i * 0.005, 1.30 + j * 0.005), 4326) AS point
    FROM generate_series(0, 12) AS i CROSS JOIN generate_series(0, 12) AS j
  ), labelled AS (
    SELECT ST_ClusterDBSCAN(point, 400, 1) OVER () AS in_degrees,
      ST_ClusterDBSCAN(public.poi_assert_svy21(ST_Transform(point, 3414)), 400, 1) OVER () AS in_metres
    FROM grid
  )
  SELECT count(DISTINCT in_degrees), count(DISTINCT in_metres) INTO clusters_degrees, clusters_metres FROM labelled;
  IF clusters_degrees <> 1 OR clusters_metres <> 169 THEN
    failures := failures || format('5 dbscan: expected 1 group in degrees and 169 in metres, got %s and %s', clusters_degrees, clusters_metres);
  END IF;
  BEGIN
    PERFORM ST_ClusterDBSCAN(public.poi_assert_svy21(point), 400, 1) OVER ()
    FROM (VALUES (sg), (far)) AS unprojected(point);
    failures := failures || '5 dbscan: the guard lets DBSCAN read 4326 geometry'::text;
  EXCEPTION WHEN data_exception THEN NULL;
  END;

  -- 6. Mixed SRIDs: an error, never a silent mix.
  BEGIN
    PERFORM ST_Distance(sg, sg_svy);
    failures := failures || '6 mixed: ST_Distance combined SRID 4326 with SRID 3414'::text;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%mixed SRID%' THEN
      failures := failures || format('6 mixed: unexpected error: %s', SQLERRM);
    END IF;
  END;

  -- 7. Offshore and foreign points. The box is not a land mask: open water inside it passes (a documented limit).
  -- A point north of the admission box is refused, also when it is inside the nearby request box (lat <= 1.55).
  BEGIN
    PERFORM public.poi_assert_svy21(ST_Transform(ST_SetSRID(ST_MakePoint(103.72, 1.17), 4326), 3414));
  EXCEPTION WHEN OTHERS THEN
    failures := failures || '7 offshore: a point inside the admission box was refused'::text;
  END;
  FOR vector IN SELECT * FROM (VALUES (103.76::float8, 1.50::float8), (103.76, 1.60), (103.50, 1.30), (104.20, 1.30), (103.80, 1.10)) AS v(lng, lat)
  LOOP
    BEGIN
      PERFORM public.poi_assert_svy21(ST_Transform(ST_SetSRID(ST_MakePoint(vector.lng, vector.lat), 4326), 3414));
      failures := failures || format('7 offshore: the guard accepts (%s, %s), outside the admission box', vector.lng, vector.lat);
    EXCEPTION WHEN data_exception THEN NULL;
    END;
  END LOOP;

  -- 8. Round trip WGS84 -> SVY21 -> WGS84, measured in SVY21 metres, over a grid that covers the admission box.
  SELECT count(*), max(ST_Distance(svy, ST_Transform(ST_Transform(svy, 4326), 3414)))
    INTO round_trip_points, worst_round_trip_m
  FROM (
    SELECT ST_Transform(ST_SetSRID(ST_MakePoint(103.55 + i * 0.02, 1.15 + j * 0.02), 4326), 3414) AS svy
    FROM generate_series(0, 30) AS i CROSS JOIN generate_series(0, 16) AS j
  ) AS grid;
  IF round_trip_points <> 527 OR worst_round_trip_m IS NULL OR worst_round_trip_m > 0.001 THEN
    failures := failures || format('8 round trip: worst %s m over %s points (limit 0.001 m)', worst_round_trip_m, round_trip_points);
  END IF;

  -- 9. Official-record vectors: the SVY21 attributes a source publishes beside its WGS84 geometry (R4.3).
  -- `swapped` marks the record whose two attributes are exchanged in the source; the geometry wins.
  FOR vector IN SELECT * FROM (VALUES
      ('NEA hawker 119477', 103.80036727142618::float8, 1.3069001323584224::float8, 24332.82477688::float8, 32135.91866726::float8, 0.05::float8, false),
      ('NParks 120001', 103.7842062105903, 1.3137632887404946, 22534.26299996, 32894.84093008, 0.05, false),
      ('centre of the island', 103.8198, 1.3521, 26495.534871, 37133.868476, 0.001, false),
      ('NEA hawker 119460', 103.77521471437525, 1.340787915768994, 35883.10858126, 21533.66534254, 0.05, true)
    ) AS v(label, lng, lat, attr_x, attr_y, tolerance, swapped)
  LOOP
    metres := ST_Distance(
      ST_Transform(ST_SetSRID(ST_MakePoint(vector.lng, vector.lat), 4326), 3414),
      ST_SetSRID(ST_Point(vector.attr_x, vector.attr_y), 3414));
    IF vector.swapped THEN
      IF metres <= vector.tolerance OR ST_Distance(
          ST_Transform(ST_SetSRID(ST_MakePoint(vector.lng, vector.lat), 4326), 3414),
          ST_SetSRID(ST_Point(vector.attr_y, vector.attr_x), 3414)) > vector.tolerance THEN
        failures := failures || format('9 vectors: %s should match its geometry only with its attributes exchanged (as given: %s m)', vector.label, metres);
      END IF;
    ELSIF metres > vector.tolerance THEN
      failures := failures || format('9 vectors: %s is %s m from its attributes (limit %s m)', vector.label, metres, vector.tolerance);
    END IF;
  END LOOP;

  -- 10. The stored SVY21 columns are typed 3414 and generated by ST_Transform, never labelled (R4.1).
  IF (SELECT count(*) FROM pg_attribute AS a
      JOIN pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = 'public.poi_observation'::regclass
        AND a.attname IN ('loc_svy21', 'footprint_svy21') AND a.attgenerated = 's'
        AND format_type(a.atttypid, a.atttypmod) LIKE 'geometry(%,3414)'
        AND pg_get_expr(d.adbin, d.adrelid) ILIKE '%st_transform(%3414)%'
        AND pg_get_expr(d.adbin, d.adrelid) !~* 'st_makepoint\([^)]*\), *3414\)') <> 2 THEN
    failures := failures || '10 columns: loc_svy21 and footprint_svy21 must be geometry(...,3414) generated by ST_Transform'::text;
  END IF;

  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'FAIL poi crs (%): %', cardinality(failures), array_to_string(failures, '; ');
  END IF;
  RAISE NOTICE 'POI CRS contract holds: guard bounds equal the ST_Transform image of the admission box; relabel, degrees-as-metres, DBSCAN-in-degrees and mixed SRIDs refused; round trip worst % m over % points; official vectors within tolerance',
    worst_round_trip_m, round_trip_points;
END
$verify$;

ROLLBACK;
