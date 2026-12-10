import { compareBytes } from "./canonical";
import {
  KEY_COLLISION_FLAG,
  type Lifecycle,
  type PairDecision,
  type PoiRuleSet,
  type PoiSourceRegistryEntry,
  type PositionMethod,
  ruleSetVersion,
} from "./decide";
import { entityId } from "./ids";
import type { PoiKind } from "./kinds";
import type { LabelKind } from "./normalize";

/**
 * Entity construction (design section 8; R7.3, R7.6, R8.2). An entity is a set of records joined by `verified`,
 * `rule-supported` and collapse edges, but it is not a connected component: positive edges are not transitive, so
 * an edge is added only when it joins no two records that another decision keeps apart.
 */

export const RESOLUTION_CLASSES = ["verified", "rule-supported", "ambiguous", "unmatched"] as const;
export type ResolutionClass = (typeof RESOLUTION_CLASSES)[number];

export const CORROBORATION_SCOPES = [
  "multi-source",
  "single-source-by-design",
  "single-source-uncorroborated",
] as const;
export type CorroborationScope = (typeof CORROBORATION_SCOPES)[number];

/** Caveat codes this module sets. `STALE_SOURCE` and `KEY_COLLISION` can also arrive as observation flags. */
export const POI_CAVEATS = {
  singleSource: "SINGLE_SOURCE",
  codeNamedLabel: "CODE_NAMED_LABEL",
  positionGeocodedFrozen: "POSITION_GEOCODED_FROZEN",
  staleSource: "STALE_SOURCE",
  lifecycleUnknown: "LIFECYCLE_UNKNOWN",
  keyCollision: KEY_COLLISION_FLAG,
} as const;

/** Observation quality flags that become entity caveats as they are. */
const CAVEAT_SEED_FLAGS: readonly string[] = [POI_CAVEATS.staleSource, POI_CAVEATS.keyCollision];

/** WGS84, longitude then latitude. */
export type PoiPosition = { readonly lng: number; readonly lat: number };

/** The current observation of one record: the one in its source's accepted publication. */
export type EntityObservation = {
  readonly recordId: string;
  readonly sourceId: string;
  readonly kind: PoiKind;
  /** The label as the source wrote it. */
  readonly rawName: string | null;
  readonly labelKind: LabelKind;
  readonly lifecycle: Lifecycle;
  readonly position: PoiPosition | null;
  readonly positionMethod: PositionMethod;
  readonly qualityFlags: readonly string[];
  /** For an exit: the record of its station label. */
  readonly parentRecordId: string | null;
};

export type PoiEntity = {
  readonly entityId: string;
  readonly kind: PoiKind;
  /** The member with the lowest `(anchor_rank, record id)`. */
  readonly anchorRecordId: string;
  readonly memberRecordIds: readonly string[];
  readonly sourceIds: readonly string[];
  readonly resolutionClass: ResolutionClass;
  /** The rules of the edges inside the entity, and the entity-level rule when one applies. */
  readonly ruleIds: readonly string[];
  readonly corroborationScope: CorroborationScope;
  readonly canonicalName: string | null;
  readonly position: PoiPosition | null;
  readonly positionRecordId: string | null;
  readonly positionMethod: PositionMethod;
  /** The largest geodesic distance between positions of independent members; null when there is no such pair. */
  readonly positionUncertaintyMetres: number | null;
  readonly lifecycle: Lifecycle;
  readonly caveats: readonly string[];
  /** The entities on the other side of each ambiguous pair and each refused edge. */
  readonly ambiguousWith: readonly string[];
  readonly parentEntityId: string | null;
};

/** A positive edge that was not added, because it would join records that another decision keeps apart. */
export type RefusedEdge = { readonly a: string; readonly b: string; readonly ruleId: string };

export type EntityBuild = {
  /** Sorted by entity id. */
  readonly entities: readonly PoiEntity[];
  readonly refusedEdges: readonly RefusedEdge[];
};

export type EntityBuildInput = {
  /** One observation per record: the included observations of the accepted publications. */
  readonly observations: readonly EntityObservation[];
  /**
   * Every pair decision between those records, cross-source and intra-source. Each must carry the version of the
   * rule set given to `buildEntities` (R7.5). The one exception is a `rejected` pair, which is stored so that it is
   * not proposed again (R7.4) and so may carry the version it was decided under; it can only keep records apart.
   */
  readonly decisions: readonly PairDecision[];
  /** Geodesic (ellipsoidal) distance in metres. The caller supplies it; this module holds no geometry code. */
  readonly geodesicMetres: (a: PoiPosition, b: PoiPosition) => number;
};

