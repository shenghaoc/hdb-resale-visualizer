import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { parseNearbyPlacesRequest } from "../../shared/nearby-places";
import {
  checkWgs84Point,
  compareSvy21Attributes,
  exceedsSvy21MismatchShare,
  SVY21_ATTRIBUTE_TOLERANCE_M,
  SVY21_ROUND_TRIP_TOLERANCE_M,
  wgs84ToSvy21,
} from "../../shared/poi/crs";
import {
  isInsideAdmissionBox,
  isInsideSvy21Image,
  POI_ADMISSION_BOX,
  POI_SVY21_IMAGE_BOUNDS,
} from "../../shared/poi/region";
import {
  createNeonBranchFixture,
  mutate,
  neonSql,
  POSTGIS_TEST_TIMEOUT_MS,
  type PostgisDb,
} from "../helpers/poiPostgis";

/**
 * The POI coordinate-system contract (.kiro/specs/poi-source-integration, R4): the adversarial cases of R4.5 on
 * the TypeScript side (`shared/poi/crs.ts`, `shared/poi/region.ts`) and on the PostGIS side
 * (`sql/neon/verify_poi_crs.sql`, run whole on PostgreSQL with PostGIS in process). The two sides are also held
 * to each other: the TypeScript projection against `ST_Transform`, and the constants against the migration.
 */
vi.setConfig({ testTimeout: POSTGIS_TEST_TIMEOUT_MS, hookTimeout: POSTGIS_TEST_TIMEOUT_MS });

const MIGRATION = neonSql("002_poi_provenance.sql");
const VERIFIER = neonSql("verify_poi_crs.sql");

/** SVY21 attributes that two official records publish beside their WGS84 geometry (analysis of PR #428). */
const NEA_119477 = {
  geometry: { lng: 103.80036727142618, lat: 1.3069001323584224 },
  attributes: { x: 24332.82477688, y: 32135.91866726 },
};
const NPARKS_120001 = {
  geometry: { lng: 103.7842062105903, lat: 1.3137632887404946 },
  attributes: { x: 22534.26299996, y: 32894.84093008 },
};
/**
 * NEA 119460 publishes its two SVY21 attributes exchanged. The analysis records the attributes and the SVY21
 * position of the geometry (X 21533.6653, Y 35883.1086), not the geometry's degrees; the degrees here are that
 * position converted back with PostGIS (`ST_Transform(..., 4326)`), so this is a reconstruction of the record.
 */
const NEA_119460 = {
  geometry: { lng: 103.77521471437525, lat: 1.340787915768994 },
  attributes: { x: 35883.10858126, y: 21533.66534254 },
};

