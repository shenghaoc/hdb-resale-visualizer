import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { crsViolations, geographyColumns, svy21Columns } from "../helpers/crsSqlScanner";

/**
 * Lint of the production SQL of the POI work (.kiro/specs/poi-source-integration, R4.1 and T2.3): the numbered
 * migrations and publication steps under `sql/neon/`, and any SQL text under `shared/poi/`. `ST_SetSRID` may only
 * label raw longitude and latitude as 4326, and a planar function may only read SVY21 geometry.
 *
 * The verifiers (`sql/neon/verify_*.sql`) are not linted here: `verify_poi_crs.sql` must contain exactly the
 * forbidden forms, as the mistakes it shows are refused. `tests/unit/crs-contract.test.ts` scans the others.
 */
const SQL_DIR = join(process.cwd(), "sql/neon");
const POI_DIR = join(process.cwd(), "shared/poi");

/** What a file under `sql/neon/` may be. Anything else has no rule here, so it is refused. */
const FILE_CLASSES = {
  migration: /^\d{3}_[a-z0-9_]+\.sql$/,
  publication: /^publish_[a-z0-9_]+\.sql$/,
  verifier: /^verify_[a-z0-9_]+\.sql$/,
} as const;
type FileClass = keyof typeof FILE_CLASSES;
const classOf = (name: string): FileClass | undefined =>
  (Object.keys(FILE_CLASSES) as FileClass[]).find((kind) => FILE_CLASSES[kind].test(name));
const unclassified = (names: string[]) => names.filter((name) => classOf(name) === undefined);

const sqlFiles = readdirSync(SQL_DIR).sort();
const read = (name: string) => readFileSync(join(SQL_DIR, name), "utf8");
const migrations = sqlFiles.filter((name) => classOf(name) === "migration");
const production = sqlFiles.filter((name) => classOf(name) !== "verifier");
const declaredGeography = new Set(migrations.flatMap((name) => [...geographyColumns(read(name))]));
const declaredSvy21 = new Set(migrations.flatMap((name) => [...svy21Columns(read(name))]));
const lint = (text: string) => crsViolations(text, declaredGeography, declaredSvy21);

describe("POI production SQL lint", () => {
  it("every file under sql/neon/ is a numbered migration, a publication step or a verifier", () => {
    expect(unclassified(sqlFiles)).toEqual([]);
    expect(migrations).toContain("002_poi_provenance.sql");
    expect(sqlFiles.filter((name) => classOf(name) === "verifier")).toContain("verify_poi_crs.sql");
    // The rule can fail: a helper script or a stray dump has no class.
    expect(
      unclassified(["003_poi_serving_grant.sql", "poi_candidates.sql", "dump.sql", "002.sql"]),
    ).toEqual(["poi_candidates.sql", "dump.sql", "002.sql"]);
  });

  it("holds for every migration and publication step", () => {
    expect(production.length).toBeGreaterThanOrEqual(2);
    for (const name of production) expect(lint(read(name)), name).toEqual([]);
  });

  it("holds for the SQL text of shared/poi/", () => {
    const modules = readdirSync(POI_DIR).filter((name) => name.endsWith(".ts"));
    expect(modules.length).toBeGreaterThan(0);
    for (const name of modules)
      expect(lint(readFileSync(join(POI_DIR, name), "utf8")), `shared/poi/${name}`).toEqual([]);
  });

  it("fails on a violation seeded into the migration", () => {
    const migration = read("002_poi_provenance.sql");
    const seeded = (statement: string) => lint(`${migration}\n${statement}\n`).join("\n");
    expect(
      seeded("UPDATE public.poi_entity SET lng = ST_X(ST_SetSRID(ST_MakePoint(lng, lat), 3414));"),
    ).toContain("ST_SetSRID is a label");
    expect(
      seeded(
        "SELECT 1 FROM public.poi_observation a, public.poi_observation b WHERE ST_DWithin(a.footprint, b.footprint, 150);",
      ),
    ).toContain("ST_DWithin must compare geography (metres) or two SVY21 geometries");
    expect(
      seeded(
        "SELECT ST_ClusterDBSCAN(location::geometry, 400, 1) OVER () FROM public.poi_observation;",
      ),
    ).toContain("ST_ClusterDBSCAN is planar");
    // The same statements on the SVY21 columns pass.
    expect(
      seeded(
        "SELECT ST_ClusterDBSCAN(loc_svy21, 400, 1) OVER () FROM public.poi_observation; SELECT 1 FROM public.poi_observation a, public.poi_observation b WHERE ST_DWithin(a.footprint_svy21, b.loc_svy21, 150);",
      ),
    ).toBe("");
  });

  it("would refuse the verifier's deliberate mistakes if they were production SQL", () => {
    const mistakes = lint(read("verify_poi_crs.sql")).join("\n");
    expect(mistakes).toContain("ST_SetSRID is a label");
    expect(mistakes).toContain(
      "ST_DWithin must compare geography (metres) or two SVY21 geometries",
    );
    expect(mistakes).toContain("ST_ClusterDBSCAN is planar");
  });
});
