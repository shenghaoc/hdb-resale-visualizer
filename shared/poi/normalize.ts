import type { PoiKind } from "./kinds";
import { POI_LEXICON, type KindLexicon, type PoiLexicon } from "./lexicon";

/**
 * Name normalisation for POI observations (design section 7; R6.1, R6.2, R6.4, R6.5). Pure and deterministic: the
 * result depends only on the kind, the label and the lexicon, never on locale, time or earlier calls. The source
 * label itself is never rewritten; the caller stores it verbatim next to this result.
 */

/**
 * - `name`: the label has a name channel (`core` is not empty).
 * - `code`: the label is a station code. It has no name channel and is resolved only by a registry or spatial rule.
 * - `address`: the label is an address (`... Blk 270`). The address has no name channel; a parenthetical alias may.
 * - `generic`: only stop words and subtype words are left (`The Park`), so there is nothing to compare.
 * - `absent`: null, blank or a placeholder such as `<Null>`.
 */
export type LabelKind = "name" | "code" | "address" | "generic" | "absent";

/** One comparable name: the label's own name, or an alias the record supplies in parentheses. */
export type NamePart = {
  /** Folded text with abbreviations expanded; stop words and subtype words are still in it. */
  readonly nameNorm: string;
  /** Name tokens in source order, without stop words and subtype words. */
  readonly core: readonly string[];
  /** `core` joined without spaces, so `SENG KANG` equals `SENGKANG`. */
  readonly coreKey: string;
  /** Subtype features (sorted, unique). These words are moved out of `core`, never dropped. */
  readonly subtypes: readonly string[];
};

export type NormalizedName = {
  readonly lexiconVersion: number;
  readonly kind: PoiKind;
  readonly labelKind: LabelKind;
  /** Null only when the label is `absent`. */
  readonly nameNorm: string | null;
  /** Empty unless `labelKind` is `name`. */
  readonly core: readonly string[];
  /** Null unless `labelKind` is `name`. */
  readonly coreKey: string | null;
  readonly subtypes: readonly string[];
  /** Parenthetical aliases that have a core name. Used only for the `ALIAS` name channel. */
  readonly aliases: readonly NamePart[];
  /** The code of a `code` label, upper case; otherwise null. */
  readonly stationCode: string | null;
};

const COMBINING_MARKS = /\p{M}+/gu;
const APOSTROPHES = /['‘’`]/g;
const AMPERSAND = /&/g;
const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]+/u;
const PARENTHETICAL = /\(([^()]*)\)/g;
const STARTS_WITH_DIGIT = /^[0-9]/;

function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase()
    .replace(APOSTROPHES, "")
    .replace(AMPERSAND, " and ");
}

function tokenize(folded: string): string[] {
  return folded.split(NOT_LETTER_OR_DIGIT).filter((token) => token.length > 0);
}

function isAddress(tokens: readonly string[], lexicon: PoiLexicon): boolean {
  const number = new RegExp(lexicon.address.numberPattern);
  return tokens.some(
    (token, index) =>
      lexicon.address.markers.includes(token) && number.test(tokens[index + 1] ?? ""),
  );
}

function expandAbbreviations(
  tokens: readonly string[],
  kindLexicon: KindLexicon,
  lexicon: PoiLexicon,
): string[] {
  const { saint } = lexicon;
  return tokens.flatMap((token, index) => {
    if (token === saint.token) {
      const next = tokens[index + 1];
      const beforeName = next !== undefined && !STARTS_WITH_DIGIT.test(next);
      const opensName = index === 0 || saint.after.includes(tokens[index - 1]);
      return [beforeName && opensName ? saint.expansion : saint.otherwise];
    }
    if (Object.hasOwn(kindLexicon.abbreviations, token)) {
      return kindLexicon.abbreviations[token].split(" ");
    }
    if (Object.hasOwn(lexicon.abbreviations, token)) {
      return lexicon.abbreviations[token].split(" ");
    }
    return [token];
  });
}

function buildPart(
  tokens: readonly string[],
  kindLexicon: KindLexicon,
  lexicon: PoiLexicon,
): NamePart {
  const expanded = expandAbbreviations(tokens, kindLexicon, lexicon);
  const kept = expanded.filter(
    (token) => !lexicon.stopWords.includes(token) && !kindLexicon.stopWords.includes(token),
  );
  const phrases = [...kindLexicon.subtypePhrases].sort((a, b) => b.words.length - a.words.length);
  const core: string[] = [];
  const subtypes = new Set<string>();
  for (let index = 0; index < kept.length;) {
    const phrase = phrases.find((candidate) =>
      candidate.words.every((word, offset) => kept[index + offset] === word),
    );
    if (phrase) {
      subtypes.add(phrase.subtype);
      index += phrase.words.length;
    } else {
      core.push(kept[index]);
      index += 1;
    }
  }
  return {
    nameNorm: expanded.join(" "),
    core,
    coreKey: core.join(""),
    subtypes: [...subtypes].sort(),
  };
}

function absent(kind: PoiKind, lexicon: PoiLexicon): NormalizedName {
  return {
    lexiconVersion: lexicon.version,
    kind,
    labelKind: "absent",
    nameNorm: null,
    core: [],
    coreKey: null,
    subtypes: [],
    aliases: [],
    stationCode: null,
  };
}

export function normalizeName(
  kind: PoiKind,
  raw: string | null,
  lexicon: PoiLexicon = POI_LEXICON,
): NormalizedName {
  const trimmed = raw === null ? "" : raw.trim();
  const folded = fold(trimmed).trim();
  if (folded === "" || lexicon.placeholders.includes(folded)) return absent(kind, lexicon);

  const kindLexicon = lexicon.kinds[kind];
  const code = trimmed.toUpperCase();
  if (
    kindLexicon.stationCodePattern !== null &&
    new RegExp(kindLexicon.stationCodePattern).test(code)
  ) {
    return { ...absent(kind, lexicon), labelKind: "code", nameNorm: folded, stationCode: code };
  }

  const parentheticals = [...folded.matchAll(PARENTHETICAL)].map((match) => tokenize(match[1]));
  const primaryTokens = tokenize(folded.replace(PARENTHETICAL, " "));
  const primaryIsAddress = isAddress(primaryTokens, lexicon);
  const primary = buildPart(primaryTokens, kindLexicon, lexicon);

  // A parenthetical made only of subtype words is a subtype of the label (`(SECONDARY)`), not an alias.
  const subtypes = new Set<string>(primaryIsAddress ? [] : primary.subtypes);
  const aliases: NamePart[] = [];
  for (const tokens of parentheticals) {
    if (isAddress(tokens, lexicon)) continue;
    const part = buildPart(tokens, kindLexicon, lexicon);
    if (part.core.length > 0) aliases.push(part);
    else for (const subtype of part.subtypes) subtypes.add(subtype);
  }

  const hasName = !primaryIsAddress && primary.core.length > 0;
  return {
    lexiconVersion: lexicon.version,
    kind,
    labelKind: primaryIsAddress ? "address" : hasName ? "name" : "generic",
    nameNorm: primary.nameNorm,
    core: hasName ? primary.core : [],
    coreKey: hasName ? primary.coreKey : null,
    subtypes: [...subtypes].sort(),
    aliases,
    stationCode: null,
  };
}
