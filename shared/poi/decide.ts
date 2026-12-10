import { canonicalJson, compareBytes } from "./canonical";
import { POI_CANDIDATE_GROUP_CAP, POI_CANDIDATE_RADII, type PoiCandidateRadius } from "./constants";
import type { PoiKind } from "./kinds";
import { POI_LEXICON, type PoiLexicon } from "./lexicon";
import type { NameChannel } from "./name-channel";
import { sha256Hex } from "./sha256";

/**
 * The decision engine of the POI source integration (design section 8; R7.1 to R7.5). Pair features come in, one
 * class and the rule that gave it come out. Nothing here reads a database, a clock or a coordinate: SQL computes the
 * features and this module decides.
 *
 * Every table the engine reads (rules, bands, radii, registry) is a field of one `PoiRuleSet` document, and
 * `rule_set_version` is the SHA-256 of that document's canonical JSON. The rule tables are data, evaluated by one
 * generic first-match evaluator, so the document that is hashed is the document that decides.
 */

export const PAIR_CLASSES = ["verified", "rule-supported", "ambiguous", "rejected"] as const;
/** The class of a candidate pair. `unmatched` is an observation-level class and belongs to an entity. */
export type PairClass = (typeof PAIR_CLASSES)[number];
/** `collapse` is the intra-source union of design section 8. It is an edge, not a resolution class. */
export type PairDecisionClass = PairClass | "collapse";

export const KEY_FEATURES = ["EQ", "CONFLICT", "NA"] as const;
export type KeyFeature = (typeof KEY_FEATURES)[number];

export const GEO_BANDS = ["T1", "T2", "FAR", "BEYOND", "NA"] as const;
export type GeoBand = (typeof GEO_BANDS)[number];

export const LIFE_FEATURES = ["OK", "CONFLICT"] as const;
export type LifeFeature = (typeof LIFE_FEATURES)[number];

/**
 * How a station-code label is tied to the other record. `OWN`: the label equals the other record's own station
 * code, which is also `key = EQ`. `REGISTRY`: an alias dictionary maps the code to the other record's name; that is
 * a third party's assertion, so it is not a key.
 */
export const CODE_LINKS = ["NONE", "OWN", "REGISTRY"] as const;
export type CodeLink = (typeof CODE_LINKS)[number];

export const LIFECYCLES = [
  "operational",
  "planned",
  "under_construction",
  "interim",
  "unknown",
] as const;
export type Lifecycle = (typeof LIFECYCLES)[number];

/** Best first: an entity takes its position from the member with the best method (design section 2). */
export const POSITION_METHODS = [
  "source-point",
  "source-polygon",
  "derived-centroid",
  "geocoded-cache",
  "none",
] as const;
export type PositionMethod = (typeof POSITION_METHODS)[number];

export type PairFeatures = {
  readonly kind: PoiKind;
  readonly key: KeyFeature;
  readonly name: NameChannel;
  readonly geo: GeoBand;
  readonly life: LifeFeature;
  readonly code: CodeLink;
  /** School register only: the name occurs once in each of the two sources. */
  readonly registerNameUnique: boolean;
};

/** What the tier algorithm knows about a pair beyond its own features. */
export type PairContext = {
  /** An endpoint already has a verified or rule-supported partner in the other source, from an earlier tier. */
  readonly taken: boolean;
  /** An endpoint has two or more equally strong best candidates in this tier, and this pair is one of them. */
  readonly multi: boolean;
  /** Each endpoint's single best candidate in this tier is the other endpoint. */
  readonly mutual: boolean;
  /** Neither endpoint has another candidate in the other's source that is not rejected. */
  readonly onlyCandidate: boolean;
};

export const FOOTPRINT_BANDS = ["WITHIN", "BEYOND", "NA"] as const;
export type FootprintBand = (typeof FOOTPRINT_BANDS)[number];

export const IDENTITY_KEY_FEATURES = ["EQ", "DIFF", "NA"] as const;
export type IdentityKeyFeature = (typeof IDENTITY_KEY_FEATURES)[number];

