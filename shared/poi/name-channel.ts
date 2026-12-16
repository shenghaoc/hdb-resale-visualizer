import { POI_LEXICON, type PoiLexicon } from "./lexicon";
import type { NamePart, NormalizedName } from "./normalize";

/**
 * The name channel of a candidate pair (design section 7; R6.3, R6.5). It compares exact, rule-defined forms only.
 * Trigram similarity is a candidate filter and a stored feature in SQL and is not an input here: no similarity
 * threshold separates Zhenghua from Zhonghua.
 */
export const NAME_CHANNELS = [
  "EXACT",
  "ALIAS",
  "NEAR_SPELL",
  "NEAR_EXT",
  "NEAR_SUBTYPE",
  "DIFF",
  "NA",
] as const;

export type NameChannel = (typeof NAME_CHANNELS)[number];

type PartChannel = Exclude<NameChannel, "ALIAS" | "NA">;

const HAS_DIGIT = /[0-9]/;

/** Optimal string alignment distance: insert, delete, substitute and transpose adjacent characters. */
function editDistance(a: string, b: string): number {
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, column) => column);
  for (let row = 1; row <= a.length; row++) {
    const current = [row];
    for (let column = 1; column <= b.length; column++) {
      const cost = a[row - 1] === b[column - 1] ? 0 : 1;
      let best = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + cost,
      );
      const transposed =
        row > 1 && column > 1 && a[row - 1] === b[column - 2] && a[row - 2] === b[column - 1];
      if (transposed) best = Math.min(best, beforePrevious[column - 2] + 1);
      current.push(best);
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[b.length];
}

function sameSubtypes(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((subtype, index) => subtype === b[index]);
}

/** One token differs, and only by a small edit of a word long enough to carry a spelling. */
function isNearSpelling(a: readonly string[], b: readonly string[], lexicon: PoiLexicon): boolean {
  if (a.length !== b.length) return false;
  const differing = a.flatMap((token, index) => (token === b[index] ? [] : [index]));
  if (differing.length !== 1) return false;
  const left = a[differing[0]];
  const right = b[differing[0]];
  const { maxEditDistance, minTokenLength } = lexicon.nearSpell;
  return (
    left.length >= minTokenLength &&
    right.length >= minTokenLength &&
    !HAS_DIGIT.test(left) &&
    !HAS_DIGIT.test(right) &&
    editDistance(left, right) <= maxEditDistance
  );
}

/** The shorter core is the longer one with a few tokens left out, in the same order. */
function isExtension(a: readonly string[], b: readonly string[], lexicon: PoiLexicon): boolean {
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  const extra = longer.length - shorter.length;
  if (shorter.length === 0 || extra === 0 || extra > lexicon.nearExtension.maxExtraTokens) {
    return false;
  }
  let matched = 0;
  for (const token of longer) if (token === shorter[matched]) matched += 1;
  return matched === shorter.length;
}

function comparePart(
  a: NamePart,
  b: NamePart,
  subtypeMismatchIsDifferent: boolean,
  lexicon: PoiLexicon,
): PartChannel {
  const sameCore = a.coreKey === b.coreKey;
  const sameSubtype = sameSubtypes(a.subtypes, b.subtypes);
  const oneSideHasNoSubtype = a.subtypes.length === 0 || b.subtypes.length === 0;

  if (subtypeMismatchIsDifferent) {
    // The subtype is part of the identity: only an equal subtype is the same name, and a missing one is a doubt.
    if (!sameSubtype) return sameCore && oneSideHasNoSubtype ? "NEAR_SUBTYPE" : "DIFF";
  } else if (!sameSubtype && !oneSideHasNoSubtype) {
    return sameCore ? "NEAR_SUBTYPE" : "DIFF";
  }

  if (sameCore) return "EXACT";
  if (isNearSpelling(a.core, b.core, lexicon)) return "NEAR_SPELL";
  if (isExtension(a.core, b.core, lexicon)) return "NEAR_EXT";
  return "DIFF";
}

function primaryPart(name: NormalizedName): NamePart | null {
  if (name.labelKind !== "name" || name.nameNorm === null || name.coreKey === null) return null;
  return {
    nameNorm: name.nameNorm,
    core: name.core,
    coreKey: name.coreKey,
    subtypes: name.subtypes,
  };
}

export function nameChannel(
  a: NormalizedName,
  b: NormalizedName,
  lexicon: PoiLexicon = POI_LEXICON,
): NameChannel {
  if (a.lexiconVersion !== lexicon.version || b.lexiconVersion !== lexicon.version) {
    throw new Error(
      "nameChannel: both names must be normalised with the lexicon that compares them",
    );
  }
  const primaryA = primaryPart(a);
  const primaryB = primaryPart(b);
  const hasNameA = primaryA !== null || a.aliases.length > 0;
  const hasNameB = primaryB !== null || b.aliases.length > 0;
  if (!hasNameA || !hasNameB) return "NA";

  const subtypeMismatchIsDifferent =
    lexicon.kinds[a.kind].subtypeMismatch === "DIFF" ||
    lexicon.kinds[b.kind].subtypeMismatch === "DIFF";
  const compare = (left: NamePart, right: NamePart) =>
    comparePart(left, right, subtypeMismatchIsDifferent, lexicon);

  const primaries = primaryA !== null && primaryB !== null ? compare(primaryA, primaryB) : "DIFF";
  if (primaries === "EXACT") return "EXACT";

  // An alias gives the ALIAS channel and nothing else (R6.5): a near match of an alias is no evidence.
  const aliasMatches =
    a.aliases.some(
      (alias) =>
        (primaryB !== null && compare(alias, primaryB) === "EXACT") ||
        b.aliases.some((other) => compare(alias, other) === "EXACT"),
    ) || b.aliases.some((alias) => primaryA !== null && compare(alias, primaryA) === "EXACT");
  return aliasMatches ? "ALIAS" : primaries;
}
