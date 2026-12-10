import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import {
  parsePoiCandidateRows,
  POI_CANDIDATE_SQL,
  PoiCandidateGroupTooLargeError,
  poiCandidateParams,
  type PoiCandidatePair,
  type PoiCandidateSqlRow,
} from "../../shared/poi/candidates";
import { POI_CANDIDATE_GROUP_CAP, POI_CANDIDATE_RADII } from "../../shared/poi/constants";
import { POI_KINDS, type PoiKind } from "../../shared/poi/kinds";
import {
  CANDIDATE_FIXTURE,
  CANDIDATE_FIXTURE_PAIRS,
  FIXTURE_PUBLICATIONS,
  loadCandidateFixture,
} from "../helpers/poiCandidateFixture";
import {
  createNeonBranchFixture,
  neonSql,
  POSTGIS_TEST_TIMEOUT_MS,
  type PostgisDb,
} from "../helpers/poiPostgis";

/**
 * Candidate generation (T4.1, T4.2), executed on PostgreSQL with PostGIS in process (PGlite): the shipped statement
 * on a synthetic fixture whose pairs are derived by hand, and `sql/neon/verify_poi_candidates.sql` run as
 * `psql -f` runs it. The verifier is also run with one rule of the statement broken, and must refuse each.
 */
vi.setConfig({ testTimeout: POSTGIS_TEST_TIMEOUT_MS, hookTimeout: POSTGIS_TEST_TIMEOUT_MS });

const VERIFIER = neonSql("verify_poi_candidates.sql");
const PUBLICATIONS = Object.values(FIXTURE_PUBLICATIONS);

/** The verifier with `statement` in place of its copy of the shipped one. */
const verifierOf = (statement: string) => {
  const parts = VERIFIER.split("$candidate_sql$");
  expect(parts).toHaveLength(3);
  return `${parts[0]}$candidate_sql$${statement}$candidate_sql$${parts[2]}`;
};
/** The shipped statement with every occurrence of `from` replaced; `from` must occur exactly `times` times. */
const broken = (from: string, to: string, times = 1) => {
  expect(POI_CANDIDATE_SQL.split(from), `"${from}"`).toHaveLength(times + 1);
  return POI_CANDIDATE_SQL.replaceAll(from, to);
};

let migrated: PostgisDb;
let loaded: PostgisDb;
let labels: Map<string, string>;

const candidateRows = (db: PostgisDb, kind: PoiKind, cap?: number) => {
  const params: unknown[] = [...poiCandidateParams(kind, PUBLICATIONS)];
  if (cap !== undefined) params[3] = cap;
  return db.rows<PoiCandidateSqlRow>(POI_CANDIDATE_SQL, params);
};
const describePair = (pair: PoiCandidatePair) =>
  `${[labels.get(pair.obsA), labels.get(pair.obsB)].sort().join("|")}|${pair.blockedBy.join("+")}`;

beforeAll(async () => {
  migrated = await createNeonBranchFixture();
  await migrated.run(neonSql("002_poi_provenance.sql"));
  loaded = await migrated.fork();
  labels = await loadCandidateFixture(loaded);
});

afterAll(async () => {
  await loaded?.close();
  await migrated?.close();
});