/** Features of two records of one source. */
export type IntraSourceFeatures = {
  readonly kind: PoiKind;
  /** The source's identity key (station label and exit code, postal code), not its record key. */
  readonly identityKey: IdentityKeyFeature;
  readonly geo: GeoBand;
  readonly bothOutlines: boolean;
  readonly name: NameChannel;
  readonly sameSubtype: boolean;
  /** Distance between the two footprints against the collapse limit. */
  readonly footprint: FootprintBand;
  /** `REGISTRY`: a code label and a name label that an alias dictionary row equates. */
  readonly code: Exclude<CodeLink, "OWN">;
};

export type RuleFact = string | boolean;
/** Every named fact must have one of the listed values. An empty condition always holds. */
export type RuleCondition = { readonly [fact: string]: readonly RuleFact[] };

export type PoiRule = {
  readonly id: string;
  readonly class: PairDecisionClass;
  readonly when: RuleCondition;
  /** When not empty, at least one of these must hold as well. */
  readonly anyOf: readonly RuleCondition[];
  /** Quality flags the rule sets on the pair; they seed entity caveats. */
  readonly flags: readonly string[];
};

const NEAR = ["NEAR_SPELL", "NEAR_EXT", "NEAR_SUBTYPE"] as const;
const NAMED = ["EXACT", "ALIAS"] as const;
const UNNAMED = ["DIFF", "NA"] as const;
const CLOSE = ["T1", "T2"] as const;
const DISTANT = ["FAR", "BEYOND"] as const;
const MUTUAL = [true] as const;

function rule(
  id: string,
  outcome: PairDecisionClass,
  when: RuleCondition,
  anyOf: readonly RuleCondition[] = [],
  flags: readonly string[] = [],
): PoiRule {
  return { id, class: outcome, when, anyOf, flags };
}

/** The rule table of design section 8, in first-match order. The last rule matches everything (R7.1). */
export const CROSS_SOURCE_RULES: readonly PoiRule[] = [
  rule("R-REJ-LIFECYCLE", "rejected", { life: ["CONFLICT"] }),
  rule("R-REJ-KEY-CONFLICT", "rejected", { key: ["CONFLICT"], name: [...NEAR, ...UNNAMED] }),
  rule("R-REJ-NAME-FAR", "rejected", { name: UNNAMED, geo: DISTANT }),
  rule("R-REJ-DOMINATED", "rejected", {
    taken: [true],
    name: ["ALIAS", "NEAR_SPELL", "NEAR_SUBTYPE", "DIFF"],
  }),
  rule("R-AMB-MULTI", "ambiguous", { multi: [true] }),
  rule("R-AMB-EXTENSION", "ambiguous", { name: ["NEAR_EXT"], taken: [true] }),
  rule("R-AMB-CHANNEL-CONFLICT", "ambiguous", { name: NAMED }, [
    { geo: DISTANT },
    { key: ["CONFLICT"] },
  ]),
  rule("R-VER-KEY-NAME", "verified", {
    mutual: MUTUAL,
    key: ["EQ"],
    name: NAMED,
    geo: [...CLOSE, "NA"],
  }),
  rule("R-VER-KEY-CODE", "verified", { mutual: MUTUAL, code: ["OWN"], key: ["EQ"], geo: CLOSE }),
  rule("R-VER-NAME-GEO", "verified", { mutual: MUTUAL, key: ["NA"], name: ["EXACT"], geo: ["T1"] }),
  rule("R-RS-REGISTRY-CODE", "rule-supported", {
    mutual: MUTUAL,
    code: ["REGISTRY"],
    geo: CLOSE,
  }),
  rule("R-RS-ALIAS-GEO", "rule-supported", {
    mutual: MUTUAL,
    name: ["ALIAS"],
    key: ["NA"],
    geo: CLOSE,
  }),
  rule("R-RS-EXACT-WIDE", "rule-supported", {
    mutual: MUTUAL,
    name: ["EXACT"],
    key: ["NA"],
    geo: ["T2"],
  }),
  rule("R-RS-NEAR-GEO", "rule-supported", {
    mutual: MUTUAL,
    name: NEAR,
    geo: CLOSE,
    key: ["EQ", "NA"],
  }),
  rule("R-RS-KEY-NEAR", "rule-supported", { mutual: MUTUAL, key: ["EQ"], name: NEAR }),
  rule("R-RS-REGISTER-EXACT", "rule-supported", {
    kind: ["school"],
    mutual: MUTUAL,
    name: ["EXACT"],
    key: ["NA"],
    geo: ["NA"],
    registerNameUnique: [true],
  }),
  rule("R-RS-SPATIAL-ONLY", "rule-supported", {
    kind: ["mrt_station", "mrt_exit"],
    mutual: MUTUAL,
    name: ["NA"],
    geo: ["T1"],
    onlyCandidate: [true],
  }),
  rule("R-AMB-GEO-ONLY", "ambiguous", { name: UNNAMED, geo: CLOSE }),
  rule("R-AMB-INSUFFICIENT", "ambiguous", { name: [...NAMED, ...NEAR], key: ["NA"], geo: ["NA"] }),
  rule("R-AMB-KEY-ONLY", "ambiguous", { key: ["EQ"], name: UNNAMED, geo: ["NA"] }),
  rule("R-REJ-NO-EVIDENCE", "rejected", { key: ["NA"], name: UNNAMED, geo: ["NA"] }),
  rule("R-AMB-FALLTHROUGH", "ambiguous", {}),
];

