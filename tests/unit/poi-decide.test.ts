import { describe, expect, it } from "vite-plus/test";
import { canonicalJson } from "../../shared/poi/canonical";
import {
  CODE_LINKS,
  CROSS_SOURCE_RULES,
  GEO_BANDS,
  INTRA_SOURCE_RULES,
  KEY_COLLISION_FLAG,
  KEY_FEATURES,
  LIFE_FEATURES,
  PAIR_CLASSES,
  buildRuleSet,
  decideCrossSourcePairs,
  decideIntraSourcePair,
  decidePair,
  footprintBand,
  geoBand,
  keyFeature,
  lifeFeature,
  ruleSetVersion,
  tierOf,
  type CandidatePair,
  type IntraSourceFeatures,
  type Lifecycle,
  type PairClass,
  type PairContext,
  type PairDecision,
  type PairDecisionClass,
  type PairFeatures,
  type PoiRuleSet,
} from "../../shared/poi/decide";
import { POI_KINDS, type PoiKind } from "../../shared/poi/kinds";
import { NAME_CHANNELS } from "../../shared/poi/name-channel";
import { sha256Hex } from "../../shared/poi/sha256";
import {
  LTA,
  MOE,
  NEA,
  SECOND,
  TEST_ALIAS_DICTIONARIES,
  TEST_RULE_SET,
  TEST_SOURCES,
  THIRD,
  URA,
  context,
  endpoint,
  features,
  seededRandom,
  shuffled,
  swapRules,
  withCrossRules,
  withoutRule,
} from "../helpers/poiResolution";

/**
 * The decision engine (.kiro/specs/poi-source-integration, T5.1; R7.1 to R7.5). Each group of checks is a function
 * of the rule set or of the decider it is given, and is also run against a broken one, which it must refuse.
 */

type RuleCase = {
  features: Partial<PairFeatures>;
  context: Partial<PairContext>;
  class: PairClass;
};

const MUTUAL = { mutual: true } as const;

/** One constructed feature row per rule id of the cross-source table. */
const RULE_CASES: Record<string, RuleCase> = {
  "R-REJ-LIFECYCLE": {
    features: { life: "CONFLICT", key: "EQ", name: "EXACT", geo: "T1" },
    context: MUTUAL,
    class: "rejected",
  },
  "R-REJ-KEY-CONFLICT": {
    features: { key: "CONFLICT", name: "NEAR_SPELL", geo: "T1" },
    context: MUTUAL,
    class: "rejected",
  },
  "R-REJ-NAME-FAR": { features: { name: "DIFF", geo: "FAR" }, context: {}, class: "rejected" },
  "R-REJ-DOMINATED": {
    features: { name: "NEAR_SPELL", geo: "T1" },
    context: { taken: true },
    class: "rejected",
  },
  "R-AMB-MULTI": {
    features: { name: "EXACT", geo: "T1" },
    context: { multi: true },
    class: "ambiguous",
  },
  "R-AMB-EXTENSION": {
    features: { name: "NEAR_EXT", geo: "T1" },
    context: { taken: true },
    class: "ambiguous",
  },
  "R-AMB-CHANNEL-CONFLICT": {
    features: { name: "EXACT", geo: "FAR" },
    context: MUTUAL,
    class: "ambiguous",
  },
  "R-VER-KEY-NAME": {
    features: { key: "EQ", name: "EXACT", geo: "NA" },
    context: MUTUAL,
    class: "verified",
  },
  "R-VER-KEY-CODE": {
    features: { kind: "mrt_station", key: "EQ", code: "OWN", name: "NA", geo: "T1" },
    context: MUTUAL,
    class: "verified",
  },
  "R-VER-NAME-GEO": {
    features: { name: "EXACT", geo: "T1" },
    context: MUTUAL,
    class: "verified",
  },
  "R-RS-REGISTRY-CODE": {
    features: { kind: "mrt_station", code: "REGISTRY", name: "NA", geo: "T2" },
    context: MUTUAL,
    class: "rule-supported",
  },
  "R-RS-ALIAS-GEO": {
    features: { name: "ALIAS", geo: "T1" },
    context: MUTUAL,
    class: "rule-supported",
  },
  "R-RS-EXACT-WIDE": {
    features: { name: "EXACT", geo: "T2" },
    context: MUTUAL,
    class: "rule-supported",
  },
  "R-RS-NEAR-GEO": {
    features: { name: "NEAR_SPELL", geo: "T1" },
    context: MUTUAL,
    class: "rule-supported",
  },
  "R-RS-KEY-NEAR": {
    features: { key: "EQ", name: "NEAR_EXT", geo: "NA" },
    context: MUTUAL,
    class: "rule-supported",
  },
  "R-RS-REGISTER-EXACT": {
    features: { kind: "school", name: "EXACT", geo: "NA", registerNameUnique: true },
    context: MUTUAL,
    class: "rule-supported",
  },
  "R-RS-SPATIAL-ONLY": {
    features: { kind: "mrt_station", name: "NA", geo: "T1" },
    context: { mutual: true, onlyCandidate: true },
    class: "rule-supported",
  },
  "R-AMB-GEO-ONLY": { features: { name: "DIFF", geo: "T1" }, context: MUTUAL, class: "ambiguous" },
  "R-AMB-INSUFFICIENT": {
    features: { name: "EXACT", geo: "NA" },
    context: MUTUAL,
    class: "ambiguous",
  },
  "R-AMB-KEY-ONLY": {
    features: { key: "EQ", name: "DIFF", geo: "NA" },
    context: MUTUAL,
    class: "ambiguous",
  },
  "R-REJ-NO-EVIDENCE": { features: { name: "DIFF", geo: "NA" }, context: {}, class: "rejected" },
  "R-AMB-FALLTHROUGH": { features: { name: "EXACT", geo: "T1" }, context: {}, class: "ambiguous" },
};

function checkRuleCase(ruleId: string, ruleSet: PoiRuleSet): void {
  const ruleCase = RULE_CASES[ruleId];
  const ruling = decidePair(features(ruleCase.features), context(ruleCase.context), ruleSet);
  expect(ruling).toEqual({ ruleId, class: ruleCase.class });
}

