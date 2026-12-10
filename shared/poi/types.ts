/**
 * Row shapes of the POI provenance tables (`sql/neon/002_poi_provenance.sql`; .kiro/specs/poi-source-integration,
 * design section 10). One type per table, one field per writable column in camelCase; the generated columns
 * (`location`, `loc_svy21`, `footprint_svy21`) are not part of a row. The Zod schemas are in
 * `scripts/lib/poi-schemas.ts`, and `tests/unit/poi-schema.test.ts` holds the three (DDL, types, schemas) together.
 */

export const POI_KINDS = [
  "mrt_station",
  "mrt_exit",
  "school",
  "supermarket",
  "hawker_centre",
  "park",
] as const;
export const POI_LICENCE_CLASSES = ["permissive", "attribution", "share-alike"] as const;
/** Best first: the order that picks an entity's position (design section 8). */
export const POI_POSITION_METHODS = [
  "source-point",
  "source-polygon",
  "derived-centroid",
  "geocoded-cache",
  "none",
] as const;
export const POI_ADMISSION_STATUSES = ["candidate", "admitted", "excluded"] as const;
export const POI_PUBLICATION_STATUSES = [
  "staged",
  "accepted",
  "quarantined",
  "superseded",
] as const;
export const POI_LABEL_KINDS = ["name", "code", "address", "none"] as const;
export const POI_LIFECYCLES = [
  "operational",
  "planned",
  "under-construction",
  "interim",
  "closed",
  "unknown",
] as const;
export const POI_ADMISSIONS = ["included", "excluded"] as const;
export const POI_PAIR_DECISIONS = ["verified", "rule-supported", "ambiguous", "rejected"] as const;
export const POI_RESOLUTION_CLASSES = [
  "verified",
  "rule-supported",
  "ambiguous",
  "unmatched",
] as const;
export const POI_CORROBORATION_SCOPES = [
  "multi-source",
  "single-source-by-design",
  "single-source-uncorroborated",
] as const;
export const POI_DECIDED_BY = ["rules", "owner-override"] as const;
export const POI_ALIAS_REASONS = ["merge", "split", "anchor-change"] as const;

export type PoiKind = (typeof POI_KINDS)[number];
export type PoiLicenceClass = (typeof POI_LICENCE_CLASSES)[number];
export type PoiPositionMethod = (typeof POI_POSITION_METHODS)[number];
export type PoiAdmissionStatus = (typeof POI_ADMISSION_STATUSES)[number];
export type PoiPublicationStatus = (typeof POI_PUBLICATION_STATUSES)[number];
export type PoiLabelKind = (typeof POI_LABEL_KINDS)[number];
export type PoiLifecycle = (typeof POI_LIFECYCLES)[number];
export type PoiAdmission = (typeof POI_ADMISSIONS)[number];
export type PoiPairDecision = (typeof POI_PAIR_DECISIONS)[number];
export type PoiResolutionClass = (typeof POI_RESOLUTION_CLASSES)[number];
export type PoiCorroborationScope = (typeof POI_CORROBORATION_SCOPES)[number];
export type PoiDecidedBy = (typeof POI_DECIDED_BY)[number];
export type PoiAliasReason = (typeof POI_ALIAS_REASONS)[number];

/** A JSON object column (`jsonb` constrained to an object). */
export type PoiJsonObject = Record<string, unknown>;

/** A GeoJSON MultiPolygon in WGS84, positions as [longitude, latitude]. */
export type PoiMultiPolygon = {
  type: "MultiPolygon";
  coordinates: number[][][][];
};

export type PoiSourceRow = {
  sourceId: string;
  publisher: string;
  datasetId: string;
  landingPageUrl: string;
  licenceId: string;
  licenceTextUrl: string;
  licenceClass: PoiLicenceClass;
  attribution: string;
  independenceGroup: string;
  anchorRank: number;
  accessMethod: string;
  declaredCrs: string;
  positionMethod: PoiPositionMethod;
  recordKeySpec: string;
  admissionStatus: PoiAdmissionStatus;
  ownerDecision: string | null;
};

export type PoiPublicationRow = {
  publicationId: string;
  sourceId: string;
  contentSha256: string;
  /** ISO 8601 with an offset; stored as `timestamptz`. */
  retrievedAt: string;
  upstreamUpdatedAt: string | null;
  recordCount: number;
  status: PoiPublicationStatus;
  validationReport: PoiJsonObject;
  ruleSetVersion: string | null;
};

export type PoiObservationRow = {
  observationId: string;
  recordId: string;
  publicationId: string;
  sourceId: string;
  kind: PoiKind;
  sourceRecordKey: string;
  rawName: string | null;
  normalisedName: string | null;
  nameTokens: string[];
  aliases: string[];
  labelKind: PoiLabelKind;
  postalCode: string | null;
  stationCodes: string[];
  subtype: string | null;
  lifecycle: PoiLifecycle;
  rawStatus: string | null;
  lng: number | null;
  lat: number | null;
  positionMethod: PoiPositionMethod;
  geocoder: string | null;
  /** `YYYY-MM-DD`; stored as `date`. */
  geocodeCachedOn: string | null;
  coordinateChecks: PoiJsonObject;
  footprint: PoiMultiPolygon | null;
  admission: PoiAdmission;
  exclusionCode: string | null;
  licenceClass: PoiLicenceClass;
  sourceProperties: PoiJsonObject;
  qualityFlags: string[];
};

export type PoiMatchRow = {
  obsA: string;
  obsB: string;
  recordA: string;
  recordB: string;
  decision: PoiPairDecision;
  ruleIds: string[];
  ruleSetVersion: string;
  features: PoiJsonObject;
  decidedBy: PoiDecidedBy;
};

export type PoiEntityRow = {
  entityId: string;
  kind: PoiKind;
  ruleSetVersion: string;
  anchorRecordId: string;
  name: string;
  resolutionClass: PoiResolutionClass;
  corroborationScope: PoiCorroborationScope;
  lifecycle: PoiLifecycle;
  lng: number | null;
  lat: number | null;
  positionMethod: PoiPositionMethod;
  positionUncertaintyM: number | null;
  caveats: string[];
  ambiguousWith: string[];
  parentEntityId: string | null;
};

export type PoiEntityMemberRow = {
  entityId: string;
  observationId: string;
};

export type PoiEntityAliasRow = {
  oldEntityId: string;
  newEntityId: string;
  reason: PoiAliasReason;
  ruleSetVersion: string;
};

export type PoiRuleSetRow = {
  ruleSetVersion: string;
  canonicalDocument: string;
  isActive: boolean;
};

/** Table name to row type; the parity test walks this list. */
export type PoiTableRows = {
  poi_source: PoiSourceRow;
  poi_publication: PoiPublicationRow;
  poi_observation: PoiObservationRow;
  poi_match: PoiMatchRow;
  poi_entity: PoiEntityRow;
  poi_entity_member: PoiEntityMemberRow;
  poi_entity_alias: PoiEntityAliasRow;
  poi_rule_set: PoiRuleSetRow;
};