/** Flag of an intra-source key collision; it becomes the entity caveat of the same name. */
export const KEY_COLLISION_FLAG = "KEY_COLLISION";

/**
 * The intra-source policy of design section 8: two records of one source never merge, except through the two
 * collapse forms. The last rule matches everything, so two records of one source are distinct by default.
 */
export const INTRA_SOURCE_RULES: readonly PoiRule[] = [
  rule("R-COLLAPSE-FOOTPRINT", "collapse", {
    bothOutlines: [true],
    name: ["EXACT"],
    sameSubtype: [true],
    footprint: ["WITHIN"],
  }),
  rule("R-COLLAPSE-REGISTRY", "collapse", { code: ["REGISTRY"], geo: CLOSE }),
  rule(
    "R-AMB-INTRA-COLLISION",
    "ambiguous",
    { identityKey: ["EQ"], geo: [...CLOSE, "FAR", "NA"] },
    [],
    [KEY_COLLISION_FLAG],
  ),
  rule("R-REJ-INTRA-FAR", "rejected", { identityKey: ["EQ"], geo: ["BEYOND"] }),
  rule("R-REJ-INTRA-DISTINCT-KEY", "rejected", {}),
];

/** Rules that are not pair rules: the observation-level class and the refused entity edge. */
export const ENTITY_RULES = {
  unmatched: "R-UNM-NO-CANDIDATE",
  clusterConflict: "R-AMB-CLUSTER-CONFLICT",
} as const;

export type PoiBand = { readonly t1Metres: number; readonly t2Metres: number };

/** The outer limit `rb` of each band is the candidate radius of the same kind and form (`constants.ts`). */
export type PoiKindBands = { readonly point: PoiBand; readonly outline: PoiBand | null };

/**
 * Band limits in SVY21 metres (design section 8). Placeholders chosen from point precision and footprint sizes,
 * never fitted to unapproved labels (R7.5).
 */
export const POI_BANDS: Readonly<Record<PoiKind, PoiKindBands>> = {
  mrt_station: {
    point: { t1Metres: 150, t2Metres: 300 },
    outline: { t1Metres: 50, t2Metres: 150 },
  },
  mrt_exit: { point: { t1Metres: 15, t2Metres: 40 }, outline: null },
  school: { point: { t1Metres: 100, t2Metres: 250 }, outline: null },
  supermarket: { point: { t1Metres: 75, t2Metres: 200 }, outline: null },
  hawker_centre: { point: { t1Metres: 60, t2Metres: 150 }, outline: null },
  park: { point: { t1Metres: 150, t2Metres: 500 }, outline: { t1Metres: 0, t2Metres: 100 } },
};

/** Outlines of one source collapse only within this distance (`R-COLLAPSE-FOOTPRINT`). */
export const FOOTPRINT_COLLAPSE_METRES = 150;

export const ADMISSION_STATUSES = ["candidate", "admitted", "suspended", "rejected"] as const;
export type AdmissionStatus = (typeof ADMISSION_STATUSES)[number];