/** Rows that sit just outside a restricted rule and must not be decided by it. */
const NEAR_MISSES: [
  label: string,
  f: Partial<PairFeatures>,
  c: Partial<PairContext>,
  id: string,
][] = [
  [
    "the register rule is for schools only",
    { kind: "park", name: "EXACT", geo: "NA", registerNameUnique: true },
    MUTUAL,
    "R-AMB-INSUFFICIENT",
  ],
  [
    "the register rule needs a name that is unique in both sources",
    { kind: "school", name: "EXACT", geo: "NA", registerNameUnique: false },
    MUTUAL,
    "R-AMB-INSUFFICIENT",
  ],
  [
    "the spatial-only rule is for stations and exits only",
    { kind: "hawker_centre", name: "NA", geo: "T1" },
    { mutual: true, onlyCandidate: true },
    "R-AMB-GEO-ONLY",
  ],
  [
    "the spatial-only rule needs the only candidate",
    { kind: "mrt_station", name: "NA", geo: "T1" },
    MUTUAL,
    "R-AMB-GEO-ONLY",
  ],
  [
    "the spatial-only rule needs the tight band",
    { kind: "mrt_exit", name: "NA", geo: "T2" },
    { mutual: true, onlyCandidate: true },
    "R-AMB-GEO-ONLY",
  ],
  [
    "a pair that is not mutual is never verified",
    { key: "EQ", name: "EXACT", geo: "T1" },
    {},
    "R-AMB-FALLTHROUGH",
  ],
  [
    "a key conflict with an exact name is a doubt, not a rejection",
    { key: "CONFLICT", name: "EXACT", geo: "T1" },
    MUTUAL,
    "R-AMB-CHANNEL-CONFLICT",
  ],
  [
    "an exact name with no key in the wide band is not verified",
    { name: "EXACT", geo: "T2" },
    MUTUAL,
    "R-RS-EXACT-WIDE",
  ],
  [
    "a registry code is a third party's assertion, never verified",
    { kind: "mrt_station", code: "REGISTRY", name: "NA", geo: "T1" },
    MUTUAL,
    "R-RS-REGISTRY-CODE",
  ],
  [
    "an own code beyond the bands is rejected like any unnamed far pair",
    { kind: "mrt_station", key: "EQ", code: "OWN", name: "NA", geo: "FAR" },
    MUTUAL,
    "R-REJ-NAME-FAR",
  ],
];

const CONTEXTS: PairContext[] = [false, true].flatMap((onlyCandidate) => [
  { taken: false, multi: false, mutual: false, onlyCandidate },
  { taken: true, multi: false, mutual: false, onlyCandidate },
  { taken: false, multi: true, mutual: false, onlyCandidate },
  { taken: true, multi: true, mutual: false, onlyCandidate },
  { taken: false, multi: false, mutual: true, onlyCandidate },
]);

function everyFeatureRow(): PairFeatures[] {
  const rows: PairFeatures[] = [];
  for (const kind of POI_KINDS)
    for (const key of KEY_FEATURES)
      for (const name of NAME_CHANNELS)
        for (const geo of GEO_BANDS)
          for (const life of LIFE_FEATURES)
            for (const code of CODE_LINKS)
              for (const registerNameUnique of [false, true])
                rows.push({ kind, key, name, geo, life, code, registerNameUnique });
  return rows;
}

/**
 * R7.1: every combination of kind, key, name channel, geo, life, code link and context gets exactly one rule and
 * one class. Returns the rule ids that the enumeration reached.
 */
function checkTotality(ruleSet: PoiRuleSet): Set<string> {
  const reached = new Set<string>();
  const ids = new Set(ruleSet.crossSourceRules.map((candidate) => candidate.id));
  for (const row of everyFeatureRow()) {
    for (const pairContext of CONTEXTS) {
      const ruling = decidePair(row, pairContext, ruleSet);
      if (!PAIR_CLASSES.includes(ruling.class) || !ids.has(ruling.ruleId)) {
        throw new Error(`no class for ${JSON.stringify({ row, pairContext, ruling })}`);
      }
      reached.add(ruling.ruleId);
    }
  }
  return reached;
}

type PrecedenceCase = [f: Partial<PairFeatures>, c: Partial<PairContext>, winner: string];

/** Rows that two or more rules match. The earlier rule of the table must decide. */
const PRECEDENCE_CASES: PrecedenceCase[] = [
  [{ life: "CONFLICT", key: "EQ", name: "EXACT", geo: "T1" }, MUTUAL, "R-REJ-LIFECYCLE"],
  [{ life: "CONFLICT", key: "CONFLICT", name: "DIFF", geo: "FAR" }, {}, "R-REJ-LIFECYCLE"],
  [{ key: "CONFLICT", name: "DIFF", geo: "FAR" }, {}, "R-REJ-KEY-CONFLICT"],
  [{ key: "CONFLICT", name: "DIFF", geo: "T1" }, MUTUAL, "R-REJ-KEY-CONFLICT"],
  [{ name: "DIFF", geo: "FAR" }, { taken: true }, "R-REJ-NAME-FAR"],
  [{ name: "DIFF", geo: "T1" }, { taken: true }, "R-REJ-DOMINATED"],
  [{ name: "ALIAS", geo: "T1" }, { taken: true, multi: true }, "R-REJ-DOMINATED"],
  [{ name: "NEAR_EXT", geo: "T1" }, { taken: true, multi: true }, "R-AMB-MULTI"],
  [{ name: "EXACT", geo: "FAR" }, { multi: true }, "R-AMB-MULTI"],
  [{ key: "EQ", name: "EXACT", geo: "T1" }, MUTUAL, "R-VER-KEY-NAME"],
  [{ name: "EXACT", geo: "T1" }, MUTUAL, "R-VER-NAME-GEO"],
  [{ key: "EQ", name: "NEAR_SPELL", geo: "T1" }, MUTUAL, "R-RS-NEAR-GEO"],
  [
    { kind: "mrt_station", key: "EQ", code: "OWN", name: "NA", geo: "T1" },
    { mutual: true, onlyCandidate: true },
    "R-VER-KEY-CODE",
  ],
  [
    { kind: "mrt_station", code: "REGISTRY", name: "NA", geo: "T1" },
    { mutual: true, onlyCandidate: true },
    "R-RS-REGISTRY-CODE",
  ],
  [
    { kind: "mrt_station", name: "NA", geo: "T1" },
    { mutual: true, onlyCandidate: true },
    "R-RS-SPATIAL-ONLY",
  ],
  [
    { kind: "school", name: "EXACT", geo: "NA", registerNameUnique: true },
    MUTUAL,
    "R-RS-REGISTER-EXACT",
  ],
  [{ key: "EQ", name: "DIFF", geo: "T2" }, MUTUAL, "R-AMB-GEO-ONLY"],
];

function checkPrecedence(ruleSet: PoiRuleSet): void {
  for (const [f, c, winner] of PRECEDENCE_CASES) {
    expect(decidePair(features(f), context(c), ruleSet).ruleId, JSON.stringify(f)).toBe(winner);
  }
}

/** Pairs of rules that both match one of the precedence rows; swapping them must change a decision. */
const PRECEDENCE_SWAPS: [string, string][] = [
  ["R-REJ-LIFECYCLE", "R-VER-KEY-NAME"],
  ["R-REJ-LIFECYCLE", "R-REJ-KEY-CONFLICT"],
  ["R-REJ-KEY-CONFLICT", "R-REJ-NAME-FAR"],
  ["R-REJ-KEY-CONFLICT", "R-AMB-GEO-ONLY"],
  ["R-REJ-NAME-FAR", "R-REJ-DOMINATED"],
  ["R-REJ-DOMINATED", "R-AMB-MULTI"],
  ["R-REJ-DOMINATED", "R-AMB-GEO-ONLY"],
  ["R-AMB-MULTI", "R-AMB-EXTENSION"],
  ["R-AMB-MULTI", "R-AMB-CHANNEL-CONFLICT"],
  ["R-VER-KEY-NAME", "R-AMB-FALLTHROUGH"],
  ["R-VER-NAME-GEO", "R-AMB-FALLTHROUGH"],
  ["R-RS-NEAR-GEO", "R-RS-KEY-NEAR"],
  ["R-VER-KEY-CODE", "R-RS-SPATIAL-ONLY"],
  ["R-RS-REGISTRY-CODE", "R-RS-SPATIAL-ONLY"],
  ["R-RS-SPATIAL-ONLY", "R-AMB-GEO-ONLY"],
  ["R-RS-REGISTER-EXACT", "R-AMB-INSUFFICIENT"],
  ["R-AMB-GEO-ONLY", "R-AMB-FALLTHROUGH"],
];