const EDGE_ORDER = ["collapse", "verified", "rule-supported"] as const;
type EdgeClass = (typeof EDGE_ORDER)[number];

function isEdge(decision: PairDecision): decision is PairDecision & { class: EdgeClass } {
  return (EDGE_ORDER as readonly string[]).includes(decision.class);
}

function addTo(map: Map<string, Set<string>>, key: string, value: string): void {
  const values = map.get(key) ?? new Set<string>();
  values.add(value);
  map.set(key, values);
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareBytes);
}

/** A union-find whose roots are found without path compression, so that it holds no order-dependent state. */
function disjointSets(ids: Iterable<string>) {
  const parent = new Map<string, string>([...ids].map((id) => [id, id]));
  const find = (id: string): string => {
    let root = id;
    for (
      let next = parent.get(root);
      next !== undefined && next !== root;
      next = parent.get(root)
    ) {
      root = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const [low, high] = [find(a), find(b)].sort(compareBytes);
    parent.set(high, low);
  };
  return { find, union };
}

export function buildEntities(input: EntityBuildInput, ruleSet: PoiRuleSet): EntityBuild {
  const sources = new Map(ruleSet.sources.map((source) => [source.sourceId, source]));
  const observations = new Map<string, EntityObservation>();
  for (const observation of input.observations) {
    if (observations.has(observation.recordId)) {
      throw new Error(`record ${observation.recordId} has two observations`);
    }
    const source = sources.get(observation.sourceId);
    if (source === undefined || source.admissionStatus !== "admitted") {
      throw new Error(`source "${observation.sourceId}" is not an admitted registry source`);
    }
    if (!source.kinds.includes(observation.kind)) {
      throw new Error(`source "${observation.sourceId}" does not cover kind ${observation.kind}`);
    }
    observations.set(observation.recordId, observation);
  }
  const observationOf = (record: string): EntityObservation => {
    const observation = observations.get(record);
    if (observation === undefined) throw new Error(`a decision names the unknown record ${record}`);
    return observation;
  };
  const sourceOf = (record: string): PoiSourceRegistryEntry => {
    const source = sources.get(observationOf(record).sourceId);
    if (source === undefined) throw new Error(`record ${record} has no registry source`);
    return source;
  };

  // Pairs that must stay apart, pairs that make an entity ambiguous, and flags that pairs set on their records.
  const keptApart = new Map<string, Set<string>>();
  const ambiguousPartners = new Map<string, Set<string>>();
  const pairFlags = new Map<string, Set<string>>();
  const seenPairs = new Set<string>();
  const version = ruleSetVersion(ruleSet);
  for (const decision of input.decisions) {
    const a = observationOf(decision.a);
    const b = observationOf(decision.b);
    if (decision.ruleSetVersion !== version && decision.class !== "rejected") {
      throw new Error(
        `pair ${decision.a}, ${decision.b} was decided as ${decision.class} under another rule set (R7.5)`,
      );
    }
    if (compareBytes(decision.a, decision.b) >= 0) {
      throw new Error(`decision ${decision.a}, ${decision.b} is not in record-id order`);
    }
    const pairKey = `${decision.a}\u001f${decision.b}`;
    if (seenPairs.has(pairKey))
      throw new Error(`pair ${decision.a}, ${decision.b} is decided twice`);
    seenPairs.add(pairKey);
    if (a.kind !== b.kind) throw new Error(`pair ${decision.a}, ${decision.b} mixes two kinds`);
    if (decision.features.kind !== a.kind) {
      throw new Error(
        `pair ${decision.a}, ${decision.b} was decided as ${decision.features.kind}, not as ${a.kind}`,
      );
    }
    const sameSource = a.sourceId === b.sourceId;
    const sameGroup =
      sourceOf(decision.a).independenceGroup === sourceOf(decision.b).independenceGroup;
    if (decision.class === "collapse" && !sameSource) {
      throw new Error(`collapse ${decision.a}, ${decision.b} joins two sources`);
    }
    if ((decision.class === "verified" || decision.class === "rule-supported") && sameGroup) {
      throw new Error(
        `pair ${decision.a}, ${decision.b} corroborates within one independence group`,
      );
    }
    if (decision.class === "ambiguous" || decision.class === "rejected") {
      addTo(keptApart, decision.a, decision.b);
      addTo(keptApart, decision.b, decision.a);
    }
    if (decision.class === "ambiguous") {
      addTo(ambiguousPartners, decision.a, decision.b);
      addTo(ambiguousPartners, decision.b, decision.a);
    }
    for (const flag of decision.flags) {
      addTo(pairFlags, decision.a, flag);
      addTo(pairFlags, decision.b, flag);
    }
  }

  // Edges in an order fixed by data: collapse, verified, rule-supported; inside a class by record ids.
  const edges = input.decisions
    .filter(isEdge)
    .sort(
      (left, right) =>
        EDGE_ORDER.indexOf(left.class) - EDGE_ORDER.indexOf(right.class) ||
        compareBytes(left.a, right.a) ||
        compareBytes(left.b, right.b),
    );

  const groups = disjointSets(observations.keys());
  const collapsed = disjointSets(observations.keys());
  const membersOf = new Map<string, string[]>([...observations.keys()].map((id) => [id, [id]]));
  const refusedEdges: RefusedEdge[] = [];
  const edgesInside: PairDecision[] = [];

  for (const edge of edges) {
    const rootA = groups.find(edge.a);
    const rootB = groups.find(edge.b);
    if (rootA !== rootB) {
      const collapseRoots =
        edge.class === "collapse" ? [collapsed.find(edge.a), collapsed.find(edge.b)] : [];
      const joinedByCollapse = (x: string, y: string) => {
        const rootX = collapsed.find(x);
        const rootY = collapsed.find(y);
        return rootX === rootY || (collapseRoots.includes(rootX) && collapseRoots.includes(rootY));
      };
      const groupA = membersOf.get(rootA) ?? [];
      const groupB = membersOf.get(rootB) ?? [];
      const blocked = groupA.some((x) =>
        groupB.some(
          (y) =>
            keptApart.get(x)?.has(y) === true ||
            (observationOf(x).sourceId === observationOf(y).sourceId && !joinedByCollapse(x, y)),
        ),
      );
      if (blocked) {
        refusedEdges.push({ a: edge.a, b: edge.b, ruleId: ruleSet.entityRules.clusterConflict });
        continue;
      }
      groups.union(edge.a, edge.b);
      const root = groups.find(edge.a);
      membersOf.set(root, [...groupA, ...groupB]);
      membersOf.delete(root === rootA ? rootB : rootA);
    }
    if (edge.class === "collapse") collapsed.union(edge.a, edge.b);
    edgesInside.push(edge);
  }

  // The accepted edges of each entity, by the root its group has after every join.
  const edgesOfRoot = new Map<string, PairDecision[]>();
  for (const edge of edgesInside) {
    const root = groups.find(edge.a);
    const bucket = edgesOfRoot.get(root) ?? [];
    bucket.push(edge);
    edgesOfRoot.set(root, bucket);
  }

  for (const refused of refusedEdges) {
    addTo(ambiguousPartners, refused.a, refused.b);
    addTo(ambiguousPartners, refused.b, refused.a);
  }
  const refusedRecords = new Set(refusedEdges.flatMap((edge) => [edge.a, edge.b]));

  const byAnchorOrder = (left: string, right: string) =>
    sourceOf(left).anchorRank - sourceOf(right).anchorRank || compareBytes(left, right);
  const anchorOfRoot = new Map<string, string>();
  for (const [root, members] of membersOf) {
    anchorOfRoot.set(root, [...members].sort(byAnchorOrder)[0]);
  }
  const entityIdOf = (record: string): string => {
    const anchor = anchorOfRoot.get(groups.find(record));
    if (anchor === undefined) throw new Error(`record ${record} is in no group`);
    return entityId(anchor);
  };

  // R7.6 asks about a second admitted source, not a second independence group.
  const admittedSourcesOfKind = new Map<PoiKind, number>();
  for (const source of ruleSet.sources) {
    if (source.admissionStatus !== "admitted") continue;
    for (const kind of source.kinds) {
      admittedSourcesOfKind.set(kind, (admittedSourcesOfKind.get(kind) ?? 0) + 1);
    }
  }
  const methodRank = (record: string) =>
    ruleSet.positionMethodRank.indexOf(observationOf(record).positionMethod);

  const entities: PoiEntity[] = [];
  for (const [root, unordered] of membersOf) {
    const members = [...unordered].sort(byAnchorOrder);
    const anchor = observationOf(members[0]);
    const kind = anchor.kind;
    const independentGroups = new Set(members.map((record) => sourceOf(record).independenceGroup));

    const ambiguous = members.some(
      (record) => ambiguousPartners.has(record) || refusedRecords.has(record),
    );
    const inside = edgesOfRoot.get(root) ?? [];
    const edgeClasses = new Set(inside.map((edge) => edge.class));
    const resolutionClass: ResolutionClass = ambiguous
      ? "ambiguous"
      : edgeClasses.has("rule-supported")
        ? "rule-supported"
        : edgeClasses.has("verified")
          ? "verified"
          : "unmatched";

    const corroborationScope: CorroborationScope =
      independentGroups.size > 1
        ? "multi-source"
        : (admittedSourcesOfKind.get(kind) ?? 0) > 1
          ? "single-source-uncorroborated"
          : "single-source-by-design";

    const positioned = members
      .filter((record) => {
        const observation = observationOf(record);
        return observation.position !== null && observation.positionMethod !== "none";
      })
      .sort((left, right) => methodRank(left) - methodRank(right) || byAnchorOrder(left, right));
    const positionSource = positioned.length > 0 ? observationOf(positioned[0]) : null;
    let positionUncertaintyMetres: number | null = null;
    for (const left of positioned) {
      for (const right of positioned) {
        const independent = sourceOf(left).independenceGroup !== sourceOf(right).independenceGroup;
        const from = observationOf(left).position;
        const to = observationOf(right).position;
        if (!independent || from === null || to === null) continue;
        positionUncertaintyMetres = Math.max(
          positionUncertaintyMetres ?? 0,
          input.geodesicMetres(from, to),
        );
      }
    }

    const lifecycle =
      members
        .map((record) => observationOf(record).lifecycle)
        .find((value) => value !== "unknown") ?? "unknown";

    const caveats = new Set<string>();
    if (corroborationScope !== "multi-source") caveats.add(POI_CAVEATS.singleSource);
    if (members.some((record) => observationOf(record).labelKind === "code")) {
      caveats.add(POI_CAVEATS.codeNamedLabel);
    }
    if (positionSource?.positionMethod === "geocoded-cache") {
      caveats.add(POI_CAVEATS.positionGeocodedFrozen);
    }
    if (lifecycle === "unknown") caveats.add(POI_CAVEATS.lifecycleUnknown);
    for (const record of members) {
      for (const flag of pairFlags.get(record) ?? []) caveats.add(flag);
      for (const flag of observationOf(record).qualityFlags) {
        if (CAVEAT_SEED_FLAGS.includes(flag)) caveats.add(flag);
      }
    }

    const ruleIds = inside.flatMap((edge) => edge.ruleIds);
    if (resolutionClass === "unmatched") ruleIds.push(ruleSet.entityRules.unmatched);
    if (members.some((record) => refusedRecords.has(record))) {
      ruleIds.push(ruleSet.entityRules.clusterConflict);
    }

    const parentRecord = anchor.parentRecordId;
    entities.push({
      entityId: entityId(anchor.recordId),
      kind,
      anchorRecordId: anchor.recordId,
      memberRecordIds: [...members].sort(compareBytes),
      sourceIds: sortedUnique(members.map((record) => observationOf(record).sourceId)),
      resolutionClass,
      ruleIds: sortedUnique(ruleIds),
      corroborationScope,
      canonicalName: anchor.rawName,
      position: positionSource?.position ?? null,
      positionRecordId: positionSource?.recordId ?? null,
      positionMethod: positionSource?.positionMethod ?? "none",
      positionUncertaintyMetres,
      lifecycle,
      caveats: sortedUnique(caveats),
      ambiguousWith: sortedUnique(
        members.flatMap((record) => [...(ambiguousPartners.get(record) ?? [])].map(entityIdOf)),
      ),
      parentEntityId:
        parentRecord !== null && observations.has(parentRecord) ? entityIdOf(parentRecord) : null,
    });
  }

  return {
    entities: entities.sort((left, right) => compareBytes(left.entityId, right.entityId)),
    refusedEdges: refusedEdges.sort(
      (left, right) => compareBytes(left.a, right.a) || compareBytes(left.b, right.b),
    ),
  };
}
