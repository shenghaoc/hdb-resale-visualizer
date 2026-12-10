/**
 * Synthetic observations for the candidate-generation tests. Positions are given in SVY21 metres, so every distance
 * below can be read off the numbers; the insert converts them to the WGS84 values the table stores. No row comes
 * from a real source.
 */
import type { PoiKind } from "../../shared/poi/kinds";
import type { PostgisDb } from "./poiPostgis";

type Source = "a" | "b" | "c";
export type FixtureObservation = {
  label: string;
  kind: PoiKind;
  source: Source;
  /** SVY21 easting, northing in metres. */
  at?: readonly [number, number];
  /** SVY21 rectangle: xmin, ymin, xmax, ymax. */
  footprint?: readonly [number, number, number, number];
  postal?: string;
  tokens?: readonly string[];
  excluded?: true;
  /** In the superseded publication of source a, which no run resolves. */
  superseded?: true;
};

export const CANDIDATE_FIXTURE: readonly FixtureObservation[] = [
  // hawker_centre, radius 400 m. A chain: 1-2 and 2-3 are 300 m apart, 1-3 is 600 m (one component, not a pair).
  { label: "h-chain-1", kind: "hawker_centre", source: "a", at: [20000, 30000] },
  { label: "h-chain-2", kind: "hawker_centre", source: "b", at: [20300, 30000] },
  { label: "h-chain-3", kind: "hawker_centre", source: "a", at: [20600, 30000] },
  // Rows that must never appear: excluded, and in a publication that is not resolved.
  { label: "h-excluded", kind: "hawker_centre", source: "c", at: [20100, 30000], excluded: true },
  { label: "h-old", kind: "hawker_centre", source: "a", at: [20150, 30000], superseded: true },
  // Two points with no third neighbour: DBSCAN with minpoints 3 calls both noise.
  { label: "h-iso-1", kind: "hawker_centre", source: "a", at: [24000, 30000] },
  { label: "h-iso-2", kind: "hawker_centre", source: "b", at: [24200, 30000] },
  // The radius itself: 399.5 m is in, 400.5 m is out.
  { label: "h-edge-0", kind: "hawker_centre", source: "a", at: [27000, 30000] },
  { label: "h-edge-in", kind: "hawker_centre", source: "b", at: [27399.5, 30000] },
  { label: "h-edge-out", kind: "hawker_centre", source: "c", at: [26599.5, 30000] },
  // Two records of one source are still a candidate pair (the intra-source policy decides).
  { label: "h-same-1", kind: "hawker_centre", source: "a", at: [30000, 33000] },
  { label: "h-same-2", kind: "hawker_centre", source: "a", at: [30100, 33000] },
  { label: "h-alone", kind: "hawker_centre", source: "c", at: [35000, 35000] },
  // park: two points pair within 800 m; a point and an outline within 300 m of the footprint (0 m inside it).
  { label: "p-point-1", kind: "park", source: "a", at: [20000, 24000] },
  { label: "p-point-2", kind: "park", source: "b", at: [20700, 24000] },
  {
    label: "p-outline",
    kind: "park",
    source: "c",
    at: [24200, 24150],
    footprint: [24000, 24000, 24400, 24300],
  },
  { label: "p-inside", kind: "park", source: "a", at: [24100, 24100] },
  { label: "p-near", kind: "park", source: "b", at: [24650, 24150] },
  // 500 m from the footprint: within the point radius, outside the outline radius.
  { label: "p-far", kind: "park", source: "a", at: [24900, 24150] },
  // mrt_station: an outline with no point of its own still has a geometry.
  {
    label: "s-outline-only",
    kind: "mrt_station",
    source: "b",
    footprint: [28000, 24000, 28200, 24100],
  },
  { label: "s-point", kind: "mrt_station", source: "a", at: [28350, 24050] },
  { label: "s-far", kind: "mrt_station", source: "c", at: [28900, 24050] },
  // mrt_exit, radius 100 m, no outline radius: a footprint is ignored and the point is used.
  { label: "e-1", kind: "mrt_exit", source: "a", at: [32000, 24000] },
  { label: "e-2", kind: "mrt_exit", source: "b", at: [32080, 24000] },
  { label: "e-3", kind: "mrt_exit", source: "c", at: [32200, 24000] },
  {
    label: "e-footprint",
    kind: "mrt_exit",
    source: "b",
    at: [32600, 24050],
    footprint: [32500, 24000, 32700, 24100],
  },
  { label: "e-beside", kind: "mrt_exit", source: "a", at: [32760, 24050] },
  // school: registers. A record without a position is blocked by postal code and by name token.
  { label: "sc-postal-1", kind: "school", source: "a", postal: "123456", tokens: ["ZHENGHUA"] },
  { label: "sc-postal-2", kind: "school", source: "b", postal: "123456", tokens: ["ZHONGHUA"] },
  { label: "sc-both", kind: "school", source: "c", postal: "123456", tokens: ["ZHENGHUA"] },
  { label: "sc-token-1", kind: "school", source: "a", tokens: ["YIO", "CHU", "KANG"] },
  {
    label: "sc-token-2",
    kind: "school",
    source: "b",
    at: [20000, 36000],
    postal: "654321",
    tokens: ["CHUA", "CHU", "KANG"],
  },
  {
    label: "sc-spatial",
    kind: "school",
    source: "c",
    at: [20400, 36000],
    postal: "654321",
    tokens: ["OTHER"],
  },
  // Both have a position, 700 m apart: the shared postal code and token do not make them a pair.
  {
    label: "sc-apart-1",
    kind: "school",
    source: "a",
    at: [26000, 36000],
    postal: "111111",
    tokens: ["SAME"],
  },
  {
    label: "sc-apart-2",
    kind: "school",
    source: "b",
    at: [26700, 36000],
    postal: "111111",
    tokens: ["SAME"],
  },
  { label: "sc-nothing", kind: "school", source: "a" },
  // supermarket: one side has a position, the other only a postal code.
  {
    label: "sm-register",
    kind: "supermarket",
    source: "a",
    postal: "222222",
    tokens: ["FAIRMART"],
  },
  {
    label: "sm-geocoded",
    kind: "supermarket",
    source: "b",
    at: [30000, 36000],
    postal: "222222",
    tokens: ["VALUE"],
  },
];