type Decide = (pairs: readonly CandidatePair[]) => PairDecision[];

const real: Decide = (pairs) => decideCrossSourcePairs(pairs, TEST_RULE_SET);

/**
 * The mutant: first come, first served. It takes pairs tier by tier in the order they arrive and lets the first
 * acceptable candidate of an observation win, with no check for a competitor.
 */
const greedyInInputOrder: Decide = (pairs) => {
  const taken = new Set<string>();
  const decisions: PairDecision[] = [];
  for (const tier of ["A", "B", "C"] as const) {
    for (const pair of pairs) {
      if (tierOf(pair.features) !== tier) continue;
      const sides = [
        `${pair.a.recordId}|${pair.b.sourceId}`,
        `${pair.b.recordId}|${pair.a.sourceId}`,
      ];
      const isTaken = sides.some((side) => taken.has(side));
      const ruling = decidePair(
        pair.features,
        { taken: isTaken, multi: false, mutual: !isTaken, onlyCandidate: !isTaken },
        TEST_RULE_SET,
      );
      if (ruling.class === "verified" || ruling.class === "rule-supported") {
        for (const side of sides) taken.add(side);
      }
      const [a, b] = [pair.a.recordId, pair.b.recordId].sort();
      decisions.push({
        a,
        b,
        scope: "cross-source",
        class: ruling.class,
        ruleIds: [ruling.ruleId],
        ruleSetVersion: ruleSetVersion(TEST_RULE_SET),
        features: pair.features,
        context: null,
        flags: [],
      });
    }
  }
  return decisions.sort((left, right) => (left.a + left.b < right.a + right.b ? -1 : 1));
};

const hawker = (source: string, key: string) => endpoint(source, "hawker_centre", key);
const station = (source: string, key: string) => endpoint(source, "mrt_station", key);

function decisionOf(decisions: readonly PairDecision[], pair: CandidatePair): PairDecision {
  const [a, b] = [pair.a.recordId, pair.b.recordId].sort();
  const found = decisions.find((decision) => decision.a === a && decision.b === b);
  if (found === undefined) throw new Error("the pair has no decision");
  return found;
}

function summary(decisions: readonly PairDecision[], pairs: readonly CandidatePair[]) {
  return pairs.map((pair) => {
    const decision = decisionOf(decisions, pair);
    return [decision.class, decision.ruleIds[0]];
  });
}

/** An exact partner takes the observation; near-named competitors are dominated (R7.1, design section 8). */
function checkExactDominatesNear(decide: Decide): void {
  const x = hawker(NEA, "x");
  const y = hawker(SECOND, "y");
  const exact = { a: x, b: y, features: features({ name: "EXACT", geo: "T1" }) };
  const nearSpell = {
    a: x,
    b: hawker(SECOND, "z"),
    features: features({ name: "NEAR_SPELL", geo: "T1" }),
  };
  const nearSubtype = {
    a: hawker(NEA, "w"),
    b: y,
    features: features({ name: "NEAR_SUBTYPE", geo: "T1" }),
  };
  const nearExtension = {
    a: x,
    b: hawker(SECOND, "v"),
    features: features({ name: "NEAR_EXT", geo: "T1" }),
  };
  const differentNearby = {
    a: hawker(NEA, "u"),
    b: y,
    features: features({ name: "DIFF", geo: "T1" }),
  };
  const pairs = [nearSpell, differentNearby, nearExtension, nearSubtype, exact];
  expect(
    summary(decide(pairs), [exact, nearSpell, nearSubtype, nearExtension, differentNearby]),
  ).toEqual([
    ["verified", "R-VER-NAME-GEO"],
    ["rejected", "R-REJ-DOMINATED"],
    ["rejected", "R-REJ-DOMINATED"],
    ["ambiguous", "R-AMB-EXTENSION"],
    ["rejected", "R-REJ-DOMINATED"],
  ]);
}

/** Two equally strong candidates of one observation: every pair among them is ambiguous, in any order. */
function checkEqualStrengthIsAmbiguous(decide: Decide): void {
  const x = hawker(NEA, "x");
  const first = { a: x, b: hawker(SECOND, "y1"), features: features({ name: "EXACT", geo: "T1" }) };
  const second = {
    a: x,
    b: hawker(SECOND, "y2"),
    features: features({ name: "EXACT", geo: "T1" }),
  };
  const bystander = {
    a: hawker(NEA, "x2"),
    b: second.b,
    features: features({ name: "EXACT", geo: "T2" }),
  };
  for (const pairs of [
    [first, second, bystander],
    [second, first, bystander],
    [bystander, second, first],
  ]) {
    expect(summary(decide(pairs), [first, second])).toEqual([
      ["ambiguous", "R-AMB-MULTI"],
      ["ambiguous", "R-AMB-MULTI"],
    ]);
    // The weaker pair loses to a candidate that itself did not match: it is a doubt, never a merge.
    expect(decisionOf(decide(pairs), bystander).class).toBe("ambiguous");
  }
}

/** A scenario with every kind of contest, used for the order-independence property. */
function scenario(): CandidatePair[] {
  const pairs: CandidatePair[] = [];
  for (let index = 0; index < 6; index++) {
    const own = hawker(NEA, `clear-${index}`);
    const other = hawker(SECOND, `clear-${index}`);
    pairs.push({ a: own, b: other, features: features({ name: "EXACT", geo: "T1" }) });
    pairs.push({
      a: own,
      b: hawker(SECOND, `near-${index}`),
      features: features({ name: index % 2 === 0 ? "NEAR_SPELL" : "NEAR_EXT", geo: "T2" }),
    });
    pairs.push({
      a: own,
      b: hawker(THIRD, `clear-${index}`),
      features: features({ name: "ALIAS", geo: "T2" }),
    });
    pairs.push({
      a: hawker(NEA, `far-${index}`),
      b: other,
      features: features({ name: "DIFF", geo: index % 2 === 0 ? "FAR" : "T2" }),
    });
  }
  for (let index = 0; index < 4; index++) {
    const own = hawker(NEA, `tie-${index}`);
    for (const candidate of ["a", "b", "c"]) {
      pairs.push({
        a: own,
        b: hawker(SECOND, `tie-${index}-${candidate}`),
        features: features({ name: "NEAR_SPELL", geo: "T1" }),
      });
    }
    pairs.push({
      a: hawker(NEA, `tie-${index}-other`),
      b: hawker(SECOND, `tie-${index}-a`),
      features: features({ name: "NEAR_SUBTYPE", geo: "T2" }),
    });
  }
  for (let index = 0; index < 4; index++) {
    const label = station(LTA, `code-${index}`);
    pairs.push({
      a: label,
      b: station(URA, `outline-${index}`),
      features: features({ kind: "mrt_station", name: "NA", geo: "T1" }),
    });
    if (index % 2 === 0) {
      pairs.push({
        a: label,
        b: station(URA, `outline-${index}-next`),
        features: features({ kind: "mrt_station", name: "NA", geo: "T1" }),
      });
    }
  }
  return pairs;
}

