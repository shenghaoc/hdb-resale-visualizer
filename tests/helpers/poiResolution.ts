import {
  buildRuleSet,
  type PairContext,
  type PairEndpoint,
  type PairFeatures,
  type PoiRule,
  type PoiRuleSet,
  type PoiSourceRegistryEntry,
} from "../../shared/poi/decide";
import { recordId } from "../../shared/poi/ids";
import type { PoiKind } from "../../shared/poi/kinds";

/**
 * A registry for the decision-engine and entity tests. The statuses are test data: the spec admits no source, and
 * `second-opinion` and `third-opinion` exist only so that a kind has two or three independent groups to resolve.
 */
export const TEST_SOURCES: readonly PoiSourceRegistryEntry[] = [
  {
    sourceId: "lta-mrt-exit-geojson",
    independenceGroup: "lta",
    anchorRank: 10,
    admissionStatus: "admitted",
    kinds: ["mrt_station", "mrt_exit"],
  },
  {
    sourceId: "ura-mp2019-rail-station-amendment",
    independenceGroup: "ura-plan",
    anchorRank: 20,
    admissionStatus: "admitted",
    kinds: ["mrt_station"],
  },
  {
    sourceId: "nea-hawker-centres-geojson",
    independenceGroup: "nea",
    anchorRank: 10,
    admissionStatus: "admitted",
    kinds: ["hawker_centre"],
  },
  {
    sourceId: "moe-general-information-of-schools",
    independenceGroup: "moe",
    anchorRank: 10,
    admissionStatus: "admitted",
    kinds: ["school"],
  },
  {
    sourceId: "nparks-parks-points",
    independenceGroup: "nparks",
    anchorRank: 10,
    admissionStatus: "admitted",
    kinds: ["park"],
  },
  {
    sourceId: "second-opinion",
    independenceGroup: "second",
    anchorRank: 50,
    admissionStatus: "admitted",
    kinds: ["hawker_centre", "school"],
  },
  {
    sourceId: "third-opinion",
    independenceGroup: "third",
    anchorRank: 60,
    admissionStatus: "admitted",
    kinds: ["hawker_centre"],
  },
  {
    sourceId: "nea-second-file",
    independenceGroup: "nea",
    anchorRank: 30,
    admissionStatus: "admitted",
    kinds: ["hawker_centre"],
  },
  {
    sourceId: "overture-places",
    independenceGroup: "overture-places",
    anchorRank: 70,
    admissionStatus: "candidate",
    kinds: ["hawker_centre", "park", "school", "supermarket"],
  },
];

export const TEST_ALIAS_DICTIONARIES = {
  "lta-station-code-registry": { CC9: "PAYA LEBAR", DT18: "TELOK AYER" },
} as const;

export const TEST_RULE_SET: PoiRuleSet = buildRuleSet({
  sources: TEST_SOURCES,
  aliasDictionaries: TEST_ALIAS_DICTIONARIES,
});

export const LTA = "lta-mrt-exit-geojson";
export const URA = "ura-mp2019-rail-station-amendment";
export const NEA = "nea-hawker-centres-geojson";
export const MOE = "moe-general-information-of-schools";
export const NPARKS = "nparks-parks-points";
export const SECOND = "second-opinion";
export const THIRD = "third-opinion";

export function endpoint(sourceId: string, kind: PoiKind, recordKey: string): PairEndpoint {
  return { recordId: recordId(sourceId, kind, recordKey), sourceId };
}

const NO_EVIDENCE: PairFeatures = {
  kind: "hawker_centre",
  key: "NA",
  name: "DIFF",
  geo: "NA",
  life: "OK",
  code: "NONE",
  registerNameUnique: false,
};

export function features(overrides: Partial<PairFeatures>): PairFeatures {
  return { ...NO_EVIDENCE, ...overrides };
}

const NO_CONTEXT: PairContext = { taken: false, multi: false, mutual: false, onlyCandidate: false };

export function context(overrides: Partial<PairContext>): PairContext {
  return { ...NO_CONTEXT, ...overrides };
}

/** A rule set whose cross-source table is rewritten: the way the tests build broken deciders. */
export function withCrossRules(
  change: (rules: readonly PoiRule[]) => readonly PoiRule[],
  base: PoiRuleSet = TEST_RULE_SET,
): PoiRuleSet {
  return { ...base, crossSourceRules: change(base.crossSourceRules) };
}

export function withoutRule(ruleId: string): (rules: readonly PoiRule[]) => readonly PoiRule[] {
  return (rules) => rules.filter((candidate) => candidate.id !== ruleId);
}

export function swapRules(
  first: string,
  second: string,
): (rules: readonly PoiRule[]) => readonly PoiRule[] {
  return (rules) => {
    const from = rules.findIndex((candidate) => candidate.id === first);
    const to = rules.findIndex((candidate) => candidate.id === second);
    if (from < 0 || to < 0) throw new Error(`swapRules: ${first} or ${second} is not in the table`);
    const swapped = [...rules];
    [swapped[from], swapped[to]] = [swapped[to], swapped[from]];
    return swapped;
  };
}

/** Mulberry32: a small seeded generator, so that every shuffle of a property test can be replayed. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

/** Fisher-Yates with the given generator; the input is not changed. */
export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

/** Every ordering of a short list. */
export function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}