describe("shared/poi/region.ts", () => {
  const request = (lat: number, lng: number) =>
    parseNearbyPlacesRequest(new URL(`https://x.invalid/api/nearby-places?lat=${lat}&lng=${lng}`))
      .ok;

  it("shares its longitude and southern bounds with the nearby request box, and stops further south in the north", () => {
    const { minLng, maxLng, minLat, maxLat } = POI_ADMISSION_BOX;
    const step = 0.0001;
    // West, east and south: the request box and the admission box turn at the same value.
    for (const [lat, lng, inside] of [
      [1.3, minLng, true],
      [1.3, minLng - step, false],
      [1.3, maxLng, true],
      [1.3, maxLng + step, false],
      [minLat, 103.8, true],
      [minLat - step, 103.8, false],
    ] as const) {
      expect(request(lat, lng), `request ${lat},${lng}`).toBe(inside);
      expect(isInsideAdmissionBox(lng, lat), `admission ${lat},${lng}`).toBe(inside);
    }
    // North: 1.47 against the request box's 1.55.
    expect(isInsideAdmissionBox(103.8, maxLat)).toBe(true);
    expect(isInsideAdmissionBox(103.8, maxLat + step)).toBe(false);
    expect(request(maxLat + step, 103.8)).toBe(true);
    expect(request(1.55, 103.8)).toBe(true);
    expect(request(1.55 + step, 103.8)).toBe(false);
  });

  it("is a box, not a land mask: open water inside it passes, and that limit is stated", () => {
    expect(isInsideAdmissionBox(103.72, 1.17)).toBe(true);
    expect(isInsideAdmissionBox(103.76, 1.6)).toBe(false);
  });

  it("refuses values that are not finite numbers", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(isInsideAdmissionBox(bad, 1.3)).toBe(false);
      expect(isInsideAdmissionBox(103.8, bad)).toBe(false);
      expect(isInsideSvy21Image(bad, 30000)).toBe(false);
      expect(isInsideSvy21Image(30000, bad)).toBe(false);
    }
  });

  it("the SVY21 image contains the projection of every point on the box's edge, and not much more", () => {
    const { minLng, maxLng, minLat, maxLat } = POI_ADMISSION_BOX;
    const edge: [number, number][] = [];
    for (let i = 0; i <= 600; i++) {
      const lng = minLng + ((maxLng - minLng) * i) / 600;
      const lat = minLat + ((maxLat - minLat) * i) / 600;
      edge.push([lng, minLat], [lng, maxLat], [minLng, lat], [maxLng, lat]);
    }
    const projected = edge.map(([lng, lat]) => wgs84ToSvy21(lng, lat));
    for (const point of projected) expect(isInsideSvy21Image(point.x, point.y)).toBe(true);
    // Each bound is within a metre of the extreme of the projected edge (it is that extreme, rounded outwards).
    expect(POI_SVY21_IMAGE_BOUNDS.minX).toBe(Math.floor(Math.min(...projected.map((p) => p.x))));
    expect(POI_SVY21_IMAGE_BOUNDS.maxX).toBe(Math.ceil(Math.max(...projected.map((p) => p.x))));
    expect(POI_SVY21_IMAGE_BOUNDS.minY).toBe(Math.floor(Math.min(...projected.map((p) => p.y))));
    expect(POI_SVY21_IMAGE_BOUNDS.maxY).toBe(Math.ceil(Math.max(...projected.map((p) => p.y))));
    // Degrees mistaken for SVY21 metres, and SVY21 metres mistaken for degrees, are both far outside.
    expect(isInsideSvy21Image(103.8198, 1.3521)).toBe(false);
    expect(isInsideAdmissionBox(26495.53, 37133.87)).toBe(false);
  });
});