const ORDER_SHUFFLES = 100;

/** Shuffling the candidate order, and which end of a pair is called `a`, never changes a class. */
function checkOrderIndependence(decide: Decide): void {
  const pairs = scenario();
  const expected = decide(pairs);
  expect(expected).toHaveLength(pairs.length);
  const random = seededRandom(20261210);
  for (let round = 0; round < ORDER_SHUFFLES; round++) {
    const reordered = shuffled(pairs, random).map((pair) =>
      random() < 0.5 ? pair : { a: pair.b, b: pair.a, features: pair.features },
    );
    expect(decide(reordered), `shuffle ${round}`).toEqual(expected);
  }
}

describe("rule table", () => {
  it("has one constructed case per cross-source rule id", () => {
    expect(Object.keys(RULE_CASES)).toEqual(CROSS_SOURCE_RULES.map((candidate) => candidate.id));
  });

  it.each(Object.keys(RULE_CASES))("%s decides its case", (ruleId) => {
    checkRuleCase(ruleId, TEST_RULE_SET);
  });

  it.each(Object.keys(RULE_CASES))(
    "the case of %s fails on a table without that rule",
    (ruleId) => {
      expect(() => checkRuleCase(ruleId, withCrossRules(withoutRule(ruleId)))).toThrow();
    },
  );

  it.each(NEAR_MISSES)("%s", (_label, f, c, ruleId) => {
    expect(decidePair(features(f), context(c), TEST_RULE_SET).ruleId).toBe(ruleId);
  });

  it("is total: every combination of key, name channel, geo, life and context has one class", () => {
    const reached = checkTotality(TEST_RULE_SET);
    // No rule is dead: the enumeration reaches every rule of the table.
    expect([...reached].sort()).toEqual(CROSS_SOURCE_RULES.map((candidate) => candidate.id).sort());
  });

  it("decides the two named coordinate-free cases", () => {
    expect(
      decidePair(features({ key: "EQ", name: "DIFF", geo: "NA" }), context({}), TEST_RULE_SET),
    ).toEqual({ ruleId: "R-AMB-KEY-ONLY", class: "ambiguous" });
    expect(
      decidePair(features({ key: "NA", name: "DIFF", geo: "NA" }), context({}), TEST_RULE_SET),
    ).toEqual({ ruleId: "R-REJ-NO-EVIDENCE", class: "rejected" });
  });

  it("gives one decision to a lone pair of every key, name channel, geo and life", () => {
    const pair = { a: hawker(NEA, "x"), b: hawker(SECOND, "y") };
    for (const key of KEY_FEATURES)
      for (const name of NAME_CHANNELS)
        for (const geo of GEO_BANDS)
          for (const life of LIFE_FEATURES) {
            const decisions = real([{ ...pair, features: features({ key, name, geo, life }) }]);
            expect(decisions).toHaveLength(1);
            expect(PAIR_CLASSES).toContain(decisions[0].class);
            expect(decisions[0].ruleIds).toHaveLength(1);
            expect(decisions[0].ruleSetVersion).toBe(ruleSetVersion(TEST_RULE_SET));
          }
  });

  it("refuses a table without its last rule: it is not total", () => {
    expect(() => checkTotality(withCrossRules(withoutRule("R-AMB-FALLTHROUGH")))).toThrow(
      /not total/,
    );
  });

  it("lets the first matching rule decide", () => {
    checkPrecedence(TEST_RULE_SET);
  });

  it.each(PRECEDENCE_SWAPS)("refuses a table with %s and %s swapped", (first, second) => {
    expect(() => checkPrecedence(withCrossRules(swapRules(first, second)))).toThrow();
  });

  it("refuses a context that cannot occur and a condition on an unknown fact", () => {
    const row = features({ name: "EXACT", geo: "T1" });
    expect(() => decidePair(row, context({ mutual: true, taken: true }), TEST_RULE_SET)).toThrow();
    expect(() => decidePair(row, context({ mutual: true, multi: true }), TEST_RULE_SET)).toThrow();
    const typo = withCrossRules((rules) => [
      { id: "R-TYPO", class: "rejected", when: { nmae: ["EXACT"] }, anyOf: [], flags: [] },
      ...rules,
    ]);
    expect(() => decidePair(row, context({}), typo)).toThrow(/unknown fact/);
  });
});