/** The part of a `poi_source` row that can change a resolution output (design section 2). */
export type PoiSourceRegistryEntry = {
  readonly sourceId: string;
  /** Sources in one group never corroborate each other (R1.2). */
  readonly independenceGroup: string;
  /** Lower wins when an entity picks its anchor (R8.2). */
  readonly anchorRank: number;
  readonly admissionStatus: AdmissionStatus;
  /** The kinds the source covers; it decides `single-source-by-design` (R7.6). */
  readonly kinds: readonly PoiKind[];
};

/** Reviewed alias dictionaries by id, each a map from an alias (a station code) to the name it stands for. */
export type PoiAliasDictionaries = {
  readonly [dictionaryId: string]: { readonly [alias: string]: string };
};

/**
 * Bump when the tier algorithm or the entity construction changes in a way no table records, so that a change of
 * code also changes `rule_set_version`.
 */
export const POI_RULE_SET_SCHEMA = 1;

/** The one canonical document behind `rule_set_version` (R7.5). */
export type PoiRuleSet = {
  readonly schema: number;
  readonly crossSourceRules: readonly PoiRule[];
  readonly intraSourceRules: readonly PoiRule[];
  readonly entityRules: { readonly unmatched: string; readonly clusterConflict: string };
  readonly bands: Readonly<Record<PoiKind, PoiKindBands>>;
  readonly footprintCollapseMetres: number;
  readonly candidates: {
    readonly radii: Readonly<Record<PoiKind, PoiCandidateRadius>>;
    readonly groupCap: number;
  };
  readonly lifecycle: {
    /** Lifecycles that conflict with `operational`; `unknown` is compatible with everything. */
    readonly conflictsWithOperational: readonly Lifecycle[];
    /** Kinds whose differing subtypes are a different place (MRT against LRT, park against playground). */
    readonly subtypeConflictKinds: readonly PoiKind[];
  };
  readonly positionMethodRank: readonly PositionMethod[];
  /** The lexicon the observations were normalised with. */
  readonly lexicon: PoiLexicon;
  readonly aliasDictionaries: PoiAliasDictionaries;
  /** Sorted by `sourceId` in byte order. */
  readonly sources: readonly PoiSourceRegistryEntry[];
};

export type PoiRuleSetInputs = {
  readonly sources: readonly PoiSourceRegistryEntry[];
  readonly aliasDictionaries: PoiAliasDictionaries;
};

/** A deep copy of a JSON value that is frozen at every level. */
function frozenCopy<T>(value: T): T;
function frozenCopy(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map((item) => frozenCopy(item)));
  if (typeof value === "object" && value !== null) {
    return Object.freeze(
      Object.fromEntries(Object.entries(value).map(([key, item]) => [key, frozenCopy(item)])),
    );
  }
  return value;
}

/** The rule sets `buildRuleSet` made. Only these are immutable, so only their version is remembered. */
const builtRuleSets = new WeakSet<PoiRuleSet>();

/**
 * The rule set for a registry and its alias dictionaries, with the tables and thresholds of this module. The result
 * is a frozen snapshot: it shares nothing with the inputs or with this module's tables, and a write to it throws.
 */
export function buildRuleSet(inputs: PoiRuleSetInputs): PoiRuleSet {
  const sources = inputs.sources
    .map((source) => ({ ...source, kinds: [...source.kinds].sort(compareBytes) }))
    .sort((a, b) => compareBytes(a.sourceId, b.sourceId));
  for (const [index, source] of sources.entries()) {
    if (index > 0 && sources[index - 1].sourceId === source.sourceId) {
      throw new Error(`buildRuleSet: source "${source.sourceId}" is listed twice`);
    }
  }
  const ruleSet = frozenCopy<PoiRuleSet>({
    schema: POI_RULE_SET_SCHEMA,
    crossSourceRules: CROSS_SOURCE_RULES,
    intraSourceRules: INTRA_SOURCE_RULES,
    entityRules: ENTITY_RULES,
    bands: POI_BANDS,
    footprintCollapseMetres: FOOTPRINT_COLLAPSE_METRES,
    candidates: { radii: POI_CANDIDATE_RADII, groupCap: POI_CANDIDATE_GROUP_CAP },
    lifecycle: {
      conflictsWithOperational: ["planned", "under_construction", "interim"],
      subtypeConflictKinds: ["mrt_station", "park"],
    },
    positionMethodRank: POSITION_METHODS,
    lexicon: POI_LEXICON,
    aliasDictionaries: inputs.aliasDictionaries,
    sources,
  });
  builtRuleSets.add(ruleSet);
  return ruleSet;
}

