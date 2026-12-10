/**
 * Zod schemas for the rows a build-time script writes to the POI provenance tables. They restate the CHECK
 * constraints of `sql/neon/002_poi_provenance.sql`, so a bad row is refused before it reaches the database, and
 * they infer exactly the types of `shared/poi/types.ts` (`tests/unit/poi-schema.test.ts` fails when the DDL, the
 * types or these schemas move apart).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { POI_ADMISSION_BOX } from "../../shared/poi/region";
import {
  POI_ADMISSIONS,
  POI_ADMISSION_STATUSES,
  POI_ALIAS_REASONS,
  POI_CORROBORATION_SCOPES,
  POI_DECIDED_BY,
  POI_KINDS,
  POI_LABEL_KINDS,
  POI_LICENCE_CLASSES,
  POI_LIFECYCLES,
  POI_PAIR_DECISIONS,
  POI_POSITION_METHODS,
  POI_PUBLICATION_STATUSES,
  POI_RESOLUTION_CLASSES,
} from "../../shared/poi/types";

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const nonBlank = z.string().refine((value) => value.trim().length > 0, "must not be blank");
const httpsUrl = z.string().regex(/^https:\/\//);
const jsonObject = z.record(z.string(), z.unknown());
const timestamp = z.iso.datetime({ offset: true });
const lng = z.number().min(POI_ADMISSION_BOX.minLng).max(POI_ADMISSION_BOX.maxLng);
const lat = z.number().min(POI_ADMISSION_BOX.minLat).max(POI_ADMISSION_BOX.maxLat);

const multiPolygon = z.object({
  type: z.literal("MultiPolygon"),
  coordinates: z.array(z.array(z.array(z.array(z.number())))),
});

/** `lng` and `lat` come together, and are absent exactly when the position method is `none`. */
const hasConsistentPosition = (row: {
  lng: number | null;
  lat: number | null;
  positionMethod: (typeof POI_POSITION_METHODS)[number];
}) =>
  (row.lng === null) === (row.lat === null) &&
  (row.positionMethod === "none") === (row.lng === null);

export const poiSourceRowSchema = z
  .strictObject({
    sourceId: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    publisher: nonBlank,
    datasetId: nonBlank,
    landingPageUrl: httpsUrl,
    licenceId: nonBlank,
    licenceTextUrl: httpsUrl,
    licenceClass: z.enum(POI_LICENCE_CLASSES),
    attribution: nonBlank,
    independenceGroup: nonBlank,
    anchorRank: z.number().int().nonnegative(),
    accessMethod: nonBlank,
    declaredCrs: nonBlank,
    positionMethod: z.enum(POI_POSITION_METHODS),
    recordKeySpec: nonBlank,
    admissionStatus: z.enum(POI_ADMISSION_STATUSES),
    ownerDecision: nonBlank.nullable(),
  })
  .refine(
    (row) =>
      row.admissionStatus !== "admitted" ||
      row.licenceClass !== "share-alike" ||
      row.ownerDecision !== null,
    "a share-alike source is admitted only with a recorded owner decision",
  );

export const poiPublicationRowSchema = z.strictObject({
  publicationId: sha256Hex,
  sourceId: z.string(),
  contentSha256: sha256Hex,
  retrievedAt: timestamp,
  upstreamUpdatedAt: timestamp.nullable(),
  recordCount: z.number().int().nonnegative(),
  status: z.enum(POI_PUBLICATION_STATUSES),
  validationReport: jsonObject,
  ruleSetVersion: sha256Hex.nullable(),
});