describe("tiers and exclusivity", () => {
  it("lets an EXACT partner dominate NEAR_* competitors", () => {
    checkExactDominatesNear(real);
  });

  it("makes equal-strength competitors ambiguous", () => {
    checkEqualStrengthIsAmbiguous(real);
  });

  it("never changes a class when the candidate order is shuffled", () => {
    checkOrderIndependence(real);
  });

  it("refuses a first-come decider: it has no ties and depends on the order", () => {
    expect(() => checkEqualStrengthIsAmbiguous(greedyInInputOrder)).toThrow();
    expect(() => checkOrderIndependence(greedyInInputOrder)).toThrow();
  });

  it("lets the tighter band win, and leaves the loser ambiguous, not merged", () => {
    const x = hawker(NEA, "x");
    const tight = {
      a: x,
      b: hawker(SECOND, "y1"),
      features: features({ name: "EXACT", geo: "T1" }),
    };
    const wide = {
      a: x,
      b: hawker(SECOND, "y2"),
      features: features({ name: "EXACT", geo: "T2" }),
    };
    expect(summary(real([wide, tight]), [tight, wide])).toEqual([
      ["verified", "R-VER-NAME-GEO"],
      ["ambiguous", "R-AMB-FALLTHROUGH"],
    ]);
  });

  it("applies exclusivity per other source", () => {
    const x = hawker(NEA, "x");
    const second = {
      a: x,
      b: hawker(SECOND, "y"),
      features: features({ name: "EXACT", geo: "T1" }),
    };
    const third = { a: x, b: hawker(THIRD, "z"), features: features({ name: "EXACT", geo: "T1" }) };
    expect(summary(real([second, third]), [second, third])).toEqual([
      ["verified", "R-VER-NAME-GEO"],
      ["verified", "R-VER-NAME-GEO"],
    ]);
  });

  it("does not take an endpoint for a mutual pair that no positive rule accepts", () => {
    // Tier A by its key, but the names differ: ambiguous. The near-named pair of tier B is then free to match.
    const x = hawker(NEA, "x");
    const keyOnly = {
      a: x,
      b: hawker(SECOND, "y1"),
      features: features({ key: "EQ", name: "DIFF", geo: "T1" }),
    };
    const near = {
      a: x,
      b: hawker(SECOND, "y2"),
      features: features({ name: "NEAR_SPELL", geo: "T1" }),
    };
    expect(summary(real([keyOnly, near]), [keyOnly, near])).toEqual([
      ["ambiguous", "R-AMB-GEO-ONLY"],
      ["rule-supported", "R-RS-NEAR-GEO"],
    ]);
  });

  it("uses the spatial-only rule for a code label only when the outline is its only candidate", () => {
    const label = station(LTA, "STATION_NA:CC30");
    const spatial = features({ kind: "mrt_station", name: "NA", geo: "T1" });
    const keppel = { a: label, b: station(URA, "keppel"), features: spatial };
    expect(summary(real([keppel]), [keppel])).toEqual([["rule-supported", "R-RS-SPATIAL-ONLY"]]);

    // A second outline in the wide band is a live candidate: the label could be either station.
    const wide = {
      a: label,
      b: station(URA, "next"),
      features: { ...spatial, geo: "T2" as const },
    };
    expect(summary(real([keppel, wide]), [keppel, wide])).toEqual([
      ["ambiguous", "R-AMB-GEO-ONLY"],
      ["ambiguous", "R-AMB-GEO-ONLY"],
    ]);

    // A far outline is rejected, so it is no candidate.
    const far = { a: label, b: station(URA, "far"), features: { ...spatial, geo: "FAR" as const } };
    expect(summary(real([keppel, far]), [keppel, far])).toEqual([
      ["rule-supported", "R-RS-SPATIAL-ONLY"],
      ["rejected", "R-REJ-NAME-FAR"],
    ]);
  });

  it("keeps a code label beside a taken outline ambiguous: a code has no name to be dominated", () => {
    const outline = station(URA, "harbourfront");
    const named = {
      a: station(LTA, "STATION_NA:HARBOURFRONT MRT STATION"),
      b: outline,
      features: features({ kind: "mrt_station", name: "EXACT", geo: "T1" }),
    };
    const code = {
      a: station(LTA, "STATION_NA:CC30"),
      b: outline,
      features: features({ kind: "mrt_station", name: "NA", geo: "T1" }),
    };
    const other = {
      a: station(LTA, "STATION_NA:TELOK BLANGAH MRT STATION"),
      b: outline,
      features: features({ kind: "mrt_station", name: "DIFF", geo: "T2" }),
    };
    expect(summary(real([code, other, named]), [named, code, other])).toEqual([
      ["verified", "R-VER-NAME-GEO"],
      ["ambiguous", "R-AMB-GEO-ONLY"],
      ["rejected", "R-REJ-DOMINATED"],
    ]);
  });

  it("resolves a code label through its own code or the registry, in their classes", () => {
    const own = {
      a: station(LTA, "STATION_NA:CC31"),
      b: station(URA, "cantonment"),
      features: features({ kind: "mrt_station", key: "EQ", code: "OWN", name: "NA", geo: "T1" }),
    };
    const registry = {
      a: station(LTA, "STATION_NA:CC9"),
      b: station(URA, "paya-lebar"),
      features: features({ kind: "mrt_station", code: "REGISTRY", name: "NA", geo: "T2" }),
    };
    expect(summary(real([registry, own]), [own, registry])).toEqual([
      ["verified", "R-VER-KEY-CODE"],
      ["rule-supported", "R-RS-REGISTRY-CODE"],
    ]);
  });

  it("stores the features, the context, one rule id and the rule-set version, in record-id order", () => {
    const pair = {
      a: hawker(SECOND, "y"),
      b: hawker(NEA, "x"),
      features: features({ name: "EXACT", geo: "T1" }),
    };
    const [decision] = real([pair]);
    expect(decision.a < decision.b).toBe(true);
    expect(decision).toMatchObject({
      scope: "cross-source",
      class: "verified",
      ruleIds: ["R-VER-NAME-GEO"],
      ruleSetVersion: ruleSetVersion(TEST_RULE_SET),
      features: pair.features,
      context: { taken: false, multi: false, mutual: true, onlyCandidate: true },
    });
  });

  /** Every source covers every kind: the registry of a decider that does not look at a source's kinds. */
  const EVERY_KIND_RULE_SET = buildRuleSet({
    sources: TEST_SOURCES.map((source) => ({ ...source, kinds: POI_KINDS })),
    aliasDictionaries: TEST_ALIAS_DICTIONARIES,
  });

  /**
   * A pair is decided as a kind that both of its sources cover. Two hawker sources given the kind `school` would
   * otherwise reach the register rule, which is for schools only.
   */
  function checkPairKindIsCovered(decide: Decide): void {
    const pair = { a: hawker(NEA, "x"), b: hawker(SECOND, "y") };
    const asSchool = features({
      kind: "school",
      name: "EXACT",
      geo: "NA",
      registerNameUnique: true,
    });
    expect(() => decide([{ ...pair, features: asSchool }])).toThrow(/does not cover kind school/);
    // One side covers the kind, the other does not.
    const station = features({ kind: "mrt_station", name: "EXACT", geo: "T1" });
    expect(() => decide([{ a: station_(LTA), b: hawker(NEA, "x"), features: station }])).toThrow(
      /does not cover kind mrt_station/,
    );
    expect(decide([{ ...pair, features: { ...asSchool, kind: "hawker_centre" } }])).toHaveLength(1);
  }
  const station_ = (source: string) => station(source, "s");

  it("refuses a pair whose kind one of its sources does not cover", () => {
    checkPairKindIsCovered(real);
  });

  it("refuses a decider that does not look at the kinds of a source", () => {
    const ignoresKinds: Decide = (pairs) => decideCrossSourcePairs(pairs, EVERY_KIND_RULE_SET);
    expect(() => checkPairKindIsCovered(ignoresKinds)).toThrow();
    // Without the check, the hawker pair is decided by the rule that is for schools only.
    const [decision] = ignoresKinds([
      {
        a: hawker(NEA, "x"),
        b: hawker(SECOND, "y"),
        features: features({ kind: "school", name: "EXACT", geo: "NA", registerNameUnique: true }),
      },
    ]);
    expect(decision.ruleIds).toEqual(["R-RS-REGISTER-EXACT"]);
  });

  it("refuses pairs that R7.2 does not allow to be resolved", () => {
    const f = features({ name: "EXACT", geo: "T1" });
    const x = hawker(NEA, "x");
    // A source that is not admitted, one that is not in the registry, one independence group, one source.
    expect(() => real([{ a: x, b: hawker("overture-places", "y"), features: f }])).toThrow(
      /not admitted/,
    );
    expect(() => real([{ a: x, b: hawker("osm-overpass", "y"), features: f }])).toThrow(/registry/);
    expect(() => real([{ a: x, b: hawker("nea-second-file", "y"), features: f }])).toThrow(/R7\.2/);
    expect(() => real([{ a: x, b: hawker(NEA, "y"), features: f }])).toThrow(/one source/);
    expect(() => real([{ a: x, b: x, features: f }])).toThrow(/two records/);
    const pair = { a: x, b: hawker(SECOND, "y"), features: f };
    expect(() => real([pair, { ...pair, a: pair.b, b: pair.a }])).toThrow(/listed twice/);
  });
});