const versionOfRuleSet = new WeakMap<PoiRuleSet, string>();

/**
 * `rule_set_version`: the SHA-256 of the whole document, so a change to any input changes it (R7.5). The hash of a
 * frozen snapshot from `buildRuleSet` is computed once; any other object is hashed on every call, because it can
 * change between calls.
 */
export function ruleSetVersion(ruleSet: PoiRuleSet): string {
  const known = versionOfRuleSet.get(ruleSet);
  if (known !== undefined) return known;
  const version = sha256Hex(canonicalJson(ruleSet));
  if (builtRuleSets.has(ruleSet)) versionOfRuleSet.set(ruleSet, version);
  return version;
}

// ── Features ────────────────────────────────────────────────────────────────────────────────────────────────────

export type GeometryForm = "point" | "outline";

/**
 * Maps an SVY21 distance in metres to the kind's band. `outline` is the distance from a point to a footprint
 * (0 inside it). Null means that a side has no geometry.
 */
export function geoBand(
  ruleSet: PoiRuleSet,
  kind: PoiKind,
  form: GeometryForm,
  distanceMetres: number | null,
): GeoBand {
  // The form is checked first: a kind without an outline band has no outline feature, also when a side has no
  // geometry.
  const band = form === "point" ? ruleSet.bands[kind].point : ruleSet.bands[kind].outline;
  const radius = ruleSet.candidates.radii[kind];
  const outerMetres = form === "point" ? radius.pointMetres : radius.outlineMetres;
  if (band === null || outerMetres === null) {
    throw new Error(`geoBand: kind ${kind} has no ${form} band`);
  }
  if (distanceMetres === null) return "NA";
  if (!Number.isFinite(distanceMetres) || distanceMetres < 0) {
    throw new Error("geoBand: a distance must be a finite, non-negative number of metres");
  }
  if (distanceMetres <= band.t1Metres) return "T1";
  if (distanceMetres <= band.t2Metres) return "T2";
  return distanceMetres <= outerMetres ? "FAR" : "BEYOND";
}

/** The distance between two footprints of one source against the collapse limit. */
export function footprintBand(ruleSet: PoiRuleSet, distanceMetres: number | null): FootprintBand {
  if (distanceMetres === null) return "NA";
  if (!Number.isFinite(distanceMetres) || distanceMetres < 0) {
    throw new Error("footprintBand: a distance must be a finite, non-negative number of metres");
  }
  return distanceMetres <= ruleSet.footprintCollapseMetres ? "WITHIN" : "BEYOND";
}

/** Two identity keys (zero-padded postal codes, station codes): equal, different, or missing on a side. */
export function keyFeature(a: string | null, b: string | null): KeyFeature {
  if (a === null || b === null) return "NA";
  return a === b ? "EQ" : "CONFLICT";
}

export type LifeInput = { readonly lifecycle: Lifecycle; readonly subtypes: readonly string[] };

export function lifeFeature(
  ruleSet: PoiRuleSet,
  kind: PoiKind,
  a: LifeInput,
  b: LifeInput,
): LifeFeature {
  const { conflictsWithOperational, subtypeConflictKinds } = ruleSet.lifecycle;
  const lifecycleConflict =
    (a.lifecycle === "operational" && conflictsWithOperational.includes(b.lifecycle)) ||
    (b.lifecycle === "operational" && conflictsWithOperational.includes(a.lifecycle));
  const left = [...a.subtypes].sort(compareBytes);
  const right = [...b.subtypes].sort(compareBytes);
  const subtypeConflict =
    subtypeConflictKinds.includes(kind) &&
    left.length > 0 &&
    right.length > 0 &&
    (left.length !== right.length || left.some((subtype, index) => subtype !== right[index]));
  return lifecycleConflict || subtypeConflict ? "CONFLICT" : "OK";
}

// ── First-match evaluation ──────────────────────────────────────────────────────────────────────────────────────

type Facts = { readonly [fact: string]: RuleFact };

