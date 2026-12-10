import type { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { NeonPlanningStore } from "../../scripts/lib/sync/neon";
import { POI_ROW_SCHEMAS } from "../../scripts/lib/poi-schemas";
import { POI_ADMISSION_BOX } from "../../shared/poi/region";
import type { PoiTableRows } from "../../shared/poi/types";
import {
  createNeonBranchFixture,
  mutate,
  neonSql,
  POSTGIS_TEST_TIMEOUT_MS,
  type PostgisDb,
} from "../helpers/poiPostgis";

/**
 * `sql/neon/002_poi_provenance.sql` and its constraint verifier, executed for real on PostgreSQL with PostGIS and
 * pg_trgm, in process (PGlite), on a database that has the publisher's nine tables and migration 001. Each file is
 * run whole, as `psql -f` runs it.
 *
 * A check that cannot fail proves nothing, so the verifier is also run against the migration with one constraint
 * removed at a time, and must refuse every one of them.
 */
vi.setConfig({ testTimeout: POSTGIS_TEST_TIMEOUT_MS, hookTimeout: POSTGIS_TEST_TIMEOUT_MS });

const MIGRATION = neonSql("002_poi_provenance.sql");
const VERIFIER = neonSql("verify_poi_schema.sql");
const POI_TABLES = Object.keys(POI_ROW_SCHEMAS) as (keyof typeof POI_ROW_SCHEMAS)[];
const SCANNED_TABLES = [
  "transactions",
  "blocks",
  "block_details",
  "comparisons",
  "town_flat_type_trends",
  "mrt_geojson",
  "manifest",
  "geocode_cache",
  "walking_time_cache",
] as const;

/** Rows in each of the nine publisher-scanned tables, so "unchanged" is a statement about data too. */
const PUBLISHER_ROWS = `
  INSERT INTO public.blocks (address_key, town, block, street_name, lat, lng, median_price,
    price_per_sqm_median, transaction_count, floor_area_min, floor_area_max, lease_commence_year,
    latest_month, available_min_month, available_max_month, flat_types_json, flat_models_json)
  VALUES ('fixture-1', 'FIXTURE', '1', 'FIXTURE ST', 1.3521, 103.8198, 500000, 5000, 1, 90, 90, 1990,
    '2026-11', '2026-01', '2026-11', '[]', '[]');
  INSERT INTO public.block_details VALUES ('fixture-1', '{"summary":{}}');
  INSERT INTO public.comparisons VALUES ('fixture-1', '{"rows":[]}');
  INSERT INTO public.geocode_cache VALUES ('fixture', 1.3521, 103.8198, '123456', NULL, 'FIXTURE', '2026-12-01T00:00:00Z');
  INSERT INTO public.manifest VALUES (1, '{"schemaVersion":"2.0.0"}', '2026-12-01T00:00:00Z');
  INSERT INTO public.mrt_geojson VALUES ('exits', '{"type":"FeatureCollection","features":[
    {"type":"Feature","properties":{"OBJECTID":1,"STATION_NA":"FIXTURE MRT STATION","EXIT_CODE":"Exit A"},
     "geometry":{"type":"Point","coordinates":[103.82,1.352]}}]}', '2026-12-01T00:00:00Z');
  INSERT INTO public.town_flat_type_trends VALUES ('FIXTURE', '4 ROOM', '2026-11', 500000, 5000, 1);
  INSERT INTO public.transactions VALUES (1, '2026-11', 'FIXTURE', '1', 'FIXTURE ST', 'fixture-1', '4 ROOM',
    '04 TO 06', 90, 1990, 500000, 'Model A');
  INSERT INTO public.walking_time_cache VALUES ('fixture', 300, 400, '2026-12-01T00:00:00Z');
`;

/**
 * Everything observable about the nine scanned tables and the two derived ones: columns and types, indexes,
 * constraints, triggers, owner and privileges, every row as text, and each row's `xmin` (a rewritten row gets a
 * new one even when its text is unchanged).
 */
const FINGERPRINT = `
  WITH scanned(name) AS (SELECT unnest($1::text[]))
  SELECT jsonb_build_object(
    'columns', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.table_name, c.ordinal_position)
      FROM information_schema.columns AS c JOIN scanned ON scanned.name = c.table_name WHERE c.table_schema = 'public'),
    'indexes', (SELECT jsonb_agg(indexdef ORDER BY indexdef) FROM pg_indexes JOIN scanned ON scanned.name = tablename
      WHERE schemaname = 'public'),
    'constraints', (SELECT jsonb_agg(conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid)
      ORDER BY conrelid::regclass::text, conname) FROM pg_constraint JOIN scanned ON ('public.' || scanned.name)::regclass = conrelid),
    'triggers', (SELECT jsonb_agg(pg_get_triggerdef(t.oid) || ' enabled=' || t.tgenabled::text ORDER BY t.tgname) FROM pg_trigger AS t
      JOIN scanned ON ('public.' || scanned.name)::regclass = t.tgrelid WHERE NOT t.tgisinternal),
    'tables', (SELECT jsonb_agg(jsonb_build_array(relname, relowner::regrole::text, relacl::text, relrowsecurity)
      ORDER BY relname) FROM pg_class JOIN scanned ON scanned.name = relname WHERE relnamespace = 'public'::regnamespace)
  )::text AS schema`;
const rowDigest = async (db: PostgisDb, tables: readonly string[]) => {
  const digests: Record<string, unknown> = {};
  for (const table of tables)
    digests[table] = await db.rows(
      `SELECT xmin::text AS xmin, t::text AS row FROM public.${table} AS t ORDER BY t::text`,
    );
  return digests;
};
const fingerprint = async (db: PostgisDb) => {
  const tables = [...SCANNED_TABLES, "block_locations", "poi_locations"];
  return {
    schema: (await db.rows<{ schema: string }>(FINGERPRINT, [tables]))[0].schema,
    rows: await rowDigest(db, tables),
  };
};
const poiTables = async (db: PostgisDb) =>
  (
    await db.rows<{ name: string }>(
      "SELECT c.relname AS name FROM pg_class AS c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname LIKE 'poi\\_%' AND c.relname <> 'poi_locations' ORDER BY 1",
    )
  ).map((row) => row.name);
const inspectSchema = (db: PostgisDb) =>
  new NeonPlanningStore(async (text, params) => {
    const result = await db.db.query<Record<string, unknown>>(text, params);
    return { rows: result.rows, rowCount: result.rows.length };
  }).inspectSchema();

let before: PostgisDb;
let migrated: PostgisDb;

beforeAll(async () => {
  before = await createNeonBranchFixture();
  await before.run(PUBLISHER_ROWS);
  migrated = await before.fork();
  await migrated.run(MIGRATION);
});
afterAll(async () => {
  await migrated?.close();
  await before?.close();
});

describe("sql/neon/002_poi_provenance.sql", () => {
  it("adds the eight tables and leaves the nine publisher-scanned tables byte-identical", async () => {
    expect(await poiTables(before)).toEqual([]);
    expect(await poiTables(migrated)).toEqual([...POI_TABLES].sort());
    const fixture = await fingerprint(before);
    // The fingerprint sees the fixture: every scanned table has a row, and both derived tables were populated by 001.
    for (const rows of Object.values(fixture.rows)) expect(rows).not.toEqual([]);
    expect(await fingerprint(migrated)).toEqual(fixture);
  });

  it("the fingerprint is not blind: a row rewritten in place, or a new column, changes it", async () => {
    const touched = await before.fork();
    try {
      const fixture = await fingerprint(touched);
      await touched.db.exec("UPDATE public.manifest SET updated_at = updated_at");
      const rewritten = await fingerprint(touched);
      expect(rewritten.schema).toBe(fixture.schema);
      expect(rewritten.rows).not.toEqual(fixture.rows);
      // A disabled trigger keeps its definition; only its enablement changes.
      await touched.db.exec("ALTER TABLE public.blocks DISABLE TRIGGER block_location_sync");
      const disabled = await fingerprint(touched);
      expect(disabled.schema).not.toBe(fixture.schema);
      await touched.db.exec("ALTER TABLE public.blocks ENABLE TRIGGER block_location_sync");
      expect((await fingerprint(touched)).schema).toBe(fixture.schema);
      await touched.db.exec("ALTER TABLE public.blocks ADD COLUMN note text");
      expect((await fingerprint(touched)).schema).not.toBe(fixture.schema);
    } finally {
      await touched.close();
    }
  });

  it("NeonPlanningStore.inspectSchema() still accepts the branch, and would refuse a PostGIS column on a scanned table", async () => {
    await expect(inspectSchema(migrated)).resolves.toBeUndefined();
    const broken = await migrated.fork();
    try {
      await broken.db.exec("ALTER TABLE public.blocks ADD COLUMN location geography(Point,4326)");
      await expect(inspectSchema(broken)).rejects.toThrow("Unsupported Neon schema column/type");
    } finally {
      await broken.close();
    }
  });

  it("is one transaction: a failure in its last statement leaves nothing behind", async () => {
    const failing = await before.fork();
    try {
      await expect(
        failing.run(mutate(MIGRATION, "\nCOMMIT;\n", "\nSELECT 1 / 0;\nCOMMIT;\n")),
      ).rejects.toThrow("division by zero");
      expect(await poiTables(failing)).toEqual([]);
      expect(
        await failing.rows(
          "SELECT proname FROM pg_proc WHERE proname LIKE 'poi\\_%' UNION ALL SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'",
        ),
      ).toEqual([]);
      expect(await fingerprint(failing)).toEqual(await fingerprint(before));
    } finally {
      await failing.close();
    }
  });

  it("does not upgrade an earlier version: a second run stops in the preflight", async () => {
    await expect(migrated.run(MIGRATION)).rejects.toThrow(
      "POI provenance already present: public.poi_source exists",
    );
    expect(await poiTables(migrated)).toEqual([...POI_TABLES].sort());
  });

  it.each([
    [
      "migration 001",
      "DROP TABLE public.poi_locations",
      "prerequisite missing: public.poi_locations",
    ],
    [
      "a publisher table",
      "DROP TABLE public.walking_time_cache",
      "prerequisite missing: public.walking_time_cache",
    ],
    [
      "the runtime role",
      "REVOKE ALL ON ALL TABLES IN SCHEMA public FROM hdb_benchmark_runtime; DROP ROLE hdb_benchmark_runtime",
      "prerequisite missing: SELECT-only role hdb_benchmark_runtime",
    ],
  ])("stops in the preflight without %s", async (_name, removal, message) => {
    const incomplete = await before.fork();
    try {
      await incomplete.db.exec(removal);
      await expect(incomplete.run(MIGRATION)).rejects.toThrow(message);
      expect(await poiTables(incomplete)).toEqual([]);
    } finally {
      await incomplete.close();
    }
  });

  it("grants nothing, also on a branch whose default privileges hand new tables to the runtime role", async () => {
    const generous = await before.fork();
    try {
      await generous.db.exec(
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO hdb_benchmark_runtime",
      );
      await generous.run(MIGRATION);
      await expect(generous.run(VERIFIER)).resolves.toBeUndefined();
      // The same branch with the REVOKE removed: the runtime role can read, and the verifier says so.
      const leaking = await before.fork();
      try {
        await leaking.db.exec(
          "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO hdb_benchmark_runtime",
        );
        await leaking.run(
          mutate(MIGRATION, "  FROM PUBLIC, hdb_benchmark_runtime;", "  FROM PUBLIC;"),
        );
        await expect(leaking.run(VERIFIER)).rejects.toThrow(
          "privileges: hdb_benchmark_runtime holds a privilege on 8 poi_* tables",
        );
      } finally {
        await leaking.close();
      }
      // A grant on one column gives no table privilege; the verifier still reports it.
      await generous.db.exec(
        "GRANT SELECT (source_id) ON public.poi_source TO hdb_benchmark_runtime",
      );
      await expect(generous.run(VERIFIER)).rejects.toThrow(
        "privileges: hdb_benchmark_runtime holds a privilege on 1 poi_* tables",
      );
    } finally {
      await generous.close();
    }
  });
});

describe("sql/neon/verify_poi_schema.sql", () => {
  const rowCounts = async (db: PostgisDb) =>
    Object.fromEntries(
      await Promise.all(
        POI_TABLES.map(async (table) => [
          table,
          (await db.rows<{ n: number }>(`SELECT count(*)::int AS n FROM public.${table}`))[0].n,
        ]),
      ),
    );
  const EMPTY = Object.fromEntries(POI_TABLES.map((table) => [table, 0]));

  it("passes on the migration, and its ROLLBACK leaves no row", async () => {
    const notices: string[] = [];
    await migrated.db.exec(VERIFIER, { onNotice: (notice) => notices.push(notice.message ?? "") });
    expect(notices.join("\n")).toMatch(
      /POI schema holds: 36 invalid statements each rejected by its own constraint/,
    );
    expect(await rowCounts(migrated)).toEqual(EMPTY);
  });

  it("refuses to run in a read-only transaction, where every probe would fail with 25006 and prove nothing", async () => {
    await migrated.db.exec("SET default_transaction_read_only = on");
    try {
      await expect(migrated.run(VERIFIER)).rejects.toThrow("needs a writable transaction");
    } finally {
      await migrated.db.exec("SET default_transaction_read_only = off");
    }
  });

  it("always ends in ROLLBACK, and leaves no row when a probe fails", async () => {
    expect(VERIFIER.trimEnd().endsWith("\nROLLBACK;")).toBe(true);
    expect(VERIFIER).not.toMatch(/^\s*COMMIT\b/m);
    const broken = await before.fork();
    try {
      await broken.run(
        mutate(
          MIGRATION,
          '  CONSTRAINT poi_match_pair_is_ordered CHECK (obs_a COLLATE "C" < obs_b COLLATE "C")',
          "  CONSTRAINT poi_match_pair_is_ordered CHECK (obs_a IS NOT NULL)",
        ),
      );
      await expect(broken.run(VERIFIER)).rejects.toThrow("FAIL poi schema");
      expect(await rowCounts(broken)).toEqual(EMPTY);
    } finally {
      await broken.close();
    }
  });

  /** The migration with one rule removed or weakened, and the probe that must then report it. */
  const MUTANT_SCHEMAS: [string, string, string, string][] = [
    [
      "the admitted-source reference of a publication",
      "  CONSTRAINT poi_publication_accepted_needs_admitted_source\n    FOREIGN KEY (source_id, accepted_source_status) REFERENCES public.poi_source (source_id, admission_status),\n",
      "",
      "accepting a publication of a source that is not admitted: accepted (expected SQLSTATE 23503)",
    ],
    [
      "the rule that a counterpart is an id",
      "    CHECK (array_position(ambiguous_with, NULL) IS NULL\n      AND",
      "    CHECK (",
      "an ambiguous entity whose only counterpart is NULL: accepted (expected SQLSTATE 23514)",
    ],
    [
      "the generated WGS84 point of an observation",
      "      THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END) STORED,\n  -- SVY21 exists only",
      "      THEN NULL::geography END) STORED,\n  -- SVY21 exists only",
      "generated: loc_svy21 is not the direct ST_Transform of (lng, lat), or location is not (lng, lat)",
    ],
    [
      "the counterpart rule of an ambiguous entity",
      "    CHECK ((resolution_class = 'ambiguous') = (cardinality(ambiguous_with) > 0)),",
      "    CHECK (resolution_class = 'ambiguous' OR cardinality(ambiguous_with) = 0),",
      "an ambiguous entity that names no counterpart: accepted (expected SQLSTATE 23514)",
    ],
    [
      "the one-accepted-publication index",
      "CREATE UNIQUE INDEX poi_publication_one_accepted\n  ON public.poi_publication (source_id) WHERE status = 'accepted';",
      "",
      "a second accepted publication of one source: accepted (expected SQLSTATE 23505)",
    ],
    [
      "the longitude range",
      "  lng double precision CHECK (lng BETWEEN 103.55 AND 104.15),\n  lat double precision CHECK (lat BETWEEN 1.15 AND 1.47),\n  position_method text NOT NULL CHECK (position_method IN\n    ('source-point', 'source-polygon', 'derived-centroid', 'geocoded-cache', 'none')),\n  geocoder text,",
      "  lng double precision,\n  lat double precision CHECK (lat BETWEEN 1.15 AND 1.47),\n  position_method text NOT NULL CHECK (position_method IN\n    ('source-point', 'source-polygon', 'derived-centroid', 'geocoded-cache', 'none')),\n  geocoder text,",
      "lng out of range: accepted (expected SQLSTATE 23514)",
    ],
    [
      "the exclusion-code rule",
      "  CONSTRAINT poi_observation_excluded_has_code\n    CHECK ((admission = 'excluded') = (exclusion_code IS NOT NULL))\n",
      "  CONSTRAINT poi_observation_excluded_has_code CHECK (admission IS NOT NULL)\n",
      "admission = excluded without a code: accepted (expected SQLSTATE 23514)",
    ],
    [
      "the pair order",
      '  CONSTRAINT poi_match_pair_is_ordered CHECK (obs_a COLLATE "C" < obs_b COLLATE "C")',
      '  CONSTRAINT poi_match_pair_is_ordered CHECK (obs_a COLLATE "C" <= obs_b COLLATE "C")',
      "obs_a = obs_b: accepted (expected SQLSTATE 23514)",
    ],
    [
      "the observation's source reference",
      "  CONSTRAINT poi_observation_publication_source\n    FOREIGN KEY (publication_id, source_id) REFERENCES public.poi_publication (publication_id, source_id),",
      "  CONSTRAINT poi_observation_publication_source\n    FOREIGN KEY (publication_id) REFERENCES public.poi_publication (publication_id),",
      "an observation whose source is not its publication's: accepted (expected SQLSTATE 23503)",
    ],
    [
      "the no-update trigger",
      "CREATE TRIGGER poi_observation_no_update\n  BEFORE UPDATE ON public.poi_observation\n  FOR EACH ROW EXECUTE FUNCTION public.poi_observation_is_immutable();",
      "",
      "an observation updated in place: accepted (expected SQLSTATE 23001)",
    ],
    [
      "the rule-set hash",
      "    CHECK (rule_set_version = encode(sha256(convert_to(canonical_document, 'UTF8')), 'hex'))",
      "    CHECK (length(canonical_document) > 0)",
      "a rule set whose version is not the hash of its document: accepted (expected SQLSTATE 23514)",
    ],
    [
      "the conversion to SVY21 (a relabel instead)",
      "      THEN ST_Transform(ST_SetSRID(ST_MakePoint(lng,lat),4326),3414) END) STORED,",
      "      THEN ST_SetSRID(ST_MakePoint(lng,lat),3414) END) STORED,",
      "generated: loc_svy21 is not the direct ST_Transform of (lng, lat)",
    ],
  ];
  it.each(MUTANT_SCHEMAS)("refuses the migration without %s", async (_name, from, to, report) => {
    const mutant = await before.fork();
    try {
      await mutant.run(mutate(MIGRATION, from, to));
      await expect(mutant.run(VERIFIER)).rejects.toThrow(report);
    } finally {
      await mutant.close();
    }
  });
});

describe("row shapes: DDL, TypeScript types and Zod schemas", () => {
  // Compile-time half: each schema infers exactly its row type. `vp run typecheck` fails when one side changes.
  type Equal<A, B> =
    (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
  type InferredRows = {
    [Table in keyof typeof POI_ROW_SCHEMAS]: z.infer<(typeof POI_ROW_SCHEMAS)[Table]>;
  };
  const schemasInferTheRowTypes: {
    [Table in keyof PoiTableRows]: Equal<InferredRows[Table], PoiTableRows[Table]>;
  } = {
    poi_source: true,
    poi_publication: true,
    poi_observation: true,
    poi_match: true,
    poi_entity: true,
    poi_entity_member: true,
    poi_entity_alias: true,
    poi_rule_set: true,
  };
  // @ts-expect-error the comparison is not blind: a row type with one field missing is not equal.
  const detectsDrift: Equal<
    Omit<InferredRows["poi_rule_set"], "isActive">,
    PoiTableRows["poi_rule_set"]
  > = true;

  const camel = (column: string) =>
    column.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
  const schemaKeys = (table: keyof typeof POI_ROW_SCHEMAS) =>
    Object.keys(POI_ROW_SCHEMAS[table].shape).sort();

  it("every writable column of every table is a schema field, and nothing else is", async () => {
    expect(Object.values(schemasInferTheRowTypes)).not.toContain(false);
    expect(detectsDrift).toBe(true);
    const columns = await migrated.rows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = ANY($1::text[]) AND is_generated = 'NEVER'`,
      [POI_TABLES],
    );
    for (const table of POI_TABLES)
      expect(schemaKeys(table), table).toEqual(
        columns
          .filter((column) => column.table_name === table)
          .map((column) => camel(column.column_name))
          .sort(),
      );
    expect(
      (
        await migrated.rows<{ column_name: string }>(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name LIKE 'poi\\_%' AND table_name <> 'poi_locations' AND is_generated = 'ALWAYS' ORDER BY 1",
        )
      ).map((row) => row.column_name),
    ).toEqual(["accepted_source_status", "footprint_svy21", "loc_svy21", "location", "location"]);
  });

  it("every value list of the types is the IN list of its CHECK constraint, in the same order", async () => {
    const types = await import("../../shared/poi/types");
    const expected: [string, string, readonly string[]][] = [
      ["poi_source", "licence_class", types.POI_LICENCE_CLASSES],
      ["poi_source", "position_method", types.POI_POSITION_METHODS],
      ["poi_source", "admission_status", types.POI_ADMISSION_STATUSES],
      ["poi_publication", "status", types.POI_PUBLICATION_STATUSES],
      ["poi_observation", "kind", types.POI_KINDS],
      ["poi_observation", "label_kind", types.POI_LABEL_KINDS],
      ["poi_observation", "lifecycle", types.POI_LIFECYCLES],
      ["poi_observation", "position_method", types.POI_POSITION_METHODS],
      ["poi_observation", "admission", types.POI_ADMISSIONS],
      ["poi_observation", "licence_class", types.POI_LICENCE_CLASSES],
      ["poi_match", "decision", types.POI_PAIR_DECISIONS],
      ["poi_match", "decided_by", types.POI_DECIDED_BY],
      ["poi_entity", "kind", types.POI_KINDS],
      ["poi_entity", "resolution_class", types.POI_RESOLUTION_CLASSES],
      ["poi_entity", "corroboration_scope", types.POI_CORROBORATION_SCOPES],
      ["poi_entity", "lifecycle", types.POI_LIFECYCLES],
      ["poi_entity", "position_method", types.POI_POSITION_METHODS],
      ["poi_entity_alias", "reason", types.POI_ALIAS_REASONS],
    ];
    const definitions = await migrated.rows<{ name: string; definition: string }>(
      "SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE contype = 'c' AND conrelid::regclass::text LIKE 'poi\\_%' AND conrelid <> 'public.poi_locations'::regclass",
    );
    for (const [table, column, values] of expected) {
      const definition = definitions.find(
        (row) => row.name === `${table}_${column}_check`,
      )?.definition;
      expect(definition, `${table}.${column}`).toBeDefined();
      expect([...definition!.matchAll(/'([^']+)'::text/g)].map((match) => match[1])).toEqual([
        ...values,
      ]);
    }
    // Every IN-list CHECK of the migration is in the list above: a new one must be added to the types too.
    expect(definitions.filter((row) => /= ANY \(ARRAY\[/.test(row.definition)).length).toBe(
      expected.length,
    );
  });

  it("the admission box of the DDL is the one in shared/poi/region.ts", async () => {
    const ranges = await migrated.rows<{ name: string; definition: string }>(
      "SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname ~ '^poi_(observation|entity)_(lng|lat)_check$' ORDER BY 1",
    );
    const bounds = (name: string) =>
      [...ranges.find((row) => row.name === name)!.definition.matchAll(/\d+\.\d+/g)].map(Number);
    for (const table of ["poi_observation", "poi_entity"]) {
      expect(bounds(`${table}_lng_check`)).toEqual([
        POI_ADMISSION_BOX.minLng,
        POI_ADMISSION_BOX.maxLng,
      ]);
      expect(bounds(`${table}_lat_check`)).toEqual([
        POI_ADMISSION_BOX.minLat,
        POI_ADMISSION_BOX.maxLat,
      ]);
    }
  });

  const VALID: { [Table in keyof PoiTableRows]: PoiTableRows[Table] } = {
    // sha256 of the two bytes `{}`: printf '{}' | shasum -a 256
    poi_rule_set: {
      ruleSetVersion: "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
      canonicalDocument: "{}",
      isActive: true,
    },
    poi_source: {
      sourceId: "nea-hawker-centres",
      publisher: "National Environment Agency",
      datasetId: "d_fixture",
      landingPageUrl: "https://example.invalid/dataset",
      licenceId: "SODL-1.0",
      licenceTextUrl: "https://example.invalid/licence",
      licenceClass: "attribution",
      attribution: "Fixture",
      independenceGroup: "nea",
      anchorRank: 10,
      accessMethod: "anonymous-download",
      declaredCrs: "EPSG:4326",
      positionMethod: "source-point",
      recordKeySpec: "OBJECTID",
      admissionStatus: "candidate",
      ownerDecision: null,
    },
    poi_publication: {
      publicationId: "b".repeat(64),
      sourceId: "nea-hawker-centres",
      contentSha256: "c".repeat(64),
      retrievedAt: "2026-12-01T00:00:00Z",
      upstreamUpdatedAt: null,
      recordCount: 1,
      status: "staged",
      validationReport: {},
      ruleSetVersion: null,
    },
    poi_observation: {
      observationId: "d".repeat(64),
      recordId: "e".repeat(64),
      publicationId: "b".repeat(64),
      sourceId: "nea-hawker-centres",
      kind: "hawker_centre",
      sourceRecordKey: "1",
      rawName: "Fixture Centre",
      normalisedName: "fixture centre",
      nameTokens: ["fixture", "centre"],
      aliases: [],
      labelKind: "name",
      postalCode: "012345",
      stationCodes: [],
      subtype: null,
      lifecycle: "operational",
      rawStatus: "Existing",
      lng: 103.8198,
      lat: 1.3521,
      positionMethod: "source-point",
      geocoder: null,
      geocodeCachedOn: null,
      coordinateChecks: {},
      footprint: null,
      admission: "included",
      exclusionCode: null,
      licenceClass: "attribution",
      sourceProperties: {},
      qualityFlags: [],
    },
    poi_match: {
      obsA: "d".repeat(64),
      obsB: "f".repeat(64),
      recordA: "e".repeat(64),
      recordB: "0".repeat(64),
      decision: "ambiguous",
      ruleIds: ["R-AMB-FALLTHROUGH"],
      ruleSetVersion: "a".repeat(64),
      features: {},
      decidedBy: "rules",
    },
    poi_entity: {
      entityId: "1".repeat(64),
      kind: "hawker_centre",
      ruleSetVersion: "a".repeat(64),
      anchorRecordId: "e".repeat(64),
      name: "Fixture Centre",
      resolutionClass: "unmatched",
      corroborationScope: "single-source-by-design",
      lifecycle: "operational",
      lng: 103.8198,
      lat: 1.3521,
      positionMethod: "source-point",
      positionUncertaintyM: null,
      caveats: ["SINGLE_SOURCE"],
      ambiguousWith: [],
      parentEntityId: null,
    },
    poi_entity_member: { entityId: "1".repeat(64), observationId: "d".repeat(64) },
    poi_entity_alias: {
      oldEntityId: "2".repeat(64),
      newEntityId: "1".repeat(64),
      reason: "anchor-change",
      ruleSetVersion: "a".repeat(64),
    },
  };

  it.each(POI_TABLES)("%s: the schema accepts a valid row", (table) => {
    expect(POI_ROW_SCHEMAS[table].safeParse(VALID[table]).error).toBeUndefined();
  });

  it.each([
    ["an unknown field", "poi_rule_set", { note: "x" }],
    [
      "a rule-set version that is not the hash of its document",
      "poi_rule_set",
      { canonicalDocument: "{ }" },
    ],
    [
      "an ambiguous entity that names no counterpart",
      "poi_entity",
      { resolutionClass: "ambiguous" },
    ],
    ["lng out of the admission box", "poi_observation", { lng: 104.16 }],
    ["lat above the admission box", "poi_observation", { lat: 1.48 }],
    ["lng without lat", "poi_observation", { lat: null }],
    ["a position method without a position", "poi_observation", { lng: null, lat: null }],
    [
      "a geocoded position without its provenance",
      "poi_observation",
      { positionMethod: "geocoded-cache" },
    ],
    ["excluded without a code", "poi_observation", { admission: "excluded" }],
    ["a code on an included row", "poi_observation", { exclusionCode: "STATUS_NOT_EXISTING" }],
    ["a postal code that lost its leading zero", "poi_observation", { postalCode: "12345" }],
    ["a kind outside the six", "poi_observation", { kind: "hdb_block" }],
    ["an id that is not a hash", "poi_observation", { observationId: "1" }],
    ["obsA = obsB", "poi_match", { obsB: "d".repeat(64) }],
    ["no rule id", "poi_match", { ruleIds: [] }],
    ["a pair-level class on an entity", "poi_entity", { resolutionClass: "rejected" }],
    [
      "ambiguous partners on a verified entity",
      "poi_entity",
      { resolutionClass: "verified", ambiguousWith: ["3".repeat(64)] },
    ],
    [
      "a share-alike source admitted without a decision",
      "poi_source",
      { licenceClass: "share-alike", admissionStatus: "admitted" },
    ],
    ["an alias to itself", "poi_entity_alias", { oldEntityId: "1".repeat(64) }],
    ["a second status vocabulary", "poi_publication", { status: "live" }],
  ] as [string, keyof PoiTableRows, Record<string, unknown>][])(
    "the schema refuses %s",
    (_name, table, change) => {
      expect(POI_ROW_SCHEMAS[table].safeParse({ ...VALID[table], ...change }).success).toBe(false);
    },
  );
});
