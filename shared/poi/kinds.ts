/** The six PostGIS nearby kinds that the POI source integration resolves (.kiro/specs/poi-source-integration). */
export const POI_KINDS = [
  "mrt_station",
  "mrt_exit",
  "school",
  "supermarket",
  "hawker_centre",
  "park",
] as const;

export type PoiKind = (typeof POI_KINDS)[number];