/** The pairs the fixture must yield, derived by hand from the distances above: `first|second|blockings`. */
export const CANDIDATE_FIXTURE_PAIRS: Readonly<Record<PoiKind, readonly string[]>> = {
  hawker_centre: [
    "h-chain-1|h-chain-2|spatial",
    "h-chain-2|h-chain-3|spatial",
    "h-edge-0|h-edge-in|spatial",
    "h-iso-1|h-iso-2|spatial",
    "h-same-1|h-same-2|spatial",
  ],
  park: [
    "p-far|p-near|spatial",
    "p-inside|p-near|spatial",
    "p-inside|p-outline|spatial",
    "p-near|p-outline|spatial",
    "p-point-1|p-point-2|spatial",
  ],
  mrt_station: ["s-outline-only|s-point|spatial"],
  mrt_exit: ["e-1|e-2|spatial"],
  school: [
    "sc-both|sc-postal-1|postal+token",
    "sc-both|sc-postal-2|postal",
    "sc-postal-1|sc-postal-2|postal",
    "sc-spatial|sc-token-2|spatial",
    "sc-token-1|sc-token-2|token",
  ],
  supermarket: ["sm-geocoded|sm-register|postal"],
};

const hex = (digit: string) => digit.repeat(64);
export const FIXTURE_PUBLICATIONS = { a: hex("a"), b: hex("b"), c: hex("c") } as const;
const SUPERSEDED_PUBLICATION = hex("d");

/** Loads the sources, their publications and `observations`. Returns label by observation id. */
export async function loadCandidateFixture(
  fixture: PostgisDb,
  observations: readonly FixtureObservation[] = CANDIDATE_FIXTURE,
): Promise<Map<string, string>> {
  await fixture.db.exec(`
    INSERT INTO public.poi_source (source_id, publisher, dataset_id, landing_page_url, licence_id, licence_text_url,
      licence_class, attribution, independence_group, anchor_rank, access_method, declared_crs, position_method,
      record_key_spec, admission_status)
    SELECT 'fixture-' || s, 'Fixture', 'd_' || s, 'https://example.invalid/' || s, 'SODL-1.0',
      'https://example.invalid/licence', 'attribution', 'Fixture ' || s, 'group-' || s, rank,
      'anonymous-download', 'EPSG:4326', 'source-point', 'OBJECTID', 'admitted'
    FROM (VALUES ('a', 10), ('b', 20), ('c', 30)) AS sources(s, rank);
    INSERT INTO public.poi_publication (publication_id, source_id, content_sha256, retrieved_at, record_count, status)
    VALUES
      ('${FIXTURE_PUBLICATIONS.a}', 'fixture-a', '${hex("1")}', '2026-12-01T00:00:00Z', 0, 'accepted'),
      ('${FIXTURE_PUBLICATIONS.b}', 'fixture-b', '${hex("2")}', '2026-12-01T00:00:00Z', 0, 'accepted'),
      ('${FIXTURE_PUBLICATIONS.c}', 'fixture-c', '${hex("3")}', '2026-12-01T00:00:00Z', 0, 'staged'),
      ('${SUPERSEDED_PUBLICATION}', 'fixture-a', '${hex("4")}', '2026-11-01T00:00:00Z', 0, 'superseded');
  `);
  const labels = new Map<string, string>();
  for (const o of observations) {
    // Test-only construction: the SVY21 metres are labelled 3414 and converted, which is how a position given in
    // metres becomes the WGS84 value the table stores.
    const rows = await fixture.rows<{ observation_id: string }>(
      `INSERT INTO public.poi_observation (observation_id, record_id, publication_id, source_id, kind,
         source_record_key, label_kind, lifecycle, postal_code, name_tokens, lng, lat, position_method, footprint,
         admission, exclusion_code, licence_class)
       SELECT id, id, $2, $3, $4, $1, 'name', 'operational', $5, $6::text[], ST_X(p.wgs), ST_Y(p.wgs),
         CASE WHEN $7::float8 IS NULL THEN 'none' WHEN $9::float8 IS NULL THEN 'source-point' ELSE 'source-polygon' END,
         ST_Multi(ST_Transform(ST_MakeEnvelope($9::float8, $10::float8, $11::float8, $12::float8, 3414), 4326)),
         CASE WHEN $13::boolean THEN 'excluded' ELSE 'included' END,
         CASE WHEN $13::boolean THEN 'FIXTURE_EXCLUDED' END, 'attribution'
       FROM (SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex') AS id) AS i
       CROSS JOIN (SELECT ST_Transform(ST_SetSRID(ST_MakePoint($7::float8, $8::float8), 3414), 4326) AS wgs) AS p
       RETURNING observation_id`,
      [
        o.label,
        o.superseded ? SUPERSEDED_PUBLICATION : FIXTURE_PUBLICATIONS[o.source],
        `fixture-${o.source}`,
        o.kind,
        o.postal ?? null,
        o.tokens ?? [],
        o.at?.[0] ?? null,
        o.at?.[1] ?? null,
        ...(o.footprint ?? [null, null, null, null]),
        o.excluded ?? false,
      ],
    );
    labels.set(rows[0].observation_id, o.label);
  }
  return labels;
}