describe("shared/poi/candidates.ts", () => {
  it("takes its radii and its cap from shared/poi/constants.ts", () => {
    for (const kind of POI_KINDS) {
      const radius = POI_CANDIDATE_RADII[kind];
      expect(poiCandidateParams(kind, ["p"])).toEqual([
        kind,
        radius.pointMetres,
        radius.outlineMetres,
        POI_CANDIDATE_GROUP_CAP,
        ["p"],
      ]);
    }
    // No distance is written into the statement itself.
    expect(POI_CANDIDATE_SQL.replace(/\$[1-5]\b/g, "")).not.toMatch(/\b\d{3,}\b/);
  });

  it.each(POI_KINDS)(
    "%s: yields exactly the pairs derived by hand from the fixture",
    async (kind) => {
      const pairs = parsePoiCandidateRows(await candidateRows(loaded, kind));
      expect(pairs.map(describePair).sort()).toEqual([...CANDIDATE_FIXTURE_PAIRS[kind]].sort());
      for (const pair of pairs) expect(pair.obsA < pair.obsB).toBe(true);
    },
  );

  it("reports the distance in SVY21 metres, and no coordinate", async () => {
    const rows = await candidateRows(loaded, "hawker_centre");
    const byPair = new Map(
      parsePoiCandidateRows(rows).map((pair) => [describePair(pair), pair.distanceMetres]),
    );
    expect(byPair.get("h-chain-1|h-chain-2|spatial")).toBeCloseTo(300, 3);
    expect(byPair.get("h-edge-0|h-edge-in|spatial")).toBeCloseTo(399.5, 3);
    expect(Object.keys(rows[0])).toEqual([
      "row_type",
      "obs_a",
      "obs_b",
      "same_source",
      "blocked_spatial",
      "blocked_postal",
      "blocked_token",
      "distance_m",
      "group_blocking",
      "group_key",
      "group_size",
    ]);
    const park = parsePoiCandidateRows(await candidateRows(loaded, "park"));
    expect(
      park.find((pair) => describePair(pair) === "p-inside|p-outline|spatial")?.distanceMetres,
    ).toBe(0);
  });

  it("marks a pair of one source, and leaves the decision to the decider", async () => {
    const pairs = parsePoiCandidateRows(await candidateRows(loaded, "hawker_centre"));
    expect(pairs.filter((pair) => pair.sameSource).map(describePair)).toEqual([
      "h-same-1|h-same-2|spatial",
    ]);
  });

  it("stops on an oversized group and reports it: no pair is returned, nothing is truncated", async () => {
    // The chain of three is one connected component. With a cap of 2 the statement returns the group, and no pair.
    const rows = await candidateRows(loaded, "hawker_centre", 2);
    expect(rows.map((row) => row.row_type)).toEqual(["oversized_group"]);
    expect(rows[0]).toMatchObject({ group_blocking: "spatial", group_size: 3 });
    expect(labels.get(rows[0].group_key ?? "")).toMatch(/^h-chain-/);
    expect(() => parsePoiCandidateRows(rows)).toThrow(PoiCandidateGroupTooLargeError);
    expect(() => parsePoiCandidateRows(rows)).toThrow(/spatial [0-9a-f]{64} \(3\)/);
    // At the cap itself the run goes on.
    expect(parsePoiCandidateRows(await candidateRows(loaded, "hawker_centre", 3))).toHaveLength(5);
  });

  it("applies the cap to postal and token groups that hold a record without a position", async () => {
    const rows = await candidateRows(loaded, "school", 2);
    expect(
      rows.map((row) => [row.row_type, row.group_blocking, row.group_key, row.group_size]),
    ).toEqual([["oversized_group", "postal", "123456", 3]]);
    const tokens = await candidateRows(loaded, "school", 1);
    expect(
      tokens.filter((row) => row.group_blocking === "token").map((row) => row.group_key),
    ).toEqual(["CHU", "KANG", "ZHENGHUA"]);
    // SAME is shared by two schools that both have a position: it yields no token pair, so it is not a group.
    expect(tokens.some((row) => row.row_type === "pair")).toBe(false);
  });

  it("resolves only the publications it is given", async () => {
    const onlyA = await loaded.rows<PoiCandidateSqlRow>(POI_CANDIDATE_SQL, [
      ...poiCandidateParams("hawker_centre", [FIXTURE_PUBLICATIONS.a]),
    ]);
    expect(parsePoiCandidateRows(onlyA).map(describePair)).toEqual(["h-same-1|h-same-2|spatial"]);
    expect(await candidateRows(migrated, "hawker_centre")).toEqual([]);
  });

  describe("parsePoiCandidateRows", () => {
    const pair: PoiCandidateSqlRow = {
      row_type: "pair",
      obs_a: "a",
      obs_b: "b",
      same_source: false,
      blocked_spatial: true,
      blocked_postal: false,
      blocked_token: false,
      distance_m: 12.5,
      group_blocking: null,
      group_key: null,
      group_size: null,
    };
    it("reads a pair", () => {
      expect(parsePoiCandidateRows([pair])).toEqual([
        { obsA: "a", obsB: "b", sameSource: false, blockedBy: ["spatial"], distanceMetres: 12.5 },
      ]);
    });
    it.each<[string, Partial<PoiCandidateSqlRow>]>([
      ["an unknown row type", { row_type: "note" }],
      ["a pair out of order", { obs_a: "b", obs_b: "a" }],
      ["a pair with itself", { obs_b: "a" }],
      ["a pair no blocking proposed", { blocked_spatial: false, distance_m: null }],
      ["a spatial pair without a distance", { distance_m: null }],
      [
        "a distance on a pair that is not spatial",
        { blocked_spatial: false, blocked_postal: true },
      ],
      ["a negative distance", { distance_m: -1 }],
      ["a distance that is not a number", { distance_m: Number.NaN }],
      ["a missing id", { obs_a: null }],
    ])("refuses %s instead of skipping it", (_name, change) => {
      expect(() => parsePoiCandidateRows([pair, { ...pair, ...change }])).toThrow(
        /Malformed candidate row/,
      );
    });
    it("throws on an oversized group even when pairs came with it", () => {
      const group = {
        ...pair,
        row_type: "oversized_group",
        group_blocking: "token",
        group_key: "PRIMARY",
        group_size: 201,
      };
      expect(() => parsePoiCandidateRows([pair, group])).toThrow("token PRIMARY (201)");
      expect(() => parsePoiCandidateRows([{ ...group, group_blocking: "other" }])).toThrow(
        /Malformed oversized-group row/,
      );
    });
  });
});