describe("shared/poi/crs.ts", () => {
  it("projects the centre-of-island vector to the PROJ value within a millimetre", () => {
    const { x, y } = wgs84ToSvy21(103.8198, 1.3521);
    expect(Math.hypot(x - 26495.534871, y - 37133.868476)).toBeLessThan(
      SVY21_ROUND_TRIP_TOLERANCE_M,
    );
  });

  it("puts the projection origin at the false easting and northing", () => {
    const origin = wgs84ToSvy21(103 + 50 / 60, 1 + 22 / 60);
    expect(origin.x).toBeCloseTo(28001.642, 6);
    expect(origin.y).toBeCloseTo(38744.572, 6);
  });

  it("matches the two official records within 0.05 m, with no flag", () => {
    for (const record of [NEA_119477, NPARKS_120001]) {
      const check = compareSvy21Attributes(record.geometry, record.attributes);
      expect(check.flag).toBeNull();
      expect(check.metres).toBeLessThan(SVY21_ATTRIBUTE_TOLERANCE_M);
    }
  });

  it("flags NEA 119460 as COORD_ATTR_SWAPPED: its attributes match only when exchanged", () => {
    const check = compareSvy21Attributes(NEA_119460.geometry, NEA_119460.attributes);
    expect(check.flag).toBe("COORD_ATTR_SWAPPED");
    expect(check.metres).toBeLessThan(SVY21_ATTRIBUTE_TOLERANCE_M);
    // Not vacuous: as given, the pair is kilometres from the geometry.
    const projected = wgs84ToSvy21(NEA_119460.geometry.lng, NEA_119460.geometry.lat);
    expect(
      Math.hypot(NEA_119460.attributes.x - projected.x, NEA_119460.attributes.y - projected.y),
    ).toBeGreaterThan(10_000);
  });

  it("flags a difference above 0.05 m with its metres, and tells it from a swap", () => {
    const { geometry, attributes } = NEA_119477;
    const within = compareSvy21Attributes(geometry, { x: attributes.x + 0.04, y: attributes.y });
    expect(within.flag).toBeNull();
    const beyond = compareSvy21Attributes(geometry, { x: attributes.x + 0.06, y: attributes.y });
    expect(beyond.flag).toBe("COORD_ATTR_MISMATCH");
    expect(beyond.metres).toBeCloseTo(0.06, 3);
    const far = compareSvy21Attributes(geometry, { x: attributes.x + 250, y: attributes.y - 120 });
    expect(far).toEqual({
      flag: "COORD_ATTR_MISMATCH",
      metres: expect.closeTo(Math.hypot(250, 120), 3),
    });
    expect(compareSvy21Attributes(geometry, { x: Number.NaN, y: attributes.y }).flag).toBe(
      "COORD_ATTR_MISMATCH",
    );
  });

  it("degrees passed where SVY21 metres belong are a mismatch, never a match", () => {
    const { geometry } = NEA_119477;
    expect(compareSvy21Attributes(geometry, { x: geometry.lng, y: geometry.lat }).flag).toBe(
      "COORD_ATTR_MISMATCH",
    );
    expect(compareSvy21Attributes(geometry, { x: geometry.lat, y: geometry.lng }).flag).toBe(
      "COORD_ATTR_MISMATCH",
    );
  });

  it("validates a point: finite, inside the box, and a swapped pair is named as swapped", () => {
    expect(checkWgs84Point(103.8198, 1.3521)).toEqual({ ok: true });
    expect(checkWgs84Point(1.3521, 103.8198)).toEqual({ ok: false, reason: "LNG_LAT_SWAPPED" });
    expect(checkWgs84Point(103.76, 1.6)).toEqual({ ok: false, reason: "OUTSIDE_ADMISSION_BOX" });
    expect(checkWgs84Point(1.6, 103.76)).toEqual({ ok: false, reason: "OUTSIDE_ADMISSION_BOX" });
    // SVY21 metres labelled as degrees.
    expect(checkWgs84Point(26495.53, 37133.87)).toEqual({
      ok: false,
      reason: "OUTSIDE_ADMISSION_BOX",
    });
    expect(checkWgs84Point(Number.NaN, 1.3)).toEqual({ ok: false, reason: "NOT_FINITE" });
    expect(checkWgs84Point(103.8, Number.POSITIVE_INFINITY)).toEqual({
      ok: false,
      reason: "NOT_FINITE",
    });
  });

  it("quarantines above a tenth of rows with mismatching attributes, not at a tenth", () => {
    expect(exceedsSvy21MismatchShare(10, 100)).toBe(false);
    expect(exceedsSvy21MismatchShare(11, 100)).toBe(true);
    expect(exceedsSvy21MismatchShare(0, 0)).toBe(false);
  });
});

