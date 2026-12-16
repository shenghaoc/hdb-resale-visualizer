import type { PoiKind } from "./kinds";

/**
 * Candidate-generation constants (design section 6). This file is the one place they are written down: the SQL
 * candidate query imports them, the decision bands of `decide.ts` use each radius as their outer limit `rb`, and the
 * rule-set document hashes them into `rule_set_version` (R7.5). All distances are SVY21 metres.
 */

export type PoiCandidateRadius = {
  /** Block radius between two points of the kind. */
  readonly pointMetres: number;
  /** Block radius between a point and an outline's footprint (0 inside it), or null when the kind has no outlines. */
  readonly outlineMetres: number | null;
};

export const POI_CANDIDATE_RADII: Readonly<Record<PoiKind, PoiCandidateRadius>> = {
  mrt_station: { pointMetres: 500, outlineMetres: 300 },
  mrt_exit: { pointMetres: 100, outlineMetres: null },
  // Registers block on postal code and name tokens; the radius applies only when both sides have a geometry.
  school: { pointMetres: 600, outlineMetres: null },
  supermarket: { pointMetres: 400, outlineMetres: null },
  hawker_centre: { pointMetres: 400, outlineMetres: null },
  // Containment in a park footprint is distance 0; the outline band of design section 8 ends at 300 m.
  park: { pointMetres: 800, outlineMetres: 300 },
};

/** A candidate group larger than this stops the run and is reported, never truncated (R5.4). */
export const POI_CANDIDATE_GROUP_CAP = 200;
