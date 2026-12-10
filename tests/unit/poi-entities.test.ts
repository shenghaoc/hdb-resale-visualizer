import { describe, expect, it } from "vite-plus/test";
import { canonicalJson } from "../../shared/poi/canonical";
import {
  ENTITY_RULES,
  KEY_COLLISION_FLAG,
  buildRuleSet,
  decideCrossSourcePairs,
  decideIntraSourcePair,
  ruleSetVersion,
  type CandidatePair,
  type IntraSourceFeatures,
  type PairDecision,
  type PairDecisionClass,
  type PoiRuleSet,
  type PoiSourceRegistryEntry,
} from "../../shared/poi/decide";
import {
  buildEntities,
  type EntityBuild,
  type EntityObservation,
  type PoiEntity,
  type PoiPosition,
} from "../../shared/poi/entities";
import {
  entityAliasRows,
  entityId,
  recordId,
  resolutionDigest,
  type EntityAliasRow,
  type EntityMembership,
} from "../../shared/poi/ids";
import type { PoiKind } from "../../shared/poi/kinds";
import { sha256Hex } from "../../shared/poi/sha256";
import {
  LTA,
  MOE,
  NEA,
  NPARKS,
  SECOND,
  TEST_ALIAS_DICTIONARIES,
  TEST_RULE_SET,
  TEST_SOURCES,
  THIRD,
  URA,
  features,
  permutations,
  seededRandom,
  shuffled,
} from "../helpers/poiResolution";

/**
 * Entity construction, alias rows and the digest (.kiro/specs/poi-source-integration, T5.2; R7.3, R7.6, R8.2 to
 * R8.4). Each group of checks takes the builder it checks as an argument and is also run against a broken one.
 */

const METRES_PER_DEGREE = 111_320;

/** A stand-in for the geodesic distance the caller supplies; the tests only need it to be a fixed function. */
function testDistance(a: PoiPosition, b: PoiPosition): number {
  return Math.hypot(a.lng - b.lng, a.lat - b.lat) * METRES_PER_DEGREE;
}

function observation(
  sourceId: string,
  kind: PoiKind,
  recordKey: string,
  overrides: Partial<EntityObservation> = {},
): EntityObservation {
  return {
    recordId: recordId(sourceId, kind, recordKey),
    sourceId,
    kind,
    rawName: recordKey,
    labelKind: "name",
    lifecycle: "operational",
    position: null,
    positionMethod: "none",
    qualityFlags: [],
    parentRecordId: null,
    ...overrides,
  };
}

function decision(
  left: EntityObservation,
  right: EntityObservation,
  outcome: PairDecisionClass,
  ruleId: string,
  flags: string[] = [],
): PairDecision {
  const [a, b] = [left.recordId, right.recordId].sort();
  return {
    a,
    b,
    scope: left.sourceId === right.sourceId ? "intra-source" : "cross-source",
    class: outcome,
    ruleIds: [ruleId],
    ruleSetVersion: ruleSetVersion(TEST_RULE_SET),
    features: features({ kind: left.kind }),
    context: null,
    flags,
  };
}

type Build = (
  observations: readonly EntityObservation[],
  decisions: readonly PairDecision[],
) => EntityBuild;

const real: Build = (observations, decisions) =>
  buildEntities({ observations, decisions, geodesicMetres: testDistance }, TEST_RULE_SET);

function entityOf(build: EntityBuild, member: EntityObservation): PoiEntity {
  const found = build.entities.find((entity) => entity.memberRecordIds.includes(member.recordId));
  if (found === undefined) throw new Error(`no entity holds ${member.recordId}`);
  return found;
}

const hawker = (source: string, key: string, overrides: Partial<EntityObservation> = {}) =>
  observation(source, "hawker_centre", key, overrides);

type Grouping = (
  observations: readonly EntityObservation[],
  decisions: readonly PairDecision[],
) => string[][];

