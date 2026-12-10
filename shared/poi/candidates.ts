import { POI_CANDIDATE_GROUP_CAP, POI_CANDIDATE_RADII } from "./constants";
import type { PoiKind } from "./kinds";

/**
 * Candidate generation (design section 6, R5): which pairs of observations of one kind the decider gets to see.
 * It proposes pairs and nothing more. No row of its output says that two observations are one place.
 *
 * A pair of included observations of the named publications is a candidate when one of these holds:
 *
 * - spatial: both have a position, and their SVY21 geometries are within the kind's radius. The geometry of an
 *   observation is its footprint when the kind has an outline radius and the observation has a footprint, otherwise
 *   its point. A pair with at least one footprint uses the outline radius (0 m inside the footprint), a pair of two
 *   points the point radius.
 * - postal: at least one of the two has no position, and both carry the same six-digit postal code.
 * - token: at least one of the two has no position, and their persisted name tokens share a token.
 *
 * `ST_ClusterDBSCAN` with `minpoints := 1` only partitions the positioned observations into connected components at
 * the larger radius, so that `ST_DWithin` compares within a component, not across the island. With one point a
 * component needs no core, so the partition does not depend on row order. The component number is never returned.
 *
 * The statement is all or nothing. If a blocking group is larger than the cap ($4) it returns one `oversized_group`
 * row per such group and no `pair` row: a group is reported, never truncated (R5.4). A spatial group is a connected
 * component; a postal or token group is every observation sharing that value, counted only when it holds an
 * observation without a position (a group of positioned observations yields no postal or token pair).
 *
 * Parameters: $1 kind, $2 point radius in metres, $3 outline radius in metres or NULL, $4 group cap,
 * $5 the publication ids to resolve. `sql/neon/verify_poi_candidates.sql` holds a verbatim copy and compares it with
 * a brute-force oracle; `tests/unit/poi-candidates.test.ts` fails when the copy drifts.
 */
export const POI_CANDIDATE_SQL = `WITH obs AS MATERIALIZED (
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
ORDER BY r.row_type, r.obs_a COLLATE "C", r.obs_b COLLATE "C", r.group_blocking, r.group_key COLLATE "C"`;

export type PoiCandidateParams = readonly [
  kind: PoiKind,
  pointMetres: number,
  outlineMetres: number | null,
  groupCap: number,
  publicationIds: readonly string[],
];

/**
 * The parameters of `POI_CANDIDATE_SQL` for one kind; the radii and the cap come from `constants.ts` only.
 *
 * The statement reads no publication status. A runner must pass the accepted publications explicitly (and a staged
 * one only while it resolves it before promotion); a publication that is not named contributes no observation.
 */
export function poiCandidateParams(
  kind: PoiKind,
  publicationIds: readonly string[],
): PoiCandidateParams {
  const radius = POI_CANDIDATE_RADII[kind];
  return [kind, radius.pointMetres, radius.outlineMetres, POI_CANDIDATE_GROUP_CAP, publicationIds];
}

/** One row of `POI_CANDIDATE_SQL`, as the driver returns it. */
export type PoiCandidateSqlRow = {
  row_type: string;
  obs_a: string | null;
  obs_b: string | null;
  same_source: boolean | null;
  blocked_spatial: boolean | null;
  blocked_postal: boolean | null;
  blocked_token: boolean | null;
  distance_m: number | null;
  group_blocking: string | null;
  group_key: string | null;
  group_size: number | null;
};

export const POI_CANDIDATE_BLOCKINGS = ["spatial", "postal", "token"] as const;
export type PoiCandidateBlocking = (typeof POI_CANDIDATE_BLOCKINGS)[number];

/** A proposed pair. `obsA` sorts before `obsB` in byte order. It carries a distance, never a coordinate. */
export type PoiCandidatePair = {
  obsA: string;
  obsB: string;
  sameSource: boolean;
  blockedBy: readonly PoiCandidateBlocking[];
  /** SVY21 metres between the two geometries; null when at least one observation has no position. */
  distanceMetres: number | null;
};

export type PoiOversizedGroup = {
  blocking: PoiCandidateBlocking;
  /** The smallest observation id of a spatial group, or the shared postal code or token. */
  key: string;
  size: number;
};

/** A blocking group exceeded the cap: the run stops, and nothing was truncated (R5.4). */
export class PoiCandidateGroupTooLargeError extends Error {
  readonly groups: readonly PoiOversizedGroup[];
  constructor(groups: readonly PoiOversizedGroup[]) {
    super(
      `POI candidate generation stopped: ${groups.length} group(s) over the size cap: ${groups
        .map((group) => `${group.blocking} ${group.key} (${group.size})`)
        .join(", ")}`,
    );
    this.name = "PoiCandidateGroupTooLargeError";
    this.groups = groups;
  }
}

const isBlocking = (value: string | null): value is PoiCandidateBlocking =>
  (POI_CANDIDATE_BLOCKINGS as readonly string[]).includes(value ?? "");

/**
 * Turns the rows of `POI_CANDIDATE_SQL` into pairs. Throws `PoiCandidateGroupTooLargeError` when the statement
 * reported an oversized group, and a plain error on any row it does not understand: a row is never skipped.
 */
export function parsePoiCandidateRows(rows: readonly PoiCandidateSqlRow[]): PoiCandidatePair[] {
  const groups: PoiOversizedGroup[] = [];
  const pairs: PoiCandidatePair[] = [];
  for (const row of rows) {
    if (row.row_type === "oversized_group") {
      if (!isBlocking(row.group_blocking) || row.group_key === null || row.group_size === null)
        throw new Error(`Malformed oversized-group row: ${JSON.stringify(row)}`);
      groups.push({ blocking: row.group_blocking, key: row.group_key, size: row.group_size });
      continue;
    }
    const blockedBy = POI_CANDIDATE_BLOCKINGS.filter(
      (blocking) => row[`blocked_${blocking}`] === true,
    );
    if (
      row.row_type !== "pair" ||
      row.obs_a === null ||
      row.obs_b === null ||
      row.same_source === null ||
      blockedBy.length === 0 ||
      !(row.obs_a < row.obs_b) ||
      (row.distance_m === null) === blockedBy.includes("spatial") ||
      (row.distance_m !== null && !(Number.isFinite(row.distance_m) && row.distance_m >= 0))
    )
      throw new Error(`Malformed candidate row: ${JSON.stringify(row)}`);
    pairs.push({
      obsA: row.obs_a,
      obsB: row.obs_b,
      sameSource: row.same_source,
      blockedBy,
      distanceMetres: row.distance_m,
    });
  }
  if (groups.length > 0) throw new PoiCandidateGroupTooLargeError(groups);
  return pairs;
}