function holds(condition: RuleCondition, facts: Facts): boolean {
  return Object.entries(condition).every(([fact, allowed]) => {
    if (!Object.hasOwn(facts, fact)) {
      throw new Error(`a rule condition names the unknown fact "${fact}"`);
    }
    return allowed.includes(facts[fact]);
  });
}

function firstMatch(rules: readonly PoiRule[], facts: Facts): PoiRule {
  const matched = rules.find(
    (candidate) =>
      holds(candidate.when, facts) &&
      (candidate.anyOf.length === 0 || candidate.anyOf.some((option) => holds(option, facts))),
  );
  if (matched === undefined) {
    throw new Error("no rule matched: the rule table is not total");
  }
  return matched;
}

export type PairRuling = { readonly ruleId: string; readonly class: PairClass };

/** The first rule of the cross-source table that matches a pair in its context. */
export function decidePair(
  features: PairFeatures,
  context: PairContext,
  ruleSet: PoiRuleSet,
): PairRuling {
  if (context.mutual && (context.taken || context.multi)) {
    throw new Error("decidePair: a mutual pair has no taken endpoint and no equal competitor");
  }
  const matched = firstMatch(ruleSet.crossSourceRules, { ...features, ...context });
  if (matched.class === "collapse") {
    throw new Error(
      `decidePair: ${matched.id} is a collapse, which only an intra-source rule gives`,
    );
  }
  return { ruleId: matched.id, class: matched.class };
}

// ── Tiers and exclusivity ───────────────────────────────────────────────────────────────────────────────────────

export type PairEndpoint = { readonly recordId: string; readonly sourceId: string };

export type CandidatePair = {
  readonly a: PairEndpoint;
  readonly b: PairEndpoint;
  readonly features: PairFeatures;
};

export type IntraSourcePair = {
  readonly a: PairEndpoint;
  readonly b: PairEndpoint;
  readonly features: IntraSourceFeatures;
};

/** One decided pair, keyed by its two record ids so that it outlives a publication (design section 9). */
export type PairDecision = {
  /** The lower record id in byte order. */
  readonly a: string;
  readonly b: string;
  readonly scope: "cross-source" | "intra-source";
  readonly class: PairDecisionClass;
  readonly ruleIds: readonly string[];
  readonly ruleSetVersion: string;
  readonly features: PairFeatures | IntraSourceFeatures;
  /** Null for an intra-source pair, which has no tier. */
  readonly context: PairContext | null;
  readonly flags: readonly string[];
};

export const TIERS = ["A", "B", "C"] as const;
export type Tier = (typeof TIERS)[number];

function isNear(name: NameChannel): boolean {
  return name === "NEAR_SPELL" || name === "NEAR_EXT" || name === "NEAR_SUBTYPE";
}

/** Tier A: a key or an exact or alias name. Tier B: a near name. Tier C: geometry or a registry only. */
export function tierOf(features: PairFeatures): Tier {
  if (features.key === "EQ" || features.name === "EXACT" || features.name === "ALIAS") return "A";
  return isNear(features.name) ? "B" : "C";
}

const NAME_STRENGTH_EXACT = 0;
const NAME_STRENGTH_ALIAS = 1;
const NAME_STRENGTH_KEY_ONLY = 2;
const NAME_STRENGTH_NEAR = 3;
const NAME_STRENGTH_REGISTRY = 4;
const NAME_STRENGTH_GEOMETRY = 5;
const GEO_STRENGTHS = 3;

function nameStrength(features: PairFeatures): number {
  if (features.name === "EXACT") return NAME_STRENGTH_EXACT;
  if (features.name === "ALIAS") return NAME_STRENGTH_ALIAS;
  if (features.key === "EQ") return NAME_STRENGTH_KEY_ONLY;
  if (isNear(features.name)) return NAME_STRENGTH_NEAR;
  return features.code === "REGISTRY" ? NAME_STRENGTH_REGISTRY : NAME_STRENGTH_GEOMETRY;
}

/**
 * Lower is stronger: the name evidence first, then the distance band. The distance inside a band does not count,
 * so two candidates in one band are equally strong and neither wins.
 */
function strengthOf(features: PairFeatures): number {
  const geoStrength = features.geo === "T1" ? 0 : features.geo === "T2" ? 1 : 2;
  return nameStrength(features) * GEO_STRENGTHS + geoStrength;
}