describe("PostGIS side", () => {
  let before: PostgisDb;
  let migrated: PostgisDb;

  beforeAll(async () => {
    before = await createNeonBranchFixture();
    migrated = await before.fork();
    await migrated.run(MIGRATION);
  });
  afterAll(async () => {
    await migrated?.close();
    await before?.close();
  });

  it("sql/neon/verify_poi_crs.sql passes on the migration", async () => {
    const notices: string[] = [];
    await migrated.db.exec(VERIFIER, { onNotice: (notice) => notices.push(notice.message ?? "") });
    expect(notices.join("\n")).toMatch(/POI CRS contract holds: .* over 527 points/);
  });

  it("only runs in a READ ONLY transaction, and writes nothing", async () => {
    expect(VERIFIER).toMatch(/^BEGIN READ ONLY;$/m);
    expect(VERIFIER.trimEnd().endsWith("\nROLLBACK;")).toBe(true);
    expect(VERIFIER.replace(/--.*$/gm, "")).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|TRUNCATE|GRANT|COPY)\b/i,
    );
    await expect(migrated.run(mutate(VERIFIER, "BEGIN READ ONLY;", "BEGIN;"))).rejects.toThrow(
      "must run in a READ ONLY transaction",
    );
  });

  it("needs migration 002", async () => {
    await expect(before.run(VERIFIER)).rejects.toThrow("needs sql/neon/002_poi_provenance.sql");
  });

  /**
   * The guard has two tests, and the second (the region) also refuses what the first (SRID and rectangle) refuses.
   * A mutant of the first test is therefore applied to a guard whose region test is already off, so that the case
   * shows what the first test alone is for.
   */
  const REGION_TEST = "  envelope := Box2D(ST_Transform(g, 4326));";
  const WITHOUT_REGION_TEST = mutate(
    MIGRATION,
    REGION_TEST,
    "  envelope := Box2D(ST_SetSRID(ST_MakePoint(103.8, 1.3), 4326));",
  );
  /** The migration with one coordinate rule broken, and the numbered case that must then report it. */
  const MUTANT_MIGRATIONS: [string, string, string, string][] = [
    [
      "a guard that does not check the SRID",
      "  IF ST_SRID(g) <> 3414 THEN",
      "  IF false THEN",
      "3 relabel: the guard accepts a geometry whose SRID is not 3414",
    ],
    [
      "a guard with no southern bound (degrees labelled SVY21 pass)",
      "    OR ST_YMin(envelope) < 14786 OR ST_YMax(envelope) > 50174 THEN",
      "    OR ST_YMax(envelope) > 50174 THEN",
      "3 relabel: the guard accepts degrees labelled as SVY21",
    ],
    [
      "a guard whose bounds are the nearby request box's (lat up to 1.55)",
      "    OR ST_YMin(envelope) < 14786 OR ST_YMax(envelope) > 50174 THEN",
      "    OR ST_YMin(envelope) < 14786 OR ST_YMax(envelope) > 59020 THEN",
      "7 offshore: the guard accepts (103.76, 1.5), outside the admission box",
    ],
    [
      "a guard that tests only the enclosing rectangle",
      "    OR ST_YMin(envelope) < 1.15 - 1e-8 OR ST_YMax(envelope) > 1.47 + 1e-8 THEN",
      "    OR ST_YMin(envelope) < 1.15 - 1e-8 THEN",
      "1 image: the guard accepts (103.76, 1.470001), inside the rectangle and outside the admission box",
    ],
    [
      "a stored SVY21 column that is a relabel (ST_SetSRID(..., 3414))",
      "      THEN ST_Transform(ST_SetSRID(ST_MakePoint(lng,lat),4326),3414) END) STORED,",
      "      THEN ST_SetSRID(ST_MakePoint(lng,lat),3414) END) STORED,",
      "10 columns: loc_svy21 and footprint_svy21 must be geometry(...,3414) generated by ST_Transform",
    ],
  ];
  it.each(MUTANT_MIGRATIONS)("the verifier refuses %s", async (_name, from, to, report) => {
    const mutant = await before.fork();
    try {
      const base =
        from.includes("1e-8") || from.includes("STORED") ? MIGRATION : WITHOUT_REGION_TEST;
      await mutant.run(mutate(base, from, to));
      await expect(mutant.run(VERIFIER)).rejects.toThrow(report);
    } finally {
      await mutant.close();
    }
  });

  it("refuses a round trip that is a metre off, and an official vector moved by 10 cm", async () => {
    // The verifier's own measurements can fail: perturb what it measures, not its limits.
    await expect(
      migrated.run(
        mutate(
          VERIFIER,
          "max(ST_Distance(svy, ST_Transform(ST_Transform(svy, 4326), 3414)))",
          "max(ST_Distance(svy, ST_Translate(ST_Transform(ST_Transform(svy, 4326), 3414), 1, 0)))",
        ),
      ),
    ).rejects.toThrow("8 round trip: worst 1");
    await expect(
      migrated.run(mutate(VERIFIER, "24332.82477688::float8", "24332.92477688::float8")),
    ).rejects.toThrow("9 vectors: NEA hawker 119477 is 0.09");
    await expect(
      migrated.run(
        mutate(
          VERIFIER,
          "35883.10858126, 21533.66534254, 0.05, true",
          "21533.66534254, 35883.10858126, 0.05, true",
        ),
      ),
    ).rejects.toThrow(
      "9 vectors: NEA hawker 119460 should match its geometry only with its attributes exchanged",
    );
  });

  it("the TypeScript projection agrees with ST_Transform within a millimetre across the admission box", async () => {
    const { minLng, maxLng, minLat, maxLat } = POI_ADMISSION_BOX;
    const points: [number, number][] = [];
    for (let i = 0; i <= 24; i++)
      for (let j = 0; j <= 16; j++)
        points.push([minLng + ((maxLng - minLng) * i) / 24, minLat + ((maxLat - minLat) * j) / 16]);
    for (const record of [NEA_119477, NPARKS_120001, NEA_119460])
      points.push([record.geometry.lng, record.geometry.lat]);
    const transformed = await migrated.rows<{ x: number; y: number }>(
      `SELECT ST_X(svy) AS x, ST_Y(svy) AS y
       FROM unnest($1::float8[], $2::float8[]) WITH ORDINALITY AS p(lng, lat, n)
       CROSS JOIN LATERAL (SELECT ST_Transform(ST_SetSRID(ST_MakePoint(p.lng, p.lat), 4326), 3414) AS svy) AS t
       ORDER BY p.n`,
      [points.map(([lng]) => lng), points.map(([, lat]) => lat)],
    );
    expect(transformed).toHaveLength(points.length);
    const worst = Math.max(
      ...points.map(([lng, lat], index) => {
        const mine = wgs84ToSvy21(lng, lat);
        return Math.hypot(mine.x - transformed[index].x, mine.y - transformed[index].y);
      }),
    );
    expect(worst).toBeLessThan(SVY21_ROUND_TRIP_TOLERANCE_M);
    // Not vacuous: a projection with the wrong origin latitude (1.36 instead of 1°22') is about 740 m off.
    const wrongOrigin = wgs84ToSvy21(103.8198, 1.3521 + (1 + 22 / 60 - 1.36));
    expect(
      Math.hypot(wrongOrigin.x - transformed[0].x, wrongOrigin.y - transformed[0].y),
    ).toBeGreaterThan(100);
  });

  it("the guard's bounds in the migration are the constants of shared/poi/region.ts", () => {
    const { minX, maxX, minY, maxY } = POI_SVY21_IMAGE_BOUNDS;
    expect(MIGRATION).toContain(
      `IF ST_XMin(envelope) < ${minX} OR ST_XMax(envelope) > ${maxX}\n    OR ST_YMin(envelope) < ${minY} OR ST_YMax(envelope) > ${maxY} THEN`,
    );
    expect(VERIFIER).toContain(
      `floor(ST_XMin(image)) <> ${minX} OR ceil(ST_XMax(image)) <> ${maxX}\n    OR floor(ST_YMin(image)) <> ${minY} OR ceil(ST_YMax(image)) <> ${maxY}`,
    );
  });

  it("an observation's stored SVY21 point is where the TypeScript projection puts it", async () => {
    const loaded = await migrated.fork();
    try {
      await loaded.db.exec(`
        INSERT INTO public.poi_source (source_id, publisher, dataset_id, landing_page_url, licence_id, licence_text_url,
          licence_class, attribution, independence_group, anchor_rank, access_method, declared_crs, position_method,
          record_key_spec, admission_status)
        VALUES ('fixture', 'Fixture', 'd', 'https://example.invalid/d', 'SODL-1.0', 'https://example.invalid/l',
          'attribution', 'Fixture', 'fixture', 1, 'anonymous-download', 'EPSG:4326', 'source-point', 'OBJECTID', 'admitted');
        INSERT INTO public.poi_publication (publication_id, source_id, content_sha256, retrieved_at, record_count, status)
        VALUES (repeat('a', 64), 'fixture', repeat('b', 64), '2026-12-01T00:00:00Z', 1, 'staged');
        INSERT INTO public.poi_observation (observation_id, record_id, publication_id, source_id, kind,
          source_record_key, label_kind, lifecycle, lng, lat, position_method, admission, licence_class)
        VALUES (repeat('c', 64), repeat('d', 64), repeat('a', 64), 'fixture', 'hawker_centre', '119477', 'name',
          'operational', ${NEA_119477.geometry.lng}, ${NEA_119477.geometry.lat}, 'source-point', 'included', 'attribution');
      `);
      const [stored] = await loaded.rows<{ x: number; y: number; srid: number }>(
        "SELECT ST_X(loc_svy21) AS x, ST_Y(loc_svy21) AS y, ST_SRID(loc_svy21) AS srid FROM public.poi_observation",
      );
      expect(stored.srid).toBe(3414);
      expect(
        Math.hypot(stored.x - NEA_119477.attributes.x, stored.y - NEA_119477.attributes.y),
      ).toBeLessThan(SVY21_ATTRIBUTE_TOLERANCE_M);
    } finally {
      await loaded.close();
    }
  });
});
