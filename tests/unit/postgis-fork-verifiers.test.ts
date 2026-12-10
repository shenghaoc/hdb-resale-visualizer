import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { postgis } from "@electric-sql/pglite-postgis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { snapNearbyCenter } from "../../shared/nearby-places";
import { NEON_REFRESH_SCHEMA } from "../helpers/neonRefreshHarness";

/**
 * The two verifiers of migration 001 that write on purpose, and so were only ever run by hand on a disposable
 * Neon branch: `verify_mrt_failclosed.sql` and `verify_block_location_scope.sql`. Here each is executed as
 * `psql -f` executes it, on PostgreSQL with PostGIS in process (PGlite), against the publisher's schema with
 * migration 001 applied.
 *
 * A check that cannot fail proves nothing, so each verifier is also run against migration 001 with one rule
 * broken on purpose, and must refuse it with the message of the check that rule belongs to.
 *
 * The fixture is synthetic and the smallest one that reaches every statement of both files: two blocks, two exits
 * and two stations (the duplicate-station probe copies the second station's name onto the first).
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const sql = (name: string) => readFileSync(join(process.cwd(), "sql/neon", name), "utf8");
const MIGRATION = sql("001_postgis_nearby.sql");
const MRT_FAILCLOSED = sql("verify_mrt_failclosed.sql");
const BLOCK_LOCATION_SCOPE = sql("verify_block_location_scope.sql");
const NEARBY_SPATIAL = sql("verify_nearby_spatial_sql.sql");

const FIXTURE = `
  INSERT INTO public.blocks (address_key, town, block, street_name, lat, lng, median_price,
    price_per_sqm_median, transaction_count, floor_area_min, floor_area_max, lease_commence_year,
    latest_month, available_min_month, available_max_month, flat_types_json, flat_models_json)
  SELECT key, 'FIXTURE', '1', key, lat, lng, 500000, 5000, 1, 90, 90, 1990, '2026-11', '2026-01', '2026-11',
    '[]'::jsonb, '[]'::jsonb
  FROM (VALUES ('first', 1.30004::float8, 103.80004::float8), ('second', 1.35004, 103.85004)) AS b(key, lat, lng);
  INSERT INTO public.mrt_geojson VALUES
    ('exits', '{"type":"FeatureCollection","features":[
      {"type":"Feature","properties":{"OBJECTID":1,"STATION_NA":"ONE MRT STATION","EXIT_CODE":"Exit A"},
       "geometry":{"type":"Point","coordinates":[103.801,1.301]}},
      {"type":"Feature","properties":{"OBJECTID":2,"STATION_NA":"TWO MRT STATION","EXIT_CODE":"Exit A"},
       "geometry":{"type":"Point","coordinates":[103.851,1.351]}}]}'::jsonb, '2026-12-01T15:30:00Z'),
    ('stations', '{"type":"FeatureCollection","features":[
      {"type":"Feature","properties":{"stationName":"ONE MRT STATION"},
       "geometry":{"type":"Point","coordinates":[103.8,1.3]}},
      {"type":"Feature","properties":{"stationName":"TWO MRT STATION"},
       "geometry":{"type":"Point","coordinates":[103.85,1.35]}}]}'::jsonb, '2026-12-01T15:30:00Z');
`;

/** The publisher's schema with the fixture rows, before migration 001. Every database below is a copy of it. */
let base: PGlite;
const open: PGlite[] = [];

