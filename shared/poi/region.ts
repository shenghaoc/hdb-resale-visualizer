/**
 * The POI admission region (.kiro/specs/poi-source-integration, design section 3). A coordinate outside it is a
 * hard validation failure for its whole publication. It is a box, not a land mask: open water inside it passes.
 *
 * Longitude and the southern bound are those of the nearby request box (`parseNearbyPlacesRequest` in
 * `shared/nearby-places.ts`); the northern bound is lower (1.47 against 1.55). `sql/neon/002_poi_provenance.sql`
 * repeats these numbers in its CHECK constraints; `tests/unit/poi-crs.test.ts` fails if the two differ.
 */
export const POI_ADMISSION_BOX = {
  minLng: 103.55,
  maxLng: 104.15,
  minLat: 1.15,
  maxLat: 1.47,
} as const;

/**
 * The bounding rectangle, in SVY21 (EPSG:3414) metres, of the `ST_Transform` image of the admission box, widened
 * outwards to whole metres. `x` is the easting and `y` the northing. The same four numbers guard
 * `poi_assert_svy21` in the migration; `sql/neon/verify_poi_crs.sql` recomputes them with PostGIS.
 */
export const POI_SVY21_IMAGE_BOUNDS = {
  minX: -3533,
  maxX: 63246,
  minY: 14786,
  maxY: 50174,
} as const;

export function isInsideAdmissionBox(lng: number, lat: number): boolean {
  return (
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= POI_ADMISSION_BOX.minLng &&
    lng <= POI_ADMISSION_BOX.maxLng &&
    lat >= POI_ADMISSION_BOX.minLat &&
    lat <= POI_ADMISSION_BOX.maxLat
  );
}

export function isInsideSvy21Image(x: number, y: number): boolean {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= POI_SVY21_IMAGE_BOUNDS.minX &&
    x <= POI_SVY21_IMAGE_BOUNDS.maxX &&
    y >= POI_SVY21_IMAGE_BOUNDS.minY &&
    y <= POI_SVY21_IMAGE_BOUNDS.maxY
  );
}