export const poiObservationRowSchema = z
  .strictObject({
    observationId: sha256Hex,
    recordId: sha256Hex,
    publicationId: sha256Hex,
    sourceId: z.string(),
    kind: z.enum(POI_KINDS),
    sourceRecordKey: nonBlank,
    rawName: z.string().nullable(),
    normalisedName: z.string().nullable(),
    nameTokens: z.array(z.string()),
    aliases: z.array(z.string()),
    labelKind: z.enum(POI_LABEL_KINDS),
    postalCode: z
      .string()
      .regex(/^[0-9]{6}$/)
      .nullable(),
    stationCodes: z.array(z.string()),
    subtype: z.string().nullable(),
    lifecycle: z.enum(POI_LIFECYCLES),
    rawStatus: z.string().nullable(),
    lng: lng.nullable(),
    lat: lat.nullable(),
    positionMethod: z.enum(POI_POSITION_METHODS),
    geocoder: z.string().nullable(),
    geocodeCachedOn: z.iso.date().nullable(),
    coordinateChecks: jsonObject,
    footprint: multiPolygon.nullable(),
    admission: z.enum(POI_ADMISSIONS),
    exclusionCode: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]*$/)
      .nullable(),
    licenceClass: z.enum(POI_LICENCE_CLASSES),
    sourceProperties: jsonObject,
    qualityFlags: z.array(z.string()),
  })
  .refine(
    hasConsistentPosition,
    "lng and lat come together, and are absent exactly for position method none",
  )
  .refine(
    (row) =>
      (row.positionMethod === "geocoded-cache") ===
        (row.geocoder !== null && row.geocodeCachedOn !== null) &&
      (row.geocoder === null) === (row.geocodeCachedOn === null),
    "a geocoded position records its geocoder and cache date, and no other position does",
  )
  .refine(
    (row) => (row.admission === "excluded") === (row.exclusionCode !== null),
    "an excluded observation has an exclusion code, and an included one has none",
  );

export const poiMatchRowSchema = z
  .strictObject({
    obsA: sha256Hex,
    obsB: sha256Hex,
    recordA: sha256Hex,
    recordB: sha256Hex,
    decision: z.enum(POI_PAIR_DECISIONS),
    ruleIds: z.array(nonBlank).min(1),
    ruleSetVersion: sha256Hex,
    features: jsonObject,
    decidedBy: z.enum(POI_DECIDED_BY),
  })
  // Lowercase hex: JavaScript's code-unit order is the byte order of COLLATE "C".
  .refine((row) => row.obsA < row.obsB, "obsA sorts before obsB");

export const poiEntityRowSchema = z
  .strictObject({
    entityId: sha256Hex,
    kind: z.enum(POI_KINDS),
    ruleSetVersion: sha256Hex,
    anchorRecordId: sha256Hex,
    name: nonBlank,
    resolutionClass: z.enum(POI_RESOLUTION_CLASSES),
    corroborationScope: z.enum(POI_CORROBORATION_SCOPES),
    lifecycle: z.enum(POI_LIFECYCLES),
    lng: lng.nullable(),
    lat: lat.nullable(),
    positionMethod: z.enum(POI_POSITION_METHODS),
    positionUncertaintyM: z.number().nonnegative().nullable(),
    caveats: z.array(z.string()),
    ambiguousWith: z.array(sha256Hex),
    parentEntityId: sha256Hex.nullable(),
  })
  .refine(
    hasConsistentPosition,
    "lng and lat come together, and are absent exactly for position method none",
  )
  .refine(
    (row) => (row.resolutionClass === "ambiguous") === row.ambiguousWith.length > 0,
    "an ambiguous entity names the entities it is ambiguous with, and only an ambiguous entity does",
  )
  .refine((row) => row.parentEntityId !== row.entityId, "an entity is not its own parent");

export const poiEntityMemberRowSchema = z.strictObject({
  entityId: sha256Hex,
  observationId: sha256Hex,
});

export const poiEntityAliasRowSchema = z
  .strictObject({
    oldEntityId: sha256Hex,
    newEntityId: sha256Hex,
    reason: z.enum(POI_ALIAS_REASONS),
    ruleSetVersion: sha256Hex,
  })
  .refine((row) => row.oldEntityId !== row.newEntityId, "an alias maps an id to a different id");

export const poiRuleSetRowSchema = z
  .strictObject({
    ruleSetVersion: sha256Hex,
    canonicalDocument: z.string(),
    isActive: z.boolean(),
  })
  .refine(
    (row) =>
      row.ruleSetVersion ===
      createHash("sha256").update(row.canonicalDocument, "utf8").digest("hex"),
    "a rule set's version is the SHA-256 of its canonical document",
  );

/** Table name to schema, in the order rows must be written (referenced tables first). */
export const POI_ROW_SCHEMAS = {
  poi_rule_set: poiRuleSetRowSchema,
  poi_source: poiSourceRowSchema,
  poi_publication: poiPublicationRowSchema,
  poi_observation: poiObservationRowSchema,
  poi_match: poiMatchRowSchema,
  poi_entity: poiEntityRowSchema,
  poi_entity_member: poiEntityMemberRowSchema,
  poi_entity_alias: poiEntityAliasRowSchema,
} as const;