/** A pair can be a best candidate only at a distance its tier accepts. */
function hasPositiveGeometry(features: PairFeatures, tier: Tier): boolean {
  if (tier !== "C") return features.geo === "T1" || features.geo === "T2" || features.geo === "NA";
  if (features.code === "REGISTRY") return features.geo === "T1" || features.geo === "T2";
  return features.geo === "T1";
}

const FIELD_SEPARATOR = "\u001f";
const NEUTRAL_CONTEXT: PairContext = {
  taken: false,
  multi: false,
  mutual: false,
  onlyCandidate: false,
};

type Item = {
  readonly a: PairEndpoint;
  readonly b: PairEndpoint;
  readonly features: PairFeatures;
  readonly tier: Tier;
  /** `a` against `b`'s source, and `b` against `a`'s source: the two slots this pair competes for. */
  readonly sides: readonly [string, string];
};

/** The registry entry of a pair's source, which must be admitted and must cover the kind the pair is decided as. */
function admittedSource(
  ruleSet: PoiRuleSet,
  sourceId: string,
  kind: PoiKind,
): PoiSourceRegistryEntry {
  const source = ruleSet.sources.find((entry) => entry.sourceId === sourceId);
  if (source === undefined) throw new Error(`source "${sourceId}" is not in the registry`);
  if (source.admissionStatus !== "admitted") {
    throw new Error(`source "${sourceId}" is not admitted, so nothing of it may be resolved`);
  }
  if (!source.kinds.includes(kind)) {
    throw new Error(`source "${sourceId}" does not cover kind ${kind}`);
  }
  return source;
}

function orderEndpoints(a: PairEndpoint, b: PairEndpoint): [PairEndpoint, PairEndpoint] {
  if (a.recordId === b.recordId) throw new Error(`a pair needs two records, got ${a.recordId}`);
  return compareBytes(a.recordId, b.recordId) < 0 ? [a, b] : [b, a];
}

function comparePairs(
  left: { readonly a: string; readonly b: string },
  right: { readonly a: string; readonly b: string },
): number {
  return compareBytes(left.a, right.a) || compareBytes(left.b, right.b);
}

/**
 * Decides every candidate pair of two different sources (design section 8). The result is a function of the set of
 * pairs: it has one decision per pair, sorted by record ids, whatever the input order.
 *
 * Both sources must be admitted, cover the kind of the pair's features and be in different independence groups
 * (R7.2); anything else is an error, because a pair that cannot corroborate has no class in the rule table. The caller leaves out observations of quarantined
 * publications.
 */