describe("sql/neon/verify_poi_candidates.sql", () => {
  it("holds a verbatim copy of POI_CANDIDATE_SQL, so a passing run verifies the shipped statement", () => {
    const parts = VERIFIER.split("$candidate_sql$");
    expect(parts).toHaveLength(3);
    expect(parts[1]).toBe(POI_CANDIDATE_SQL);
  });

  it("repeats the radii and the cap of shared/poi/constants.ts", () => {
    const table = VERIFIER.split("FOR k IN SELECT * FROM (VALUES")[1].split(") AS kinds(")[0];
    const rows = [
      ...table.matchAll(
        /\('([a-z_]+)', (\d+)(?:::double precision)?, (\d+|NULL)(?:::double precision)?\)/g,
      ),
    ];
    expect(
      Object.fromEntries(
        rows.map((m) => [
          m[1],
          { pointMetres: Number(m[2]), outlineMetres: m[3] === "NULL" ? null : Number(m[3]) },
        ]),
      ),
    ).toEqual(POI_CANDIDATE_RADII);
    expect(VERIFIER).toContain(`group_cap constant integer := ${POI_CANDIDATE_GROUP_CAP};`);
  });

  it("passes on the fixture, in a READ ONLY transaction that it rolls back", async () => {
    expect(VERIFIER).toMatch(/^BEGIN READ ONLY;$/m);
    expect(VERIFIER.trimEnd().endsWith("ROLLBACK;")).toBe(true);
    await loaded.run(VERIFIER);
    await expect(loaded.run(VERIFIER.replace("BEGIN READ ONLY;", "BEGIN;"))).rejects.toThrow(
      "must run in a READ ONLY transaction",
    );
  });

  it("needs migration 002, and fails on a branch with no observation instead of passing with nothing checked", async () => {
    const bare = await createNeonBranchFixture();
    try {
      await expect(bare.run(VERIFIER)).rejects.toThrow("needs sql/neon/002_poi_provenance.sql");
    } finally {
      await bare.close();
    }
    await expect(migrated.run(VERIFIER)).rejects.toThrow(
      /these observations cannot detect that mistake/,
    );
  });

  it("fails when the fixture has no pair that DBSCAN with minpoints 3 would lose", async () => {
    const thin = await migrated.fork();
    try {
      await loadCandidateFixture(
        thin,
        CANDIDATE_FIXTURE.filter((o) => o.label.startsWith("h-chain-")),
      );
      await expect(thin.run(VERIFIER)).rejects.toThrow(
        /minpoints: the statement with minpoints := 3 equals the oracle/,
      );
    } finally {
      await thin.close();
    }
  });

  /** The shipped statement with one rule broken, and what the verifier must report. */
  const MUTANTS: [name: string, statement: () => string, report: RegExp][] = [
    [
      "distances in degrees (WGS84 geometry, guard removed)",
      () =>
        broken("public.poi_assert_svy21(o.loc_svy21)", "ST_Transform(o.loc_svy21, 4326)")
          .replace(
            "public.poi_assert_svy21(o.footprint_svy21)",
            "ST_Transform(o.footprint_svy21, 4326)",
          )
          .replaceAll("public.poi_assert_svy21(", "("),
      /hawker_centre: 5 missing, 55 extra/,
    ],
    [
      "WGS84 geometry with the guard in place (the guard itself stops the run)",
      () => broken("public.poi_assert_svy21(o.loc_svy21)", "ST_Transform(o.loc_svy21, 4326)"),
      /SRID 4326|not SVY21|3414/i,
    ],
    [
      "DBSCAN with minpoints := 3",
      () => broken("minpoints := 1", "minpoints := 3"),
      /hawker_centre: 3 missing, 0 extra/,
    ],
    [
      "the outline radius ignored",
      () =>
        broken(
          "CASE WHEN a.is_outline OR b.is_outline THEN $3::double precision ELSE $2::double precision END",
          "$2::double precision",
        ),
      /park: 0 missing, 1 extra/,
    ],
    [
      "no postal blocking",
      () => broken("b.postal_code = a.postal_code", "false"),
      /school: 3 missing, 1 extra/,
    ],
    [
      "no token blocking",
      () => broken("b.name_tokens && a.name_tokens", "false"),
      /school: 2 missing, 1 extra/,
    ],
    [
      "postal and token blocking applied to two positioned records",
      () => broken("  WHERE a.geom IS NULL OR b.geom IS NULL\n", "", 2),
      /school: \d+ missing, \d+ extra/,
    ],
    [
      "excluded observations kept",
      () => broken(" AND o.admission = 'included'", ""),
      /hawker_centre: 0 missing, 2 extra/,
    ],
    [
      "every publication read, not the ones named",
      () => broken(" AND o.publication_id = ANY($5::text[])", " AND $5::text[] IS NOT NULL"),
      /hawker_centre: 0 missing, 2 extra/,
    ],
    [
      "a result that depends on input order (the component of the first row is dropped)",
      () =>
        broken(
          "  FROM obs WHERE obs.geom IS NOT NULL\n)",
          "  FROM obs WHERE obs.geom IS NOT NULL AND obs.observation_id <> (SELECT observation_id FROM obs LIMIT 1)\n)",
        ),
      /input order [a-f] gives a different pair digest/,
    ],
  ];
  it.each(MUTANTS)("refuses a statement with %s", async (_name, statement, report) => {
    await expect(loaded.run(verifierOf(statement()))).rejects.toThrow(report);
  });
});
