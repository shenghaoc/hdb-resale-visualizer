import { canonicalJson, compareBytes, type CanonicalValue } from "./canonical";
import type { PoiKind } from "./kinds";
import { sha256Hex } from "./sha256";

/**
 * Deterministic identifiers (design section 9; R8.1 to R8.4). Every id is the SHA-256, as 64 lower-case hex
 * characters, of a domain tag and the parts that define it, joined by U+001F. A part is never empty and never holds
 * U+001F, so two different lists of parts cannot give the same bytes.
 */

const PART_SEPARATOR = "\u001f";
const RECORD_DOMAIN = "poi-record";
const OBSERVATION_DOMAIN = "poi-observation";
const ENTITY_DOMAIN = "poi-entity";

function hashParts(domain: string, parts: readonly string[]): string {
  for (const part of parts) {
    if (part === "" || part.includes(PART_SEPARATOR)) {
      throw new Error(`${domain}: an id part must be non-empty and must not contain U+001F`);
    }
  }
  return sha256Hex([domain, ...parts].join(PART_SEPARATOR));
}

/** The identity of a source record: stable across publications, reruns and load order (R8.1). */
export function recordId(sourceId: string, kind: PoiKind, recordKey: string): string {
  return hashParts(RECORD_DOMAIN, [sourceId, kind, recordKey]);
}

/** The row key of `poi_observation`: one row per record and publication (R3.3, R8.1). */
export function observationId(record: string, publicationId: string): string {
  return hashParts(OBSERVATION_DOMAIN, [record, publicationId]);
}

/** An entity is named by its anchor's record id, not its observation id, so a new publication keeps it (R8.2). */
export function entityId(anchorRecordId: string): string {
  return hashParts(ENTITY_DOMAIN, [anchorRecordId]);
}

export type EntityMembership = {
  readonly entityId: string;
  readonly memberRecordIds: readonly string[];
};

export const ENTITY_ALIAS_REASONS = ["anchor-changed", "merged", "split"] as const;
export type EntityAliasReason = (typeof ENTITY_ALIAS_REASONS)[number];

/** A `poi_entity_alias` row: a stored reference to `oldEntityId` follows to `newEntityId` (R8.3). */
export type EntityAliasRow = {
  readonly oldEntityId: string;
  readonly newEntityId: string;
  readonly reason: EntityAliasReason;
};

function entityOfRecord(entities: readonly EntityMembership[]): Map<string, string> {
  const byRecord = new Map<string, string>();
  for (const entity of entities) {
    for (const record of entity.memberRecordIds) {
      if (byRecord.has(record)) throw new Error(`record ${record} is in two entities`);
      byRecord.set(record, entity.entityId);
    }
  }
  return byRecord;
}

/**
 * The alias rows that take the entities of one resolution to the next. An entity id that still exists needs no
 * row. One that is gone gets a row to each new entity that holds one of its records: `split` when there are
 * several, `merged` when the one new entity also holds records of another old entity, `anchor-changed` otherwise.
 * An entity all of whose records are gone has nowhere to point and gets no row.
 */
export function entityAliasRows(
  previous: readonly EntityMembership[],
  next: readonly EntityMembership[],
): EntityAliasRow[] {
  const previousOfRecord = entityOfRecord(previous);
  const nextOfRecord = entityOfRecord(next);
  const nextIds = new Set(next.map((entity) => entity.entityId));

  const feeders = new Map<string, Set<string>>();
  for (const [record, oldId] of previousOfRecord) {
    const newId = nextOfRecord.get(record);
    if (newId === undefined) continue;
    const sources = feeders.get(newId) ?? new Set<string>();
    sources.add(oldId);
    feeders.set(newId, sources);
  }

  const rows: EntityAliasRow[] = [];
  for (const entity of previous) {
    if (nextIds.has(entity.entityId)) continue;
    const targets = new Set<string>();
    for (const record of entity.memberRecordIds) {
      const newId = nextOfRecord.get(record);
      if (newId !== undefined) targets.add(newId);
    }
    for (const newEntityId of targets) {
      const merged = (feeders.get(newEntityId)?.size ?? 0) > 1;
      const reason = targets.size > 1 ? "split" : merged ? "merged" : "anchor-changed";
      rows.push({ oldEntityId: entity.entityId, newEntityId, reason });
    }
  }
  return rows.sort(
    (a, b) =>
      compareBytes(a.oldEntityId, b.oldEntityId) || compareBytes(a.newEntityId, b.newEntityId),
  );
}

/**
 * The resolution digest (R8.4): the SHA-256 of one canonical document that holds the rule-set version, the match
 * rows and the entity rows. Each row is written as canonical JSON and the rows are sorted in byte order, so the
 * order in which rows were produced or loaded cannot change the digest.
 */
export function resolutionDigest(
  ruleSetVersion: string,
  matches: readonly CanonicalValue[],
  entities: readonly CanonicalValue[],
): string {
  const sortedRows = (rows: readonly CanonicalValue[]) =>
    rows
      .map((row) => canonicalJson(row))
      .sort(compareBytes)
      .join(",");
  return sha256Hex(
    `{"entities":[${sortedRows(entities)}],"matches":[${sortedRows(matches)}],"ruleSetVersion":${canonicalJson(ruleSetVersion)}}`,
  );
}