describe("rule_set_version", () => {
  type Edit = (ruleSet: PoiRuleSet) => PoiRuleSet;
  const [firstSource, ...otherSources] = TEST_RULE_SET.sources;

  /** One change per class of input that R7.5 names. Each changes that input and nothing else. */
  const EDITS: Record<string, Edit> = {
    "a band threshold": (ruleSet) => ({
      ...ruleSet,
      bands: {
        ...ruleSet.bands,
        school: { ...ruleSet.bands.school, point: { t1Metres: 101, t2Metres: 250 } },
      },
    }),
    "a candidate radius": (ruleSet) => ({
      ...ruleSet,
      candidates: {
        ...ruleSet.candidates,
        radii: { ...ruleSet.candidates.radii, park: { pointMetres: 801, outlineMetres: 300 } },
      },
    }),
    "the group cap": (ruleSet) => ({
      ...ruleSet,
      candidates: { ...ruleSet.candidates, groupCap: ruleSet.candidates.groupCap + 1 },
    }),
    "a lexicon entry": (ruleSet) => ({
      ...ruleSet,
      lexicon: {
        ...ruleSet.lexicon,
        kinds: {
          ...ruleSet.lexicon.kinds,
          park: {
            ...ruleSet.lexicon.kinds.park,
            abbreviations: { ...ruleSet.lexicon.kinds.park.abbreviations, pk: "parkway" },
          },
        },
      },
    }),
    "an alias": (ruleSet) => ({
      ...ruleSet,
      aliasDictionaries: {
        "lta-station-code-registry": {
          ...TEST_ALIAS_DICTIONARIES["lta-station-code-registry"],
          DT4: "HUME",
        },
      },
    }),
    "an independence group": (ruleSet) => ({
      ...ruleSet,
      sources: [{ ...firstSource, independenceGroup: "merged-group" }, ...otherSources],
    }),
    "an anchor rank": (ruleSet) => ({
      ...ruleSet,
      sources: [{ ...firstSource, anchorRank: firstSource.anchorRank + 1 }, ...otherSources],
    }),
    "the rule order": (ruleSet) =>
      withCrossRules(swapRules("R-RS-NEAR-GEO", "R-RS-KEY-NEAR"), ruleSet),
    "a rule's class": (ruleSet) =>
      withCrossRules(
        (rules) =>
          rules.map((candidate) =>
            candidate.id === "R-RS-EXACT-WIDE" ? { ...candidate, class: "verified" } : candidate,
          ),
        ruleSet,
      ),
    "the intra-source policy": (ruleSet) => ({
      ...ruleSet,
      intraSourceRules: ruleSet.intraSourceRules.slice(1),
    }),
    "the collapse distance": (ruleSet) => ({ ...ruleSet, footprintCollapseMetres: 151 }),
  };

  function checkSensitivity(versionOf: (ruleSet: PoiRuleSet) => string, edit: Edit): void {
    expect(versionOf(edit(TEST_RULE_SET))).not.toBe(versionOf(TEST_RULE_SET));
  }

  /** The mutant R7.5 names: a version that is a hash of the rule table alone. */
  const ruleTableOnly = (ruleSet: PoiRuleSet) => sha256Hex(canonicalJson(ruleSet.crossSourceRules));

  it.each(Object.keys(EDITS))("changes when only %s changes", (name) => {
    checkSensitivity(ruleSetVersion, EDITS[name]);
  });

  it("gives every one of those changes its own version", () => {
    const versions = Object.values(EDITS).map((edit) => ruleSetVersion(edit(TEST_RULE_SET)));
    expect(new Set(versions).size).toBe(versions.length);
  });

  it.each([
    "a band threshold",
    "a candidate radius",
    "the group cap",
    "a lexicon entry",
    "an alias",
    "an independence group",
    "an anchor rank",
  ])("refuses a version hashed from the rule table alone: it misses %s", (name) => {
    expect(() => checkSensitivity(ruleTableOnly, EDITS[name])).toThrow();
  });

  it("is a 64-character lower-case hex SHA-256 of the canonical document", () => {
    expect(ruleSetVersion(TEST_RULE_SET)).toMatch(/^[0-9a-f]{64}$/);
    expect(ruleSetVersion(TEST_RULE_SET)).toBe(sha256Hex(canonicalJson(TEST_RULE_SET)));
  });

  /**
   * The version of the test rule set, with the canonical form and the hash made by other tools than the code under
   * test: the document is dumped with plain `JSON.stringify`, `jq -S` sorts its keys and `shasum` hashes the bytes.
   * A change to a rule, a threshold, a radius or a lexicon entry must change this value; update it with:
   *
   *   npx tsx -e 'import { TEST_RULE_SET } from "./tests/helpers/poiResolution";
   *     process.stdout.write(JSON.stringify(TEST_RULE_SET));' | jq -cjS . | shasum -a 256
   */
  const TEST_RULE_SET_VERSION = "2ac5440a4edeb8b3fb97af23f668713197730c7a7d6f3f8d8ef08d221f20ce0d";

  it("matches the version computed with jq and shasum", () => {
    expect(ruleSetVersion(TEST_RULE_SET)).toBe(TEST_RULE_SET_VERSION);
  });

  it("does not depend on the order in which sources and their kinds are listed", () => {
    const random = seededRandom(7);
    const reordered = buildRuleSet({
      sources: shuffled(TEST_SOURCES, random).map((source) => ({
        ...source,
        kinds: source.kinds.toReversed(),
      })),
      aliasDictionaries: { "lta-station-code-registry": { DT18: "TELOK AYER", CC9: "PAYA LEBAR" } },
    });
    expect(ruleSetVersion(reordered)).toBe(ruleSetVersion(TEST_RULE_SET));
  });

  type Build = typeof buildRuleSet;

  /**
   * The rule set is a snapshot. A change to the inputs after the build changes neither the rule set nor its
   * version, and a write to the rule set throws, so the version remembered for it cannot go stale.
   */
  function checkRuleSetIsASnapshot(build: Build): void {
    const dictionary: Record<string, string> = { DT18: "TELOK AYER" };
    const kinds: PoiKind[] = ["mrt_station"];
    const source = {
      sourceId: "one-source",
      independenceGroup: "one-group",
      anchorRank: 10,
      admissionStatus: "admitted" as const,
      kinds,
    };
    const sources = [source];
    const ruleSet = build({ sources, aliasDictionaries: { registry: dictionary } });
    const before = ruleSetVersion(ruleSet);
    const document = canonicalJson(ruleSet);

    dictionary.DT18 = "HUME";
    dictionary.DT4 = "HUME";
    kinds.push("park");
    source.independenceGroup = "another-group";
    sources.push({ ...source, sourceId: "second-source" });

    expect(canonicalJson(ruleSet)).toBe(document);
    expect(ruleSetVersion(ruleSet)).toBe(before);
    expect(ruleSetVersion(ruleSet)).toBe(sha256Hex(canonicalJson(ruleSet)));

    const writable = ruleSet as unknown as {
      aliasDictionaries: Record<string, Record<string, string>>;
      sources: { anchorRank: number }[];
      bands: Record<string, { point: { t1Metres: number } }>;
      crossSourceRules: unknown[];
      footprintCollapseMetres: number;
    };
    expect(() => {
      writable.aliasDictionaries.registry.DT18 = "HUME";
    }).toThrow(TypeError);
    expect(() => {
      writable.sources[0].anchorRank = 99;
    }).toThrow(TypeError);
    expect(() => {
      writable.bands.school.point.t1Metres = 1;
    }).toThrow(TypeError);
    expect(() => writable.crossSourceRules.pop()).toThrow(TypeError);
    expect(() => {
      writable.footprintCollapseMetres = 1;
    }).toThrow(TypeError);
  }

  it("is a frozen snapshot of its inputs", () => {
    checkRuleSetIsASnapshot(buildRuleSet);
    // The module's own tables are copied too, and stay as they were.
    expect(TEST_RULE_SET.crossSourceRules).not.toBe(CROSS_SOURCE_RULES);
    expect(TEST_RULE_SET.crossSourceRules).toEqual(CROSS_SOURCE_RULES);
  });

  it("refuses a rule set that keeps its inputs by reference", () => {
    const byReference: Build = (inputs) => ({ ...TEST_RULE_SET, ...inputs });
    expect(() => checkRuleSetIsASnapshot(byReference)).toThrow();
  });

  it("hashes a rule set that buildRuleSet did not make on every call", () => {
    const dictionary: Record<string, string> = { DT18: "TELOK AYER" };
    const handMade = { ...TEST_RULE_SET, aliasDictionaries: { registry: dictionary } };
    const before = ruleSetVersion(handMade);
    dictionary.DT18 = "HUME";
    expect(ruleSetVersion(handMade)).not.toBe(before);
  });

  it("refuses a registry that lists a source twice", () => {
    expect(() =>
      buildRuleSet({ sources: [...TEST_SOURCES, TEST_SOURCES[0]], aliasDictionaries: {} }),
    ).toThrow(/listed twice/);
  });
});

