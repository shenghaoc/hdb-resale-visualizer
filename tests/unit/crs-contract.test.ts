import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { POI_CANDIDATE_SQL } from "../../shared/poi/candidates";
import { NEARBY_SPATIAL_SQL, queryNearbyPlaces } from "../../worker/nearby-spatial-query";
import { callsOf, crsViolations, geographyColumns, svy21Columns } from "../helpers/crsSqlScanner";

/**
 * Static guard for the coordinate-system contract (.kiro/specs/geospatial-programme, R1). It reads SQL text, so it is
 * cheap enough for CI, which has no PostGIS. `sql/neon/verify_crs_contract.sql` is the executable counterpart.
 */

/**
 * PostGIS in any spelling PostgreSQL accepts: a function call in either case, a cast to a spatial type, or the
 * nearest-neighbour operator.
 */
const POSTGIS_SYNTAX = /\bST_[a-z0-9_]+\s*\(|::\s*geo(?:graphy|metry)\b|<->/i;
/**
 * The modules that may hold PostGIS: the Worker's nearby query, and the build-time POI candidate statement, which
 * runs on SVY21 geometry and is compared with its oracle by sql/neon/verify_poi_candidates.sql.
 */
const POSTGIS_MODULES = ["shared/poi/candidates.ts", "worker/nearby-spatial-query.ts"];
/** Verifiers that hold the forbidden forms as the mistakes they prove are refused. */
const CONTRACT_VERIFIERS = ["verify_crs_contract.sql", "verify_poi_crs.sql"];
const SOURCE_ROOTS = ["functions", "scripts", "shared", "src", "worker"];

const repoRoot = process.cwd();
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

describe("coordinate-system contract (static)", () => {
  const sqlFiles = walk(join(repoRoot, "sql/neon")).filter((f) => f.endsWith(".sql"));
  const migrations = sqlFiles.filter((f) => /\/\d{3}_[^/]+\.sql$/.test(f));
  const declaredGeography = geographyColumns(
    readFileSync(join(repoRoot, "sql/neon/001_postgis_nearby.sql"), "utf8"),
  );
  /** Columns a numbered migration types as SVY21 geometry: the only bare names planar functions may read. */
  const declaredSvy21 = new Set(
    migrations.flatMap((f) => [...svy21Columns(readFileSync(f, "utf8"))]),
  );

  it("holds for the migration, the verifiers and the shipped nearby query", () => {
    const subjects: [string, string][] = [
      ...sqlFiles
        // The two contract verifiers demonstrate the forbidden forms on purpose.
        .filter((f) => !CONTRACT_VERIFIERS.some((name) => f.endsWith(name)))
        .map((f): [string, string] => [relative(repoRoot, f), readFileSync(f, "utf8")]),
      ["worker/nearby-spatial-query.ts (NEARBY_SPATIAL_SQL)", NEARBY_SPATIAL_SQL],
      ["shared/poi/candidates.ts (POI_CANDIDATE_SQL)", POI_CANDIDATE_SQL],
    ];
    expect(subjects.length).toBeGreaterThan(3);
    expect([...declaredGeography]).toEqual(["location"]);
    expect([...declaredSvy21].sort()).toEqual(["footprint_svy21", "loc_svy21"]);
    for (const [name, sql] of subjects)
      expect(crsViolations(sql, declaredGeography, declaredSvy21), name).toEqual([]);
  });

  it("finds PostGIS only in the migration scripts and the Worker's spatial query", () => {
    const withPostgis = SOURCE_ROOTS.flatMap((dir) => walk(join(repoRoot, dir)))
      .filter(
        (f) =>
          /\.(ts|tsx|mts|mjs|js)$/.test(f) &&
          !/\.(test|spec)\./.test(f) &&
          !f.includes("__tests__"),
      )
      .filter((f) => POSTGIS_SYNTAX.test(readFileSync(f, "utf8")))
      .map((f) => relative(repoRoot, f));
    // Exactly these: every other module is scanned too, and the scan is shown to find the modules it allows.
    expect(withPostgis.sort()).toEqual(POSTGIS_MODULES);
  });

  it.each([
    ["an upper-case call", "SELECT ST_Distance(a, b)"],
    ["a lower-case call", "select st_distance(a, b)"],
    ["a call with a digit in its name", "SELECT st_3ddistance (a, b)"],
    ["a geography cast", "SELECT value::geography"],
    ["a geometry cast", "SELECT value :: geometry"],
    ["the nearest-neighbour operator", "ORDER BY a.location <-> b.location"],
  ])("recognises %s as PostGIS", (_name, text) => {
    expect(POSTGIS_SYNTAX.test(text)).toBe(true);
  });

  it("does not take ordinary code for PostGIS", () => {
    expect(
      POSTGIS_SYNTAX.test("const first_name = test_helper(a) < -b > c; // geometry of the map"),
    ).toBe(false);
  });

  it("binds latitude first and longitude second, which is what the SQL's $1 and $2 assume", async () => {
    let params: readonly unknown[] = [];
    await queryNearbyPlaces(
      async (_sql, bound) => {
        params = bound;
        return [];
      },
      { lat: 1.3521, lng: 103.8198, radiusMeters: 500, limit: 25, kinds: ["mrt_exit"] },
    );
    expect(params.slice(0, 2)).toEqual([1.3521, 103.8198]);
    expect(NEARBY_SPATIAL_SQL).toMatch(
      /ST_MakePoint\(\$2::double precision,\$1::double precision\)/,
    );
  });

  it("ships an executable verifier that writes nothing", () => {
    const text = readFileSync(join(repoRoot, "sql/neon/verify_crs_contract.sql"), "utf8");
    expect(text).toContain("ASSERT");
    // It turns assertions on and proves one fires before it relies on any (plpgsql.check_asserts = off skips them).
    expect(text).toContain("set_config('plpgsql.check_asserts', 'on', true)");
    expect(text).toContain("WHEN assert_failure THEN");
    expect(text.indexOf("WHEN assert_failure THEN")).toBeLessThan(text.indexOf("-- 1. Axis order"));
    expect(text.replace(/--.*$/gm, "")).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|TRUNCATE|GRANT|COPY)\b/i,
    );
  });

  describe("the scanner catches the mistakes the contract forbids", () => {
    it.each([
      [
        "a longitude/latitude swap",
        "SELECT ST_SetSRID(ST_MakePoint(lat, lng), 4326)",
        "ST_MakePoint",
      ],
      [
        "a relabel instead of a conversion",
        "SELECT ST_SetSRID(ST_Transform(g, 3414), 4326)",
        "ST_SetSRID is a label",
      ],
      [
        "a relabel to a projected system",
        "SELECT ST_SetSRID(ST_MakePoint(lng, lat), 3414)",
        "ST_SetSRID is a label",
      ],
      ["a conversion to another system", "SELECT ST_Transform(g, 4269)", "ST_Transform may target"],
      [
        "degrees used as metres",
        "SELECT 1 WHERE ST_DWithin(a.geom, b.geom, 500)",
        "must compare geography",
      ],
      [
        "a distance on bare geometry",
        "SELECT ST_Distance(a.geom, b.geom)",
        "must compare geography",
      ],
      [
        "geography columns cast back to geometry",
        "WITH center AS (SELECT x::geography AS point) SELECT 1 WHERE ST_DWithin(p.location::geometry, center.point::geometry, 500)",
        "must compare geography",
      ],
      [
        "a geometry column whose name contains location",
        "SELECT ST_Distance(a.location_geom, b.location_geom)",
        "must compare geography",
      ],
      [
        "one geography operand and one geometry operand",
        "SELECT ST_Distance(p.location, q.geom)",
        "must compare geography",
      ],
      [
        "a name that no declaration types as geography",
        "SELECT 1 WHERE ST_DWithin(p.location, c.point, 500)",
        "must compare geography",
      ],
      [
        "a planar distance on a geometry column that is not typed 3414",
        "SELECT 1 WHERE ST_DWithin(a.geom, b.loc_svy21, 400)",
        "or two SVY21 geometries",
      ],
      [
        "a geodesic operand mixed with a planar one",
        "SELECT ST_Distance(p.location, o.loc_svy21)",
        "or two SVY21 geometries",
      ],
      [
        "DBSCAN on a geography column (eps would be degrees after the implicit cast)",
        "SELECT ST_ClusterDBSCAN(o.location::geometry, 400, 1) OVER ()",
        "ST_ClusterDBSCAN is planar",
      ],
      [
        "DBSCAN on a point that was relabelled instead of transformed",
        "SELECT ST_ClusterDBSCAN(ST_Transform(o.g, 4326), 400, 1) OVER ()",
        "ST_ClusterDBSCAN is planar",
      ],
      ["an area in square degrees", "SELECT ST_Area(o.footprint)", "ST_Area must measure"],
      [
        "containment decided on 4326 geometry",
        "SELECT 1 WHERE ST_Contains(o.footprint, p.location::geometry)",
        "ST_Contains must compare two SVY21 geometries",
      ],
      [
        "an intersection of a geography with a geometry",
        "SELECT 1 WHERE ST_Intersects(o.location, o.footprint)",
        "ST_Intersects must compare two SVY21 geometries",
      ],
      [
        "containment decided on geography",
        "SELECT 1 WHERE ST_Covers(o.footprint::geography, o.location)",
        "ST_Covers must compare two SVY21 geometries",
      ],
      [
        "a geometry-only distance variant on 4326 geometry",
        "SELECT 1 WHERE ST_3DDWithin(a.footprint, b.footprint, 150)",
        "ST_3DDWithin is planar",
      ],
      ["a buffer on geography", "SELECT ST_Buffer(o.location, 50)", "ST_Buffer is planar"],
      [
        "a 4326 expression given the name of an SVY21 column",
        "WITH p AS (SELECT location::geometry AS loc_svy21 FROM public.poi_observation) SELECT ST_DWithin(a.loc_svy21, b.loc_svy21, 150) FROM p a CROSS JOIN p b",
        "an alias may reuse the SVY21 column name loc_svy21 only for SVY21 geometry, found location::geometry AS loc_svy21",
      ],
    ])("%s", (_name, sql, message) => {
      expect(
        crsViolations(sql, new Set(["location"]), new Set(["loc_svy21", "footprint_svy21"])).join(
          "\n",
        ),
      ).toContain(message);
    });

    it("reads a comma or parenthesis inside a quoted identifier or a literal as text", () => {
      expect(callsOf('SELECT ST_Transform("source,geom", 3414)', "ST_Transform")).toEqual([
        ['"source,geom"', "3414"],
      ]);
      expect(callsOf("SELECT f('a)b', 'it''s, fine', x)", "f")).toEqual([
        ["'a)b'", "'it''s, fine'", "x"],
      ]);
      expect(
        crsViolations('SELECT ST_Transform("source,geom", 3414), ST_Transform(g, 3414)'),
      ).toEqual([]);
    });

    it("accepts planar work on SVY21 geometry: typed columns, ST_Transform(..., 3414) and the guard", () => {
      expect(
        crsViolations(
          "WITH p AS (SELECT o.id, o.loc_svy21 AS loc_svy21, ST_Transform(o.footprint, 3414) AS footprint_svy21 FROM public.poi_observation o) SELECT ST_ClusterDBSCAN(o.loc_svy21, 400, 1) OVER (), ST_Area(o.footprint_svy21), ST_DWithin(a.loc_svy21, ST_Transform(b.g, 3414), 400), ST_Distance(public.poi_assert_svy21(a.g), poi_assert_svy21(b.g)), ST_Covers(o.footprint_svy21, o.loc_svy21), ST_3DDWithin(a.loc_svy21, b.loc_svy21, 150), ST_Buffer(o.loc_svy21, 50)",
          new Set(["location"]),
          new Set(["loc_svy21", "footprint_svy21"]),
        ),
      ).toEqual([]);
    });

    it("accepts the forms the contract allows", () => {
      expect(
        crsViolations(
          "WITH c AS (SELECT ST_SetSRID(ST_MakePoint(p.lng, p.lat), 4326)::geography AS point) SELECT ST_Transform(g, 3414), ST_Transform(h, 4326), ST_DWithin(p.location, c.point, 500), ST_Distance(a::geography, b::geography)",
          new Set(["location"]),
        ),
      ).toEqual([]);
    });
  });
});