function sortedGroups(groups: Iterable<readonly string[]>): string[][] {
  return [...groups].map((group) => [...group].sort()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

const realGrouping: Grouping = (observations, decisions) =>
  sortedGroups(real(observations, decisions).entities.map((entity) => entity.memberRecordIds));

/** The mutant the design warns about: an entity is every record that positive edges connect. */
const connectedComponents: Grouping = (observations, decisions) =>
  realGrouping(
    observations,
    decisions.filter(
      (candidate) => candidate.class !== "ambiguous" && candidate.class !== "rejected",
    ),
  );

/** A second mutant: it checks conflicts, but adds the edges in the order they arrive. */
const edgesInInputOrder: Grouping = (observations, decisions) => {
  const groups = new Map(observations.map((member) => [member.recordId, [member.recordId]]));
  const apart = decisions.filter(
    (candidate) => candidate.class === "ambiguous" || candidate.class === "rejected",
  );
  for (const edge of decisions) {
    if (edge.class === "ambiguous" || edge.class === "rejected") continue;
    const left = groups.get(edge.a) ?? [];
    const right = groups.get(edge.b) ?? [];
    const merged = [...left, ...right];
    if (apart.some((pair) => merged.includes(pair.a) && merged.includes(pair.b))) continue;
    for (const member of merged) groups.set(member, merged);
  }
  return sortedGroups(new Set(groups.values()));
};

/**
 * R7.3 and design section 8: A-B and B-C are rule-supported and A-C is ambiguous. No entity may hold A and C, and
 * the result must be the same for every order of the observations and of the decisions.
 */
function checkPositiveEdgesAreNotTransitive(grouping: Grouping): void {
  const a = hawker(NEA, "a");
  const b = hawker(SECOND, "b");
  const c = hawker(THIRD, "c");
  const decisions = [
    decision(a, b, "rule-supported", "R-RS-NEAR-GEO"),
    decision(b, c, "rule-supported", "R-RS-NEAR-GEO"),
    decision(a, c, "ambiguous", "R-AMB-GEO-ONLY"),
  ];
  const expected = grouping([a, b, c], decisions);
  for (const observationOrder of permutations([a, b, c])) {
    for (const decisionOrder of permutations(decisions)) {
      const groups = grouping(observationOrder, decisionOrder);
      for (const group of groups) {
        expect(group.includes(a.recordId) && group.includes(c.recordId)).toBe(false);
      }
      expect(groups).toHaveLength(2);
      expect(groups).toEqual(expected);
    }
  }
}

/** R7.3 outranks R7.6: both sides of an ambiguous pair are ambiguous also when each is a single observation. */
function checkAmbiguousSingles(build: Build): void {
  const x = hawker(NEA, "x");
  const y = hawker(SECOND, "y");
  const alone = hawker(NEA, "alone");
  const result = build([x, y, alone], [decision(x, y, "ambiguous", "R-AMB-GEO-ONLY")]);
  expect(result.entities).toHaveLength(3);
  const [entityX, entityY, entityAlone] = [x, y, alone].map((member) => entityOf(result, member));
  expect(entityX.resolutionClass).toBe("ambiguous");
  expect(entityY.resolutionClass).toBe("ambiguous");
  expect(entityX.ambiguousWith).toEqual([entityY.entityId]);
  expect(entityY.ambiguousWith).toEqual([entityX.entityId]);
  expect(entityX.ruleIds).not.toContain(ENTITY_RULES.unmatched);
  expect(entityAlone.resolutionClass).toBe("unmatched");
  expect(entityAlone.ruleIds).toEqual([ENTITY_RULES.unmatched]);
  expect(entityAlone.ambiguousWith).toEqual([]);
}

type ScopedBuild = (ruleSet: PoiRuleSet, observations: readonly EntityObservation[]) => EntityBuild;

function testSource(
  sourceId: string,
  independenceGroup: string,
  kind: PoiKind,
  admissionStatus: PoiSourceRegistryEntry["admissionStatus"] = "admitted",
): PoiSourceRegistryEntry {
  return { sourceId, independenceGroup, anchorRank: 10, admissionStatus, kinds: [kind] };
}

/**
 * R7.6: the scope says whether a second admitted source covers the kind. Two admitted sources in one independence
 * group can never corroborate each other, but the kind is still not single-source by design.
 */
function checkScopeCountsSources(build: ScopedBuild): void {
  const ruleSet = buildRuleSet({
    sources: [
      testSource("chain-file-a", "one-publisher", "supermarket"),
      testSource("chain-file-b", "one-publisher", "supermarket"),
      testSource("parks-file", "parks", "park"),
      testSource("parks-candidate", "other", "park", "candidate"),
    ],
    aliasDictionaries: TEST_ALIAS_DICTIONARIES,
  });
  const supermarket = observation("chain-file-a", "supermarket", "s1");
  const park = observation("parks-file", "park", "p1");
  const result = build(ruleSet, [supermarket, park]);
  expect(entityOf(result, supermarket)).toMatchObject({
    resolutionClass: "unmatched",
    corroborationScope: "single-source-uncorroborated",
  });
  // A source that is not admitted is not a second source.
  expect(entityOf(result, park).corroborationScope).toBe("single-source-by-design");
}

/** A decision is used as the kind of its observations: one decided as another kind was decided by other rules. */
function checkDecisionKind(build: Build): void {
  const x = hawker(NEA, "x");
  const y = hawker(SECOND, "y");
  const asSchool: PairDecision = {
    ...decision(x, y, "rule-supported", "R-RS-REGISTER-EXACT"),
    features: features({ kind: "school", name: "EXACT", geo: "NA", registerNameUnique: true }),
  };
  expect(() => build([x, y], [asSchool])).toThrow(/decided as school, not as hawker_centre/);
  const first = hawker(NEA, "first");
  const second = hawker(NEA, "second");
  const collapseAsStation: PairDecision = {
    ...decision(first, second, "collapse", "R-COLLAPSE-FOOTPRINT"),
    features: features({ kind: "mrt_station" }),
  };
  expect(() => build([first, second], [collapseAsStation])).toThrow(/decided as mrt_station/);
}

const STALE_VERSION = "0".repeat(64);

/**
 * R7.5: a class decided under another rule set never reaches an entity. R7.4: a stored rejection is the one
 * decision that may be older than the rule set, and it still keeps its records apart.
 */
function checkStaleDecisions(build: Build): void {
  const x = hawker(NEA, "x");
  const y = hawker(SECOND, "y");
  const z = hawker(THIRD, "z");
  const stale = (candidate: PairDecision): PairDecision => ({
    ...candidate,
    ruleSetVersion: STALE_VERSION,
  });
  for (const [outcome, ruleId] of [
    ["verified", "R-VER-NAME-GEO"],
    ["rule-supported", "R-RS-NEAR-GEO"],
    ["ambiguous", "R-AMB-GEO-ONLY"],
  ] as const) {
    expect(() => build([x, y], [stale(decision(x, y, outcome, ruleId))]), outcome).toThrow(
      /another rule set/,
    );
  }
  const first = hawker(NEA, "first");
  const second = hawker(NEA, "second");
  expect(() =>
    build([first, second], [stale(decision(first, second, "collapse", "R-COLLAPSE-FOOTPRINT"))]),
  ).toThrow(/another rule set/);

  const retained = build(
    [x, y, z],
    [
      decision(x, y, "verified", "R-VER-NAME-GEO"),
      decision(y, z, "verified", "R-VER-NAME-GEO"),
      stale(decision(x, z, "rejected", "R-REJ-NAME-FAR")),
    ],
  );
  expect(retained.entities).toHaveLength(2);
  expect(retained.refusedEdges).toHaveLength(1);
}

/** One build with four entities of different classes: each has the class and the rules of its own edges only. */
function checkEdgesStayInTheirEntity(build: Build): void {
  const [a1, a2] = [hawker(NEA, "a"), hawker(SECOND, "a")];
  const [b1, b2, b3] = [hawker(NEA, "b"), hawker(SECOND, "b"), hawker(THIRD, "b")];
  const [c1, c2] = [hawker(NEA, "c1"), hawker(NEA, "c2")];
  const lone = hawker(THIRD, "lone");
  const result = build(
    [lone, c2, b3, a2, c1, b1, a1, b2],
    [
      decision(b2, b3, "verified", "R-VER-KEY-NAME"),
      decision(c1, c2, "collapse", "R-COLLAPSE-FOOTPRINT"),
      decision(a1, a2, "verified", "R-VER-NAME-GEO"),
      decision(b1, b2, "rule-supported", "R-RS-ALIAS-GEO"),
      decision(b1, b3, "rule-supported", "R-RS-NEAR-GEO"),
    ],
  );
  expect(result.entities).toHaveLength(4);
  expect(entityOf(result, a1)).toMatchObject({
    resolutionClass: "verified",
    ruleIds: ["R-VER-NAME-GEO"],
  });
  expect(entityOf(result, b1)).toMatchObject({
    resolutionClass: "rule-supported",
    ruleIds: ["R-RS-ALIAS-GEO", "R-RS-NEAR-GEO", "R-VER-KEY-NAME"],
  });
  expect(entityOf(result, c1)).toMatchObject({
    resolutionClass: "unmatched",
    ruleIds: ["R-COLLAPSE-FOOTPRINT", "R-UNM-NO-CANDIDATE"],
  });
  expect(entityOf(result, lone)).toMatchObject({
    resolutionClass: "unmatched",
    ruleIds: ["R-UNM-NO-CANDIDATE"],
  });
}

type Resolution = { build: Build; aliases: typeof entityAliasRows };

function memberships(build: EntityBuild): EntityMembership[] {
  return build.entities.map(({ entityId: id, memberRecordIds }) => ({
    entityId: id,
    memberRecordIds,
  }));
}

/** A third-opinion record whose record id sorts before `other`'s, so that rank and id order disagree. */
function hawkerSortingBefore(other: EntityObservation): EntityObservation {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const candidate = hawker(THIRD, `joiner-${attempt}`);
    if (candidate.recordId < other.recordId) return candidate;
  }
  throw new Error("no record id sorts before the given one");
}

/** R8.2: a lower-ranked member that joins never changes the entity id. */
function checkLowerRankedJoiner({ build, aliases }: Resolution): void {
  const official = hawker(NEA, "official");
  const second = hawker(SECOND, "second");
  const joiner = hawkerSortingBefore(official);
  const before = build(
    [official, second],
    [decision(official, second, "verified", "R-VER-NAME-GEO")],
  );
  const after = build(
    [official, second, joiner],
    [
      decision(official, second, "verified", "R-VER-NAME-GEO"),
      decision(official, joiner, "verified", "R-VER-NAME-GEO"),
      decision(second, joiner, "verified", "R-VER-NAME-GEO"),
    ],
  );
  expect(after.entities).toHaveLength(1);
  expect(after.entities[0].memberRecordIds).toHaveLength(3);
  expect(after.entities[0].entityId).toBe(before.entities[0].entityId);
  expect(after.entities[0].entityId).toBe(entityId(official.recordId));
  expect(aliases(memberships(before), memberships(after))).toEqual([]);
}

/** R8.2, R8.3: a higher-ranked member that joins changes the id, and an alias row maps old to new. */
function checkHigherRankedJoiner({ build, aliases }: Resolution): void {
  const second = hawker(SECOND, "second");
  const third = hawker(THIRD, "third");
  const official = hawker(NEA, "official");
  const before = build([second, third], [decision(second, third, "verified", "R-VER-NAME-GEO")]);
  const after = build(
    [second, third, official],
    [
      decision(second, third, "verified", "R-VER-NAME-GEO"),
      decision(official, second, "verified", "R-VER-NAME-GEO"),
      decision(official, third, "verified", "R-VER-NAME-GEO"),
    ],
  );
  expect(before.entities[0].entityId).toBe(entityId(second.recordId));
  expect(after.entities).toHaveLength(1);
  expect(after.entities[0].entityId).toBe(entityId(official.recordId));
  expect(aliases(memberships(before), memberships(after))).toEqual<EntityAliasRow[]>([
    {
      oldEntityId: entityId(second.recordId),
      newEntityId: entityId(official.recordId),
      reason: "anchor-changed",
    },
  ]);
}

// ── The whole resolution, for the digest property ───────────────────────────────────────────────────────────────

type Publication = { publicationId: string; observations: EntityObservation[] };

type World = {
  publications: Publication[];
  crossPairs: CandidatePair[];
  intraPairs: { a: EntityObservation; b: EntityObservation; features: IntraSourceFeatures }[];
};

const TRIANGLES = 6;

function world(): World {
  const bySource = new Map<string, EntityObservation[]>();
  const crossPairs: CandidatePair[] = [];
  const intraPairs: World["intraPairs"] = [];
  const add = (member: EntityObservation) => {
    bySource.set(member.sourceId, [...(bySource.get(member.sourceId) ?? []), member]);
    return member;
  };
  const pair = (a: EntityObservation, b: EntityObservation, f: Parameters<typeof features>[0]) => {
    crossPairs.push({
      a: { recordId: a.recordId, sourceId: a.sourceId },
      b: { recordId: b.recordId, sourceId: b.sourceId },
      features: features({ kind: a.kind, ...f }),
    });
  };
  const at = (index: number, offset: number): PoiPosition => ({
    lng: 103.8 + index * 0.01 + offset * 0.0001,
    lat: 1.3 + index * 0.005,
  });

  for (let index = 0; index < TRIANGLES; index++) {
    const own = add(
      hawker(NEA, `h${index}`, { position: at(index, 0), positionMethod: "source-point" }),
    );
    const second = add(
      hawker(SECOND, `h${index}`, { position: at(index, 1), positionMethod: "source-point" }),
    );
    const third = add(
      hawker(THIRD, `h${index}`, { position: at(index, 2), positionMethod: "geocoded-cache" }),
    );
    pair(own, second, { name: "EXACT", geo: "T1" });
    pair(second, third, { name: "NEAR_SPELL", geo: "T1" });
    // Even triangles close with an alias; odd ones have a third side that only geometry supports.
    pair(own, third, index % 2 === 0 ? { name: "ALIAS", geo: "T2" } : { name: "DIFF", geo: "T1" });
  }
  const tied = add(hawker(NEA, "tied"));
  pair(tied, add(hawker(SECOND, "tied-1")), { name: "EXACT", geo: "T1" });
  pair(tied, add(hawker(SECOND, "tied-2")), { name: "EXACT", geo: "T1" });
  add(hawker(NEA, "single", { qualityFlags: ["STALE_SOURCE"] }));

  for (let index = 0; index < 3; index++) {
    const label = add(
      observation(LTA, "mrt_station", `STATION_NA:S${index} MRT STATION`, {
        lifecycle: "unknown",
        position: at(index, 5),
        positionMethod: "derived-centroid",
      }),
    );
    const outline = add(
      observation(URA, "mrt_station", `outline-${index}-a`, {
        lifecycle: "unknown",
        position: at(index, 6),
        positionMethod: "source-polygon",
      }),
    );
    const sibling = add(
      observation(URA, "mrt_station", `outline-${index}-b`, { lifecycle: "unknown" }),
    );
    pair(label, outline, { name: "EXACT", geo: "T1" });
    intraPairs.push({
      a: outline,
      b: sibling,
      features: {
        kind: "mrt_station",
        identityKey: "NA",
        geo: "NA",
        bothOutlines: true,
        name: "EXACT",
        sameSubtype: true,
        footprint: "WITHIN",
        code: "NONE",
      },
    });
    const exit = (key: string) =>
      add(
        observation(LTA, "mrt_exit", key, { lifecycle: "unknown", parentRecordId: label.recordId }),
      );
    intraPairs.push({
      a: exit(`exit-${index}-a1`),
      b: exit(`exit-${index}-a2`),
      features: {
        kind: "mrt_exit",
        identityKey: "EQ",
        geo: "T1",
        bothOutlines: false,
        name: "EXACT",
        sameSubtype: true,
        footprint: "NA",
        code: "NONE",
      },
    });
  }

  const publications = [...bySource].map(([sourceId, observations]) => ({
    publicationId: `pub-${sourceId}`,
    observations,
  }));
  return { publications, crossPairs, intraPairs };
}

type Digest = typeof resolutionDigest;

type Resolved = { digest: string; build: EntityBuild; decisions: PairDecision[] };

/** One full run: decide, build entities, digest. `random` reorders every input and every row on the way. */
function resolve(input: World, digest: Digest, random: (() => number) | null): Resolved {
  const mix = <T>(items: readonly T[]): T[] =>
    random === null ? [...items] : shuffled(items, random);
  const flip = () => random !== null && random() < 0.5;
  const ruleSet: PoiRuleSet = buildRuleSet({
    sources: mix(TEST_SOURCES),
    aliasDictionaries: TEST_ALIAS_DICTIONARIES,
  });
  // Publications arrive in any order, and a later run may read the same records from a new publication.
  const observations = mix(
    mix(input.publications).flatMap((publication) => mix(publication.observations)),
  );
  const cross = decideCrossSourcePairs(
    mix(input.crossPairs).map((pair) => (flip() ? { ...pair, a: pair.b, b: pair.a } : pair)),
    ruleSet,
  );
  const intra = mix(input.intraPairs).map((pair) => {
    const [a, b] = flip() ? [pair.b, pair.a] : [pair.a, pair.b];
    return decideIntraSourcePair({ a, b, features: pair.features }, ruleSet);
  });
  const decisions = mix([...cross, ...intra]);
  const build = buildEntities({ observations, decisions, geodesicMetres: testDistance }, ruleSet);
  return {
    digest: digest(ruleSetVersion(ruleSet), mix(decisions), mix(build.entities)),
    build,
    decisions,
  };
}

const DIGEST_SHUFFLES = 100;

/** R8.4: the same inputs and rule set in any order give byte-identical outputs and one digest. */
function checkDigestUnderShuffles(digest: Digest): void {
  const input = world();
  const expected = resolve(input, digest, null);
  const random = seededRandom(20261210);
  for (let round = 0; round < DIGEST_SHUFFLES; round++) {
    const shuffledRun = resolve(input, digest, random);
    expect(shuffledRun.digest, `shuffle ${round}`).toBe(expected.digest);
    expect(shuffledRun.build, `shuffle ${round}`).toEqual(expected.build);
  }
}

/** The mutant: a digest of the rows in the order they were handed over. */
const digestInRowOrder: Digest = (version, matches, entities) =>
  sha256Hex(canonicalJson({ entities, matches, ruleSetVersion: version }));

describe("buildEntities", () => {
  it("never joins A and C when A-B and B-C are rule-supported and A-C is ambiguous, in any order", () => {
    checkPositiveEdgesAreNotTransitive(realGrouping);
  });

  it("refuses an unrestricted connected-component builder", () => {
    expect(() => checkPositiveEdgesAreNotTransitive(connectedComponents)).toThrow();
  });

  it("refuses a builder that adds edges in input order", () => {
    expect(() => checkPositiveEdgesAreNotTransitive(edgesInInputOrder)).toThrow();
  });

  it("records the refused edge on both entities and makes them ambiguous", () => {
    const a = hawker(NEA, "a");
    const b = hawker(SECOND, "b");
    const c = hawker(THIRD, "c");
    const result = real(
      [a, b, c],
      [
        decision(a, b, "rule-supported", "R-RS-NEAR-GEO"),
        decision(b, c, "rule-supported", "R-RS-NEAR-GEO"),
        decision(a, c, "ambiguous", "R-AMB-GEO-ONLY"),
      ],
    );
    expect(result.refusedEdges).toHaveLength(1);
    expect(result.refusedEdges[0].ruleId).toBe("R-AMB-CLUSTER-CONFLICT");
    expect(result.entities).toHaveLength(2);
    const [first, second] = result.entities;
    expect(first.resolutionClass).toBe("ambiguous");
    expect(second.resolutionClass).toBe("ambiguous");
    expect(first.ambiguousWith).toEqual([second.entityId]);
    expect(second.ambiguousWith).toEqual([first.entityId]);
    for (const member of [result.refusedEdges[0].a, result.refusedEdges[0].b]) {
      const holder = result.entities.find((entity) => entity.memberRecordIds.includes(member));
      expect(holder?.ruleIds).toContain("R-AMB-CLUSTER-CONFLICT");
    }
  });

  it("keeps both sides of an ambiguous pair ambiguous when each is a single observation", () => {
    checkAmbiguousSingles(real);
  });

  it("refuses a builder that calls every single observation unmatched", () => {
    const mutant: Build = (observations, decisions) => {
      const result = real(observations, decisions);
      return {
        ...result,
        entities: result.entities.map((entity) =>
          entity.memberRecordIds.length === 1
            ? { ...entity, resolutionClass: "unmatched", ruleIds: [ENTITY_RULES.unmatched] }
            : entity,
        ),
      };
    };
    expect(() => checkAmbiguousSingles(mutant)).toThrow();
  });

  it("gives an entity its weakest edge as class, and ambiguous when any member is in an ambiguous pair", () => {
    const x = hawker(NEA, "x");
    const y = hawker(SECOND, "y");
    const z = hawker(THIRD, "z");
    const w = hawker(NEA, "w");
    const verified = decision(x, y, "verified", "R-VER-NAME-GEO");
    expect(entityOf(real([x, y], [verified]), x)).toMatchObject({
      resolutionClass: "verified",
      corroborationScope: "multi-source",
      ruleIds: ["R-VER-NAME-GEO"],
      ambiguousWith: [],
    });
    const mixed = [
      verified,
      decision(x, z, "rule-supported", "R-RS-ALIAS-GEO"),
      decision(y, z, "verified", "R-VER-NAME-GEO"),
    ];
    expect(entityOf(real([x, y, z], mixed), x)).toMatchObject({
      resolutionClass: "rule-supported",
      ruleIds: ["R-RS-ALIAS-GEO", "R-VER-NAME-GEO"],
    });
    // A rejected pair to an outsider does not weaken the class; an ambiguous one does, whatever the size.
    const rejected = real([x, y, w], [verified, decision(w, y, "rejected", "R-REJ-DOMINATED")]);
    expect(entityOf(rejected, x).resolutionClass).toBe("verified");
    expect(entityOf(rejected, w).resolutionClass).toBe("unmatched");
    const doubted = real([x, y, w], [verified, decision(w, y, "ambiguous", "R-AMB-GEO-ONLY")]);
    expect(entityOf(doubted, x).resolutionClass).toBe("ambiguous");
    expect(entityOf(doubted, x).ambiguousWith).toEqual([entityOf(doubted, w).entityId]);
    expect(entityOf(doubted, w).resolutionClass).toBe("ambiguous");
  });

  it("never puts two records of one source in an entity unless a collapse joins them", () => {
    const first = hawker(NEA, "first");
    const second = hawker(NEA, "second");
    const other = hawker(SECOND, "other");
    const edges = [
      decision(first, other, "verified", "R-VER-NAME-GEO"),
      decision(second, other, "verified", "R-VER-NAME-GEO"),
    ];
    const apart = real([first, second, other], edges);
    expect(apart.entities).toHaveLength(2);
    expect(apart.refusedEdges).toHaveLength(1);
    expect(apart.entities.map((entity) => entity.resolutionClass)).toEqual([
      "ambiguous",
      "ambiguous",
    ]);

    const joined = real(
      [first, second, other],
      [...edges, decision(first, second, "collapse", "R-COLLAPSE-FOOTPRINT")],
    );
    expect(joined.entities).toHaveLength(1);
    expect(joined.refusedEdges).toEqual([]);
    expect(joined.entities[0]).toMatchObject({
      resolutionClass: "verified",
      ruleIds: ["R-COLLAPSE-FOOTPRINT", "R-VER-NAME-GEO"],
    });
  });

  it("collapses a chain of outlines into one single-source entity, which stays unmatched", () => {
    const outlines = ["a", "b", "c"].map((key) =>
      observation(URA, "mrt_station", `dhoby-ghaut-${key}`, { lifecycle: "unknown" }),
    );
    const [a, b, c] = outlines;
    const chain = [
      decision(a, b, "collapse", "R-COLLAPSE-FOOTPRINT"),
      decision(b, c, "collapse", "R-COLLAPSE-FOOTPRINT"),
    ];
    const result = real(outlines, chain);
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toMatchObject({
      resolutionClass: "unmatched",
      ruleIds: ["R-COLLAPSE-FOOTPRINT", "R-UNM-NO-CANDIDATE"],
      // LTA also covers stations, so a second source exists and did not match.
      corroborationScope: "single-source-uncorroborated",
      caveats: ["LIFECYCLE_UNKNOWN", "SINGLE_SOURCE"],
    });
    // A decision that keeps the ends of the chain apart stops the collapse from joining them.
    const blocked = real(outlines, [...chain, decision(a, c, "rejected", "R-REJ-INTRA-FAR")]);
    expect(blocked.entities).toHaveLength(2);
    expect(blocked.refusedEdges).toHaveLength(1);
  });

  it("says whether a single source is by design or uncorroborated", () => {
    const park = observation(NPARKS, "park", "BIDADARI PK");
    const hawkerCentre = hawker(NEA, "x");
    const result = real([park, hawkerCentre], []);
    expect(entityOf(result, park)).toMatchObject({
      resolutionClass: "unmatched",
      corroborationScope: "single-source-by-design",
    });
    expect(entityOf(result, hawkerCentre).corroborationScope).toBe("single-source-uncorroborated");
    expect(entityOf(result, park).caveats).toContain("SINGLE_SOURCE");
  });

  it("counts admitted sources, not independence groups, for the single-source scope", () => {
    checkScopeCountsSources((ruleSet, observations) =>
      buildEntities({ observations, decisions: [], geodesicMetres: testDistance }, ruleSet),
    );
  });

  it("refuses a scope that counts independence groups", () => {
    // The mutant: by design unless a second independence group covers the kind.
    const byGroups: ScopedBuild = (ruleSet, observations) => {
      const result = buildEntities(
        { observations, decisions: [], geodesicMetres: testDistance },
        ruleSet,
      );
      const groupsOf = (kind: PoiKind) =>
        new Set(
          ruleSet.sources
            .filter((source) => source.kinds.includes(kind))
            .map((source) => source.independenceGroup),
        ).size;
      return {
        ...result,
        entities: result.entities.map((entity) => ({
          ...entity,
          corroborationScope:
            groupsOf(entity.kind) > 1 ? "single-source-uncorroborated" : "single-source-by-design",
        })),
      };
    };
    expect(() => checkScopeCountsSources(byGroups)).toThrow();
  });

  it("refuses a decision whose kind is not the kind of its observations", () => {
    checkDecisionKind(real);
  });

  it("refuses a builder that does not compare a decision's kind with its observations", () => {
    const kindOf = (observations: readonly EntityObservation[], record: string) =>
      observations.find((member) => member.recordId === record)?.kind ?? "park";
    const ignoresKind: Build = (observations, decisions) =>
      real(
        observations,
        decisions.map((candidate) => ({
          ...candidate,
          features: { ...candidate.features, kind: kindOf(observations, candidate.a) },
        })),
      );
    expect(() => checkDecisionKind(ignoresKind)).toThrow();
  });

  it("refuses a decision made under another rule set, except a retained rejection", () => {
    checkStaleDecisions(real);
  });

  it("refuses a builder that ignores the rule-set version of a decision", () => {
    const current = ruleSetVersion(TEST_RULE_SET);
    const ignoresVersion: Build = (observations, decisions) =>
      real(
        observations,
        decisions.map((candidate) => ({ ...candidate, ruleSetVersion: current })),
      );
    expect(() => checkStaleDecisions(ignoresVersion)).toThrow();
  });

  it("gives each entity its own edges when one build holds several entities", () => {
    checkEdgesStayInTheirEntity(real);
  });

  it("refuses a builder that reads every entity's edges from one bucket", () => {
    const oneBucket: Build = (observations, decisions) => {
      const result = real(observations, decisions);
      const [first] = result.entities;
      return {
        ...result,
        entities: result.entities.map((entity) => ({
          ...entity,
          resolutionClass: first.resolutionClass,
          ruleIds: first.ruleIds,
        })),
      };
    };
    expect(() => checkEdgesStayInTheirEntity(oneBucket)).toThrow();
  });

  it("takes anchor and name by anchor rank, and position by position method", () => {
    const label = observation(LTA, "mrt_station", "STATION_NA:BEDOK MRT STATION", {
      rawName: "BEDOK MRT STATION",
      lifecycle: "unknown",
      position: { lng: 103.93, lat: 1.324 },
      positionMethod: "derived-centroid",
    });
    const outline = observation(URA, "mrt_station", "4711", {
      rawName: "BEDOK",
      lifecycle: "unknown",
      position: { lng: 103.9301, lat: 1.324 },
      positionMethod: "source-polygon",
    });
    const exit = observation(LTA, "mrt_exit", "21121", {
      rawName: "BEDOK MRT STATION",
      lifecycle: "unknown",
      position: { lng: 103.9302, lat: 1.3241 },
      positionMethod: "source-point",
      parentRecordId: label.recordId,
    });
    const result = real(
      [exit, outline, label],
      [decision(label, outline, "verified", "R-VER-NAME-GEO")],
    );
    const stationEntity = entityOf(result, label);
    expect(stationEntity).toMatchObject({
      entityId: entityId(label.recordId),
      anchorRecordId: label.recordId,
      canonicalName: "BEDOK MRT STATION",
      sourceIds: [LTA, URA].sort(),
      position: outline.position,
      positionRecordId: outline.recordId,
      positionMethod: "source-polygon",
      lifecycle: "unknown",
      caveats: ["LIFECYCLE_UNKNOWN"],
      parentEntityId: null,
    });
    expect(stationEntity.positionUncertaintyMetres).toBeCloseTo(0.0001 * METRES_PER_DEGREE, 6);
    expect(entityOf(result, exit)).toMatchObject({
      kind: "mrt_exit",
      parentEntityId: stationEntity.entityId,
      positionMethod: "source-point",
      positionUncertaintyMetres: null,
      corroborationScope: "single-source-by-design",
    });
  });

  it("measures position uncertainty between independent members only", () => {
    const at = (lng: number): Partial<EntityObservation> => ({
      position: { lng, lat: 1.3 },
      positionMethod: "source-point",
    });
    const first = hawker(NEA, "first", at(103.8));
    const sameGroup = hawker("nea-second-file", "copy", at(103.9));
    const other = hawker(SECOND, "other", at(103.8002));
    const unpositioned = hawker(THIRD, "third");
    const result = real(
      [first, sameGroup, other, unpositioned],
      [
        decision(first, other, "verified", "R-VER-NAME-GEO"),
        decision(sameGroup, other, "verified", "R-VER-NAME-GEO"),
        decision(first, unpositioned, "verified", "R-VER-NAME-GEO"),
      ],
    );
    const entity = entityOf(result, first);
    expect(entity.memberRecordIds).toHaveLength(4);
    // 103.8 to 103.9 is one independence group; the largest independent spread is 103.9 to 103.8002.
    expect(entity.positionUncertaintyMetres).toBeCloseTo(0.0998 * METRES_PER_DEGREE, 3);
    expect(entityOf(real([first], []), first).positionUncertaintyMetres).toBeNull();
  });

  it("sets the caveat codes from labels, positions, lifecycles and flags", () => {
    const code = observation(LTA, "mrt_station", "STATION_NA:CC30", {
      rawName: "CC30",
      labelKind: "code",
      lifecycle: "unknown",
    });
    const keppel = observation(URA, "mrt_station", "keppel", {
      rawName: "KEPPEL",
      lifecycle: "unknown",
    });
    const spatial = real(
      [code, keppel],
      [decision(code, keppel, "rule-supported", "R-RS-SPATIAL-ONLY")],
    );
    expect(entityOf(spatial, code)).toMatchObject({
      resolutionClass: "rule-supported",
      canonicalName: "CC30",
      caveats: ["CODE_NAMED_LABEL", "LIFECYCLE_UNKNOWN"],
    });

    const school = observation(MOE, "school", "RADIN MAS PRIMARY SCHOOL|099840", {
      position: { lng: 103.82, lat: 1.275 },
      positionMethod: "geocoded-cache",
      qualityFlags: ["STALE_SOURCE", "NOT_A_CAVEAT"],
    });
    expect(entityOf(real([school], []), school).caveats).toEqual([
      "POSITION_GEOCODED_FROZEN",
      "SINGLE_SOURCE",
      "STALE_SOURCE",
    ]);

    const exitA = observation(LTA, "mrt_exit", "21121", { lifecycle: "operational" });
    const exitB = observation(LTA, "mrt_exit", "21122", { lifecycle: "operational" });
    const collision = real(
      [exitA, exitB],
      [decision(exitA, exitB, "ambiguous", "R-AMB-INTRA-COLLISION", [KEY_COLLISION_FLAG])],
    );
    for (const entity of collision.entities) {
      expect(entity.resolutionClass).toBe("ambiguous");
      expect(entity.caveats).toEqual(["KEY_COLLISION", "SINGLE_SOURCE"]);
    }
  });

  it("takes the lifecycle of the best-ranked member that knows it", () => {
    const official = hawker(NEA, "official", { lifecycle: "unknown" });
    const second = hawker(SECOND, "second", { lifecycle: "under_construction" });
    const third = hawker(THIRD, "third", { lifecycle: "planned" });
    const result = real(
      [third, second, official],
      [
        decision(official, second, "verified", "R-VER-NAME-GEO"),
        decision(official, third, "verified", "R-VER-NAME-GEO"),
        decision(second, third, "verified", "R-VER-NAME-GEO"),
      ],
    );
    expect(result.entities[0].lifecycle).toBe("under_construction");
    expect(result.entities[0].caveats).toEqual([]);
  });

  it("leaves the entity id unchanged when a lower-ranked observation joins", () => {
    checkLowerRankedJoiner({ build: real, aliases: entityAliasRows });
  });

  it("writes an alias row when a higher-ranked observation joins", () => {
    checkHigherRankedJoiner({ build: real, aliases: entityAliasRows });
  });

  it("refuses an anchor chosen by record id alone, and a resolution that writes no alias rows", () => {
    const anchorByRecordId: Build = (observations, decisions) => {
      const result = real(observations, decisions);
      return {
        ...result,
        entities: result.entities.map((entity) => ({
          ...entity,
          entityId: entityId([...entity.memberRecordIds].sort()[0]),
        })),
      };
    };
    expect(() =>
      checkLowerRankedJoiner({ build: anchorByRecordId, aliases: entityAliasRows }),
    ).toThrow();
    expect(() => checkHigherRankedJoiner({ build: real, aliases: () => [] })).toThrow();
  });

  it("yields one digest and one output under 100 seeded shuffles of every input", () => {
    checkDigestUnderShuffles(resolutionDigest);
  });

  it("refuses a digest that depends on row order", () => {
    expect(() => checkDigestUnderShuffles(digestInRowOrder)).toThrow();
  });

  it("resolves the property-test world into the classes its pairs were built for", () => {
    const { build, decisions } = resolve(world(), resolutionDigest, null);
    const count = (resolutionClass: string) =>
      build.entities.filter((entity) => entity.resolutionClass === resolutionClass).length;
    // Closed triangles are one rule-supported entity; open ones are split by a refused edge.
    expect(build.refusedEdges).toHaveLength(TRIANGLES / 2);
    expect(count("rule-supported")).toBe(TRIANGLES / 2);
    expect(count("verified")).toBe(3);
    expect(count("unmatched")).toBe(1);
    expect(count("ambiguous")).toBe(TRIANGLES + 3 + 6);
    expect(new Set(decisions.map((candidate) => candidate.class))).toEqual(
      new Set(["verified", "rule-supported", "ambiguous", "collapse"]),
    );
    // No entity holds both sides of an ambiguous or rejected pair (R7.3).
    for (const candidate of decisions) {
      if (candidate.class !== "ambiguous" && candidate.class !== "rejected") continue;
      for (const entity of build.entities) {
        expect(
          entity.memberRecordIds.includes(candidate.a) &&
            entity.memberRecordIds.includes(candidate.b),
        ).toBe(false);
      }
    }
  });

  it("refuses input that breaks its contract", () => {
    const x = hawker(NEA, "x");
    const y = hawker(SECOND, "y");
    const verified = decision(x, y, "verified", "R-VER-NAME-GEO");
    expect(() => real([x, x], [])).toThrow(/two observations/);
    expect(() => real([x], [verified])).toThrow(/unknown record/);
    expect(() => real([x, y], [verified, verified])).toThrow(/decided twice/);
    expect(() => real([x, y], [{ ...verified, a: verified.b, b: verified.a }])).toThrow(/order/);
    expect(() => real([hawker("overture-places", "z")], [])).toThrow(/admitted/);
    expect(() => real([observation(NEA, "park", "p")], [])).toThrow(/does not cover/);
    const station = observation(URA, "mrt_station", "s");
    expect(() => real([x, station], [decision(x, station, "ambiguous", "R-AMB-GEO-ONLY")])).toThrow(
      /two kinds/,
    );
    expect(() => real([x, y], [decision(x, y, "collapse", "R-COLLAPSE-FOOTPRINT")])).toThrow(
      /two sources/,
    );
    const sameGroup = hawker("nea-second-file", "copy");
    expect(() =>
      real([x, sameGroup], [decision(x, sameGroup, "verified", "R-VER-NAME-GEO")]),
    ).toThrow(/independence group/);
  });
});