export function decideCrossSourcePairs(
  pairs: readonly CandidatePair[],
  ruleSet: PoiRuleSet,
): PairDecision[] {
  const version = ruleSetVersion(ruleSet);
  const items: Item[] = pairs.map((pair) => {
    const [a, b] = orderEndpoints(pair.a, pair.b);
    const sourceA = admittedSource(ruleSet, a.sourceId, pair.features.kind);
    const sourceB = admittedSource(ruleSet, b.sourceId, pair.features.kind);
    if (sourceA.sourceId === sourceB.sourceId) {
      throw new Error(
        `${a.recordId} and ${b.recordId} are of one source: use decideIntraSourcePair`,
      );
    }
    if (sourceA.independenceGroup === sourceB.independenceGroup) {
      throw new Error(
        `${a.recordId} and ${b.recordId} are of one independence group and cannot corroborate (R7.2)`,
      );
    }
    return {
      a,
      b,
      features: pair.features,
      tier: tierOf(pair.features),
      sides: [
        `${a.recordId}${FIELD_SEPARATOR}${b.sourceId}`,
        `${b.recordId}${FIELD_SEPARATOR}${a.sourceId}`,
      ],
    };
  });
  items.sort((left, right) =>
    comparePairs(
      { a: left.a.recordId, b: left.b.recordId },
      { a: right.a.recordId, b: right.b.recordId },
    ),
  );
  for (const [index, item] of items.entries()) {
    const previous = items[index - 1];
    if (
      previous !== undefined &&
      previous.a.recordId === item.a.recordId &&
      previous.b.recordId === item.b.recordId
    ) {
      throw new Error(`the pair ${item.a.recordId}, ${item.b.recordId} is listed twice`);
    }
  }

  const taken = new Set<string>();
  const rulings = new Map<Item, { ruling: PairRuling; context: PairContext }>();
  const isTaken = (item: Item) => item.sides.some((side) => taken.has(side));
  const preliminary = (item: Item) => {
    const context = { ...NEUTRAL_CONTEXT, taken: isTaken(item) };
    return { ruling: decidePair(item.features, context, ruleSet), context };
  };

  for (const tier of TIERS) {
    // Pairs that are settled without a contest: rejected, an endpoint already taken, or too far for the tier.
    const open: Item[] = [];
    for (const item of items) {
      if (item.tier !== tier) continue;
      const settled = preliminary(item);
      const contested =
        settled.ruling.class !== "rejected" &&
        !settled.context.taken &&
        hasPositiveGeometry(item.features, tier);
      if (contested) open.push(item);
      else rulings.set(item, settled);
    }

    // Candidates that are not rejected, of every tier, per slot: the count behind "the only candidate".
    const live = new Map<string, number>();
    for (const item of items) {
      const ruling = (rulings.get(item) ?? preliminary(item)).ruling;
      if (ruling.class === "rejected") continue;
      for (const side of item.sides) live.set(side, (live.get(side) ?? 0) + 1);
    }

    // The best strength per slot, and how many open pairs share it.
    const best = new Map<string, { strength: number; count: number }>();
    for (const item of open) {
      const strength = strengthOf(item.features);
      for (const side of item.sides) {
        const current = best.get(side);
        if (current === undefined || strength < current.strength) {
          best.set(side, { strength, count: 1 });
        } else if (strength === current.strength) {
          current.count += 1;
        }
      }
    }

    const matched: Item[] = [];
    for (const item of open) {
      const strength = strengthOf(item.features);
      const tops = item.sides.map((side) => {
        const slot = best.get(side);
        return slot !== undefined && slot.strength === strength ? slot.count : 0;
      });
      const multi = tops.some((count) => count > 1);
      const context: PairContext = {
        taken: false,
        multi,
        mutual: !multi && tops.every((count) => count === 1),
        onlyCandidate: item.sides.every((side) => live.get(side) === 1),
      };
      const ruling = decidePair(item.features, context, ruleSet);
      rulings.set(item, { ruling, context });
      const positive = ruling.class === "verified" || ruling.class === "rule-supported";
      if (context.mutual && positive) matched.push(item);
    }
    // Endpoints are taken only after the whole tier is decided, so the tier's outcome has no order.
    for (const item of matched) for (const side of item.sides) taken.add(side);
  }

  return items.map((item) => {
    const settled = rulings.get(item);
    if (settled === undefined) throw new Error("decideCrossSourcePairs: a pair was left undecided");
    return {
      a: item.a.recordId,
      b: item.b.recordId,
      scope: "cross-source",
      class: settled.ruling.class,
      ruleIds: [settled.ruling.ruleId],
      ruleSetVersion: version,
      features: item.features,
      context: settled.context,
      flags: [],
    };
  });
}

/** Decides two records of one source: a collapse, a flagged collision, or two distinct records. */
export function decideIntraSourcePair(pair: IntraSourcePair, ruleSet: PoiRuleSet): PairDecision {
  const [a, b] = orderEndpoints(pair.a, pair.b);
  const { kind } = pair.features;
  if (
    admittedSource(ruleSet, a.sourceId, kind).sourceId !==
    admittedSource(ruleSet, b.sourceId, kind).sourceId
  ) {
    throw new Error(
      `${a.recordId} and ${b.recordId} are of two sources: use decideCrossSourcePairs`,
    );
  }
  const matched = firstMatch(ruleSet.intraSourceRules, pair.features);
  if (matched.class === "verified" || matched.class === "rule-supported") {
    throw new Error(`${matched.id}: two records of one source never corroborate each other (R1.2)`);
  }
  return {
    a: a.recordId,
    b: b.recordId,
    scope: "intra-source",
    class: matched.class,
    ruleIds: [matched.id],
    ruleSetVersion: ruleSetVersion(ruleSet),
    features: pair.features,
    context: null,
    flags: matched.flags,
  };
}