describe("pair features", () => {
  it.each([
    ["mrt_station", "point", [150, 300, 500]],
    ["mrt_station", "outline", [50, 150, 300]],
    ["mrt_exit", "point", [15, 40, 100]],
    ["school", "point", [100, 250, 600]],
    ["supermarket", "point", [75, 200, 400]],
    ["hawker_centre", "point", [60, 150, 400]],
    ["park", "point", [150, 500, 800]],
    ["park", "outline", [0, 100, 300]],
  ] as const)(
    "maps %s %s distances to the bands of design section 8",
    (kind, form, [t1, t2, rb]) => {
      const band = (metres: number | null) => geoBand(TEST_RULE_SET, kind, form, metres);
      expect([
        band(0),
        band(t1),
        band(t1 + 0.01),
        band(t2),
        band(t2 + 0.01),
        band(rb),
        band(rb + 0.01),
        band(null),
      ]).toEqual(["T1", "T1", "T2", "T2", "FAR", "FAR", "BEYOND", "NA"]);
    },
  );

  it("takes each band's outer limit from the candidate radius", () => {
    const wider = {
      ...TEST_RULE_SET,
      candidates: {
        ...TEST_RULE_SET.candidates,
        radii: {
          ...TEST_RULE_SET.candidates.radii,
          school: { pointMetres: 700, outlineMetres: null },
        },
      },
    };
    expect(geoBand(TEST_RULE_SET, "school", "point", 650)).toBe("BEYOND");
    expect(geoBand(wider, "school", "point", 650)).toBe("FAR");
  });

  type Band = typeof geoBand;

  /** A kind without an outline band has no outline feature, whatever the distance, also when there is none. */
  function checkFormIsValidatedFirst(band: Band): void {
    for (const kind of ["mrt_exit", "school", "supermarket", "hawker_centre"] as const) {
      for (const metres of [null, 0, 10]) {
        expect(() => band(TEST_RULE_SET, kind, "outline", metres), kind).toThrow(/no outline band/);
      }
      expect(band(TEST_RULE_SET, kind, "point", null)).toBe("NA");
    }
    expect(band(TEST_RULE_SET, "mrt_station", "outline", null)).toBe("NA");
    expect(band(TEST_RULE_SET, "park", "outline", null)).toBe("NA");
  }

  it("checks that the kind has the form before it answers NA", () => {
    checkFormIsValidatedFirst(geoBand);
  });

  it("refuses a band that answers NA before it checks the form", () => {
    const naFirst: Band = (ruleSet, kind, form, metres) =>
      metres === null ? "NA" : geoBand(ruleSet, kind, form, metres);
    expect(() => checkFormIsValidatedFirst(naFirst)).toThrow();
  });

  it("refuses a distance that is not a length and a form the kind does not have", () => {
    expect(() => geoBand(TEST_RULE_SET, "school", "point", -1)).toThrow();
    expect(() => geoBand(TEST_RULE_SET, "school", "point", Number.NaN)).toThrow();
    expect(() => geoBand(TEST_RULE_SET, "school", "outline", 10)).toThrow(/no outline band/);
    expect(() => footprintBand(TEST_RULE_SET, Number.POSITIVE_INFINITY)).toThrow();
  });

  it("compares footprints with the collapse distance", () => {
    expect([150, 150.01, null].map((metres) => footprintBand(TEST_RULE_SET, metres))).toEqual([
      "WITHIN",
      "BEYOND",
      "NA",
    ]);
  });

  it("compares identity keys", () => {
    expect(keyFeature("099840", "099840")).toBe("EQ");
    expect(keyFeature("099840", "099841")).toBe("CONFLICT");
    expect(keyFeature("099840", null)).toBe("NA");
    expect(keyFeature(null, null)).toBe("NA");
  });

  it("finds a lifecycle conflict only between an operational record and one that is not open", () => {
    const life = (a: Lifecycle, b: Lifecycle) =>
      lifeFeature(
        TEST_RULE_SET,
        "hawker_centre",
        { lifecycle: a, subtypes: [] },
        { lifecycle: b, subtypes: [] },
      );
    expect(life("operational", "under_construction")).toBe("CONFLICT");
    expect(life("planned", "operational")).toBe("CONFLICT");
    expect(life("interim", "operational")).toBe("CONFLICT");
    expect(life("operational", "unknown")).toBe("OK");
    expect(life("unknown", "planned")).toBe("OK");
    expect(life("planned", "under_construction")).toBe("OK");
    expect(life("operational", "operational")).toBe("OK");
  });

  it("finds a subtype conflict for stations and parks only", () => {
    const life = (kind: "mrt_station" | "park" | "hawker_centre", a: string[], b: string[]) =>
      lifeFeature(
        TEST_RULE_SET,
        kind,
        { lifecycle: "unknown", subtypes: a },
        { lifecycle: "unknown", subtypes: b },
      );
    expect(life("mrt_station", ["mrt"], ["lrt"])).toBe("CONFLICT");
    expect(life("park", ["park"], ["playground"])).toBe("CONFLICT");
    expect(life("park", ["park", "car-park"], ["car-park", "park"])).toBe("OK");
    expect(life("mrt_station", ["mrt"], [])).toBe("OK");
    expect(life("hawker_centre", ["market"], ["centre", "food"])).toBe("OK");
  });
});

