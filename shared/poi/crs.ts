/**
 * Coordinate checks for POI observations (.kiro/specs/poi-source-integration, R4). Pure arithmetic: no I/O and no
 * database. Stored coordinates are WGS84 longitude then latitude; SVY21 (EPSG:3414) appears here only to compare a
 * source's own SVY21 attributes with the position its geometry gives. In the database SVY21 comes from
 * `ST_Transform` and from nowhere else; `tests/unit/poi-crs.test.ts` holds this projection to PostGIS within a
 * millimetre.
 */
import { isInsideAdmissionBox } from "./region";

/** A source's SVY21 attributes may differ from its transformed geometry by at most this (R4.3). */
export const SVY21_ATTRIBUTE_TOLERANCE_M = 0.05;
/** WGS84 to SVY21 and back may move a point by at most this (R4.5). */
export const SVY21_ROUND_TRIP_TOLERANCE_M = 0.001;
/** A publication with a larger share of mismatching SVY21 attribute pairs is quarantined whole (R2.2). */
export const MAX_SVY21_ATTRIBUTE_MISMATCH_SHARE = 0.1;

/** EPSG:3414: transverse Mercator on the WGS84 ellipsoid, scale 1 at the origin. */
const SVY21 = {
  semiMajorAxisM: 6378137,
  inverseFlattening: 298.257223563,
  originLatDeg: 1 + 22 / 60,
  originLngDeg: 103 + 50 / 60,
  falseEastingM: 28001.642,
  falseNorthingM: 38744.572,
} as const;

const RADIANS = Math.PI / 180;
const flattening = 1 / SVY21.inverseFlattening;
const n = flattening / (2 - flattening);
/** Rectifying radius and the first three Krüger coefficients; the fourth term is below a micrometre here. */
const RECTIFYING_RADIUS_M = (SVY21.semiMajorAxisM / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
const KRUEGER_ALPHA = [
  n / 2 - (2 * n ** 2) / 3 + (5 * n ** 3) / 16,
  (13 * n ** 2) / 48 - (3 * n ** 3) / 5,
  (61 * n ** 3) / 240,
] as const;
const CONFORMAL_FACTOR = (2 * Math.sqrt(n)) / (1 + n);

/** Tangent of the conformal latitude. */
function conformalTangent(latRad: number): number {
  const sine = Math.sin(latRad);
  return Math.sinh(Math.atanh(sine) - CONFORMAL_FACTOR * Math.atanh(CONFORMAL_FACTOR * sine));
}

/** Unscaled northing and easting on the rectifying sphere (Krüger series). */
function kruegerSeries(xi: number, eta: number): { north: number; east: number } {
  let north = xi;
  let east = eta;
  KRUEGER_ALPHA.forEach((alpha, index) => {
    const k = 2 * (index + 1);
    north += alpha * Math.sin(k * xi) * Math.cosh(k * eta);
    east += alpha * Math.cos(k * xi) * Math.sinh(k * eta);
  });
  return { north, east };
}

const ORIGIN_NORTH = kruegerSeries(
  Math.atan(conformalTangent(SVY21.originLatDeg * RADIANS)),
  0,
).north;

export type Svy21Point = { x: number; y: number };

/** WGS84 (longitude, latitude) in degrees to SVY21 metres: `x` is the easting, `y` the northing. */
export function wgs84ToSvy21(lng: number, lat: number): Svy21Point {
  const tangent = conformalTangent(lat * RADIANS);
  const deltaLng = (lng - SVY21.originLngDeg) * RADIANS;
  const xi = Math.atan2(tangent, Math.cos(deltaLng));
  const eta = Math.atanh(Math.sin(deltaLng) / Math.hypot(1, tangent));
  const { north, east } = kruegerSeries(xi, eta);
  return {
    x: SVY21.falseEastingM + RECTIFYING_RADIUS_M * east,
    y: SVY21.falseNorthingM + RECTIFYING_RADIUS_M * (north - ORIGIN_NORTH),
  };
}

export type PointCheck =
  | { ok: true }
  | { ok: false; reason: "NOT_FINITE" | "LNG_LAT_SWAPPED" | "OUTSIDE_ADMISSION_BOX" };

/**
 * Validates a WGS84 point given as (longitude, latitude). A pair that is outside the admission box but inside it
 * once its two numbers are exchanged is reported as swapped; it is never repaired here.
 */
export function checkWgs84Point(lng: number, lat: number): PointCheck {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return { ok: false, reason: "NOT_FINITE" };
  if (isInsideAdmissionBox(lng, lat)) return { ok: true };
  if (isInsideAdmissionBox(lat, lng)) return { ok: false, reason: "LNG_LAT_SWAPPED" };
  return { ok: false, reason: "OUTSIDE_ADMISSION_BOX" };
}

export type Svy21AttributeCheck =
  /** The attributes agree with the geometry within the tolerance. */
  | { flag: null; metres: number }
  /** They agree only when the two attribute numbers are exchanged. `metres` is the distance after exchanging. */
  | { flag: "COORD_ATTR_SWAPPED"; metres: number }
  /** They disagree by `metres` as given and also when exchanged, or are not finite (`metres` is then NaN). */
  | { flag: "COORD_ATTR_MISMATCH"; metres: number };

/**
 * Compares a source's SVY21 attribute pair (`x` easting, `y` northing, as the source names them) with the SVY21
 * position of its WGS84 geometry. The geometry always wins: the result is a flag for the observation, never a
 * corrected coordinate (R4.3).
 */
export function compareSvy21Attributes(
  geometry: { lng: number; lat: number },
  attributes: Svy21Point,
): Svy21AttributeCheck {
  const expected = wgs84ToSvy21(geometry.lng, geometry.lat);
  const asGiven = Math.hypot(attributes.x - expected.x, attributes.y - expected.y);
  if (!Number.isFinite(asGiven)) return { flag: "COORD_ATTR_MISMATCH", metres: Number.NaN };
  if (asGiven <= SVY21_ATTRIBUTE_TOLERANCE_M) return { flag: null, metres: asGiven };
  const exchanged = Math.hypot(attributes.y - expected.x, attributes.x - expected.y);
  if (exchanged <= SVY21_ATTRIBUTE_TOLERANCE_M)
    return { flag: "COORD_ATTR_SWAPPED", metres: exchanged };
  return { flag: "COORD_ATTR_MISMATCH", metres: asGiven };
}

/** The share of rows whose SVY21 attributes do not match, against the quarantine threshold (R2.2). */
export function exceedsSvy21MismatchShare(flaggedRows: number, comparedRows: number): boolean {
  return comparedRows > 0 && flaggedRows / comparedRows > MAX_SVY21_ATTRIBUTE_MISMATCH_SHARE;
}