/** A database with `migration` applied to the fixture. */
async function branch(migration = MIGRATION) {
  const db = (await base.clone()) as unknown as PGlite;
  open.push(db);
  await db.exec(migration);
  return db;
}
/** Runs a whole SQL file as `psql -f` would; a failure rolls back whatever transaction the file opened. */
async function run(db: PGlite, text: string) {
  try {
    return await db.exec(text);
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}
/** `text` with `from` replaced by `to`; `from` must occur exactly once, so a mutant cannot silently be the original. */
function mutate(text: string, ...edits: [from: string, to: string][]) {
  for (const [from, to] of edits) {
    expect(text.split(from), `"${from}" must occur exactly once`).toHaveLength(2);
    text = text.replace(from, to);
  }
  return text;
}
/** Everything the verifiers may touch: source rows, derived rows, and the row versions of the derived rows. */
const state = async (db: PGlite) =>
  (
    await db.query<Record<"blocks" | "mrt" | "block_locations" | "poi_locations", string>>(`SELECT
      (SELECT string_agg(to_jsonb(b)::text, '|' ORDER BY address_key) FROM public.blocks AS b) AS blocks,
      (SELECT string_agg(kind || json::text, '|' ORDER BY kind) FROM public.mrt_geojson) AS mrt,
      (SELECT string_agg(address_key || lat::text || lng::text || xmin::text, '|' ORDER BY address_key)
         FROM public.block_locations) AS block_locations,
      (SELECT string_agg(poi_kind || source_id || name || lat::text || lng::text || xmin::text, '|'
         ORDER BY poi_kind, source_id) FROM public.poi_locations) AS poi_locations`)
  ).rows[0];

beforeAll(async () => {
  base = await PGlite.create({ extensions: { postgis } });
  await base.exec(
    `CREATE ROLE hdb_benchmark_runtime; ${NEON_REFRESH_SCHEMA} CREATE EXTENSION postgis; ${FIXTURE}`,
  );
});

afterAll(async () => {
  for (const db of open) await db.close();
  await base?.close();
});

describe("sql/neon/verify_mrt_failclosed.sql", () => {
  it("passes on migration 001 and leaves the sources and the derived rows as they were", async () => {
    const db = await branch();
    const before = await state(db);
    expect(before.poi_locations).toContain("mrt_station");
    await run(db, MRT_FAILCLOSED);
    expect(await state(db)).toEqual(before);
  });

  /** Migration 001 with one fail-closed rule removed, and the check of the verifier that must then report it. */
  const MUTANTS: [name: string, edits: [string, string][], report: string][] = [
    [
      "an exit without EXIT_CODE is published with an empty code",
      [
        [
          "(f.feature->'properties'->>'EXIT_CODE') || ')' END,",
          "coalesce(f.feature->'properties'->>'EXIT_CODE', '') || ')' END,",
        ],
      ],
      "Expected missing-exit-code rejection",
    ],
    [
      "two stations may share a name (the key also holds the position)",
      [
        [
          "  PRIMARY KEY(source,poi_kind,source_id)\n",
          "  UNIQUE(source,poi_kind,source_id,lat,lng)\n",
        ],
      ],
      "Expected duplicate-station rejection",
    ],
    [
      "a feature that is not a Point is dropped instead of stopping the publication",
      [["  IF inserted_count <> expected_count THEN\n", "  IF false THEN\n"]],
      "Expected malformed-geometry rejection",
    ],
    [
      "an unchanged document rebuilds the derived rows",
      [["    AND NEW.json IS NOT DISTINCT FROM OLD.json THEN\n", "    AND false THEN\n"]],
      "No-op MRT update rewrote derived POIs",
    ],
  ];
  it.each(MUTANTS)("refuses a migration where %s", async (_name, edits, report) => {
    const db = await branch(mutate(MIGRATION, ...edits));
    await expect(run(db, MRT_FAILCLOSED)).rejects.toThrow(report);
  });

  it("needs two stations: with one, the duplicate-station probe has no second name to copy and the run stops", async () => {
    const db = await branch();
    await db.exec(
      `UPDATE public.mrt_geojson SET json = jsonb_set(json, '{features}', jsonb_build_array(json->'features'->0))
       WHERE kind = 'stations'`,
    );
    await expect(run(db, MRT_FAILCLOSED)).rejects.toThrow();
  });
});

describe("sql/neon/verify_block_location_scope.sql", () => {
  it("passes on migration 001, rolls its writes back, and reports equal source and derived counts", async () => {
    const db = await branch();
    const before = await state(db);
    const results = await run(db, BLOCK_LOCATION_SCOPE);
    expect(results.at(-1)?.rows).toEqual([{ block_count: 2, derived_count: 2 }]);
    expect(await state(db)).toEqual(before);
  });

  /** Migration 001 with the block-location trigger broken, and the check that must then report it. */
  const MUTANTS: [name: string, edits: [string, string][], report: string][] = [
    [
      "every UPDATE of a block rewrites its location row",
      [
        [
          "  AFTER INSERT OR DELETE OR UPDATE OF lat,lng ON public.blocks\n",
          "  AFTER INSERT OR DELETE OR UPDATE ON public.blocks\n",
        ],
        [
          "    AND NEW.lat IS NOT DISTINCT FROM OLD.lat\n    AND NEW.lng IS NOT DISTINCT FROM OLD.lng THEN\n",
          "    AND false THEN\n",
        ],
        [
          "    SET lat=EXCLUDED.lat, lng=EXCLUDED.lng\n    WHERE public.block_locations.lat IS DISTINCT FROM EXCLUDED.lat\n       OR public.block_locations.lng IS DISTINCT FROM EXCLUDED.lng;\n  RETURN NEW;",
          "    SET lat=EXCLUDED.lat, lng=EXCLUDED.lng;\n  RETURN NEW;",
        ],
      ],
      "Non-geographic blocks UPDATE rewrote block_locations",
    ],
    [
      "a change of latitude alone does not reach the location row",
      [
        [
          "  AFTER INSERT OR DELETE OR UPDATE OF lat,lng ON public.blocks\n",
          "  AFTER INSERT OR DELETE OR UPDATE OF lng ON public.blocks\n",
        ],
      ],
      "Coordinate UPDATE failed to synchronize block_locations",
    ],
    [
      "a deleted block keeps its location row (no cascade, no trigger on DELETE)",
      [
        [
          "text PRIMARY KEY REFERENCES public.blocks(address_key) ON DELETE CASCADE,",
          "text PRIMARY KEY,",
        ],
        [
          "  AFTER INSERT OR DELETE OR UPDATE OF lat,lng ON public.blocks\n",
          "  AFTER INSERT OR UPDATE OF lat,lng ON public.blocks\n",
        ],
      ],
      "Source DELETE left a derived block location",
    ],
  ];
  it.each(MUTANTS)("refuses a migration where %s", async (_name, edits, report) => {
    const db = await branch(mutate(MIGRATION, ...edits));
    const before = await state(db);
    await expect(run(db, BLOCK_LOCATION_SCOPE)).rejects.toThrow(report);
    // The failed run is rolled back as a whole, as the file's own ROLLBACK does for a passing one.
    expect(await state(db)).toEqual(before);
  });

  it("stops on a branch with no block, instead of passing with nothing checked", async () => {
    const db = await branch();
    await db.exec("DELETE FROM public.blocks");
    await expect(run(db, BLOCK_LOCATION_SCOPE)).rejects.toThrow(/no rows|no data/i);
  });
});

describe("sql/neon/verify_nearby_spatial_sql.sql (not run here: it needs the real corpus)", () => {
  // Both sample sites snap a block centre with this expression. The script as a whole still needs the real corpus.
  const SNAP = (axis: "lat" | "lng") => `floor(${axis} * 10000::float8 + 0.5) / 10000::float8`;

  it("snaps a block centre at both sample sites with the double-precision rule, and nowhere with numeric rounding", () => {
    for (const axis of ["lat", "lng"] as const)
      expect(NEARBY_SPATIAL.split(SNAP(axis))).toHaveLength(3);
    expect(NEARBY_SPATIAL).not.toMatch(/round\(\s*l(at|ng)::numeric/);
  });

  it("that expression is snapNearbyCenter(), halfway ties included; numeric rounding is not", async () => {
    const db = await branch();
    // 1.30025 * 10000 is 13002.499999999998 as a double: the endpoint snaps it down, decimal rounding goes up.
    const samples = [
      [1.30025, 103.80005],
      [1.30004, 103.60004],
      [1.44995, 103.99995],
      [1.2846, 103.8462],
      [1.15005, 104.14995],
    ];
    for (const [lat, lng] of samples) {
      const { rows } = await db.query<{ lat: number; lng: number; old_lat: number }>(
        `SELECT ${SNAP("lat")} AS lat, ${SNAP("lng")} AS lng, round(lat::numeric, 4)::float8 AS old_lat
         FROM (SELECT $1::float8 AS lat, $2::float8 AS lng) AS p`,
        [lat, lng],
      );
      expect({ lat: rows[0].lat, lng: rows[0].lng }).toEqual(snapNearbyCenter(lat, lng));
      if (lat === 1.30025) expect(rows[0].old_lat).not.toBe(snapNearbyCenter(lat, lng).lat);
    }
  });
});