describe("intra-source policy", () => {
  const DISTINCT: IntraSourceFeatures = {
    kind: "mrt_exit",
    identityKey: "DIFF",
    geo: "T1",
    bothOutlines: false,
    name: "EXACT",
    sameSubtype: true,
    footprint: "NA",
    code: "NONE",
  };
  const exit = (key: string) => endpoint(LTA, "mrt_exit", key);
  const decide = (overrides: Partial<IntraSourceFeatures>, ruleSet = TEST_RULE_SET) =>
    decideIntraSourcePair(
      { a: exit("21121"), b: exit("21122"), features: { ...DISTINCT, ...overrides } },
      ruleSet,
    );

  type IntraCase = {
    features: Partial<IntraSourceFeatures>;
    class: PairDecisionClass;
    flags: string[];
  };

  const INTRA_CASES: Record<string, IntraCase> = {
    "R-COLLAPSE-FOOTPRINT": {
      features: { kind: "mrt_station", bothOutlines: true, footprint: "WITHIN", identityKey: "NA" },
      class: "collapse",
      flags: [],
    },
    "R-COLLAPSE-REGISTRY": {
      features: { kind: "mrt_station", code: "REGISTRY", name: "NA", geo: "T2", identityKey: "NA" },
      class: "collapse",
      flags: [],
    },
    "R-AMB-INTRA-COLLISION": {
      features: { identityKey: "EQ", geo: "FAR" },
      class: "ambiguous",
      flags: [KEY_COLLISION_FLAG],
    },
    "R-REJ-INTRA-FAR": {
      features: { identityKey: "EQ", geo: "BEYOND" },
      class: "rejected",
      flags: [],
    },
    "R-REJ-INTRA-DISTINCT-KEY": { features: {}, class: "rejected", flags: [] },
  };

  function checkIntraCase(ruleId: string, ruleSet: PoiRuleSet): void {
    const intraCase = INTRA_CASES[ruleId];
    expect(decide(intraCase.features, ruleSet)).toMatchObject({
      scope: "intra-source",
      class: intraCase.class,
      ruleIds: [ruleId],
      flags: intraCase.flags,
      context: null,
    });
  }

  it("has one constructed case per intra-source rule id", () => {
    expect(Object.keys(INTRA_CASES)).toEqual(INTRA_SOURCE_RULES.map((candidate) => candidate.id));
  });

  it.each(Object.keys(INTRA_CASES))("%s decides its case", (ruleId) => {
    checkIntraCase(ruleId, TEST_RULE_SET);
  });

  it.each(Object.keys(INTRA_CASES))(
    "the case of %s fails on a policy without that rule",
    (ruleId) => {
      const mutant = {
        ...TEST_RULE_SET,
        intraSourceRules: TEST_RULE_SET.intraSourceRules.filter(
          (candidate) => candidate.id !== ruleId,
        ),
      };
      expect(() => checkIntraCase(ruleId, mutant)).toThrow();
    },
  );

  it("never merges two records of one source outside the two collapse forms", () => {
    for (const identityKey of ["EQ", "DIFF", "NA"] as const)
      for (const geo of GEO_BANDS)
        for (const name of NAME_CHANNELS) {
          const decision = decide({ identityKey, geo, name });
          expect(["ambiguous", "rejected"]).toContain(decision.class);
        }
  });

  it("collapses outlines only with the same name and subtype inside the collapse distance", () => {
    const outlines = { kind: "mrt_station", bothOutlines: true, identityKey: "NA" } as const;
    expect(decide({ ...outlines, footprint: "WITHIN" }).class).toBe("collapse");
    expect(decide({ ...outlines, footprint: "BEYOND" }).class).toBe("rejected");
    expect(decide({ ...outlines, footprint: "WITHIN", sameSubtype: false }).class).toBe("rejected");
    expect(decide({ ...outlines, footprint: "WITHIN", name: "NEAR_SPELL" }).class).toBe("rejected");
    expect(decide({ ...outlines, footprint: "WITHIN", bothOutlines: false }).class).toBe(
      "rejected",
    );
  });

  it("collapses a code label and a registry-equated name label only inside the bands", () => {
    const registry = {
      kind: "mrt_station",
      code: "REGISTRY",
      name: "NA",
      identityKey: "NA",
    } as const;
    expect(decide({ ...registry, geo: "T1" }).class).toBe("collapse");
    expect(decide({ ...registry, geo: "FAR" }).class).toBe("rejected");
    expect(decide({ ...registry, geo: "NA" }).class).toBe("rejected");
  });

  it("treats an equal key without a geometry as a collision, because it cannot be shown to be far", () => {
    expect(decide({ identityKey: "EQ", geo: "NA" }).ruleIds).toEqual(["R-AMB-INTRA-COLLISION"]);
  });

  type DecideIntra = typeof decideIntraSourcePair;

  /** Two records of one source are decided as a kind that the source covers. */
  function checkIntraKindIsCovered(decideIntra: DecideIntra): void {
    const pair = { a: exit("21121"), b: exit("21122") };
    expect(() =>
      decideIntra({ ...pair, features: { ...DISTINCT, kind: "school" } }, TEST_RULE_SET),
    ).toThrow(/does not cover kind school/);
    expect(decideIntra({ ...pair, features: DISTINCT }, TEST_RULE_SET).class).toBe("rejected");
  }

  it("refuses a pair whose kind its source does not cover", () => {
    checkIntraKindIsCovered(decideIntraSourcePair);
  });

  it("refuses an intra-source decider that does not look at the kinds of a source", () => {
    const everyKind = buildRuleSet({
      sources: TEST_SOURCES.map((source) => ({ ...source, kinds: POI_KINDS })),
      aliasDictionaries: TEST_ALIAS_DICTIONARIES,
    });
    const ignoresKinds: DecideIntra = (pair) => decideIntraSourcePair(pair, everyKind);
    expect(() => checkIntraKindIsCovered(ignoresKinds)).toThrow();
  });

  it("refuses two sources, and a policy that would let one source corroborate itself", () => {
    expect(() =>
      decideIntraSourcePair(
        {
          a: exit("21121"),
          b: endpoint(URA, "mrt_station", "1"),
          features: { ...DISTINCT, kind: "mrt_station" },
        },
        TEST_RULE_SET,
      ),
    ).toThrow(/two sources/);
    const selfCorroborating = {
      ...TEST_RULE_SET,
      intraSourceRules: [
        { id: "R-BAD", class: "verified" as const, when: {}, anyOf: [], flags: [] },
      ],
    };
    expect(() => decide({}, selfCorroborating)).toThrow(/R1\.2/);
  });

  it("flags two schools of one register that share a campus, and keeps them apart", () => {
    const a = endpoint(MOE, "school", "SINGAPORE CHINESE GIRLS' PRIMARY SCHOOL|309437");
    const b = endpoint(MOE, "school", "SINGAPORE CHINESE GIRLS' SCHOOL|309437");
    const decision = decideIntraSourcePair(
      {
        a,
        b,
        features: { ...DISTINCT, kind: "school", identityKey: "EQ", geo: "NA", name: "DIFF" },
      },
      TEST_RULE_SET,
    );
    // Two schools on one campus stay two records, flagged.
    expect(decision).toMatchObject({ class: "ambiguous", flags: [KEY_COLLISION_FLAG] });
  });
});
