import type { PoiKind } from "./kinds";

/**
 * The versioned lexicon that drives `normalize.ts` (design section 7). It is plain JSON data on purpose: patterns are
 * strings, not `RegExp` objects, so the whole lexicon can be hashed into `rule_set_version` (R7.5). Every entry is
 * already in folded form (lower case, no punctuation). Change any entry and bump `version`.
 */

/** Words that distinguish entities. They leave the core name and are kept as the named subtype feature (R6.2). */
export type SubtypePhrase = {
  readonly words: readonly string[];
  readonly subtype: string;
};

/**
 * What two different, non-empty subtype sets mean for the name channel of a kind. `NEAR_SUBTYPE`: the names are near
 * (Redhill Market and Redhill Food Centre). `DIFF`: the subtype is part of the identity, so the names differ (the
 * primary and the secondary school of one name, which design section 8 treats as a `DIFF` pair on one campus).
 */
export type SubtypeMismatch = "NEAR_SUBTYPE" | "DIFF";

export type KindLexicon = {
  /** Words removed from the core name of this kind because they carry no identity. */
  readonly stopWords: readonly string[];
  /** Token to its expansion (one or more words). */
  readonly abbreviations: Readonly<Record<string, string>>;
  /** Subtype lexicon. For `school` these are the level patterns. Longer phrases match first. */
  readonly subtypePhrases: readonly SubtypePhrase[];
  readonly subtypeMismatch: SubtypeMismatch;
  /** Applied to the trimmed, upper-cased label. A match is a code label with no name channel (R6.4). */
  readonly stationCodePattern: string | null;
};

export type PoiLexicon = {
  readonly version: number;
  /** Folded labels that mean "no name" (URA publishes both a null and the literal `<Null>`). */
  readonly placeholders: readonly string[];
  /** Stop words of every kind. */
  readonly stopWords: readonly string[];
  /** Abbreviations of every kind (address words). */
  readonly abbreviations: Readonly<Record<string, string>>;
  /**
   * `token` is `expansion` before a name at the start of a label or after one of `after`, and `otherwise` anywhere
   * else (`ST. MARGARET'S SCHOOL`, `CHIJ ST. NICHOLAS GIRLS' SCHOOL`, `TAMPINES ST 81`).
   */
  readonly saint: {
    readonly token: string;
    readonly expansion: string;
    readonly after: readonly string[];
    readonly otherwise: string;
  };
  /** An address-style label has one of `markers` followed by a token that matches `numberPattern`. */
  readonly address: { readonly markers: readonly string[]; readonly numberPattern: string };
  readonly nearSpell: { readonly maxEditDistance: number; readonly minTokenLength: number };
  readonly nearExtension: { readonly maxExtraTokens: number };
  readonly kinds: Readonly<Record<PoiKind, KindLexicon>>;
};

const STATION_CODE_PATTERN = "^[A-Z]{2}[0-9]{1,2}$";

const STATION_LEXICON: KindLexicon = {
  stopWords: ["station", "interchange"],
  abbreviations: {},
  subtypePhrases: [
    { words: ["mrt"], subtype: "mrt" },
    { words: ["lrt"], subtype: "lrt" },
  ],
  subtypeMismatch: "NEAR_SUBTYPE",
  stationCodePattern: STATION_CODE_PATTERN,
};

export const POI_LEXICON: PoiLexicon = {
  version: 1,
  placeholders: ["<null>", "null", "na", "n/a"],
  stopWords: ["the", "of", "and", "blk", "block", "singapore"],
  abbreviations: {
    ave: "avenue",
    center: "centre",
    ctr: "centre",
    jln: "jalan",
    rd: "road",
  },
  saint: { token: "st", expansion: "saint", after: ["chij"], otherwise: "street" },
  address: { markers: ["blk", "block"], numberPattern: "^[0-9]+[a-z]?$" },
  nearSpell: { maxEditDistance: 1, minTokenLength: 3 },
  nearExtension: { maxExtraTokens: 2 },
  kinds: {
    mrt_station: STATION_LEXICON,
    // An exit carries its station's label (`STATION_NA`), so it shares the station lexicon.
    mrt_exit: STATION_LEXICON,
    school: {
      stopWords: [],
      abbreviations: {},
      subtypePhrases: [
        { words: ["primary"], subtype: "primary" },
        { words: ["secondary"], subtype: "secondary" },
        { words: ["junior"], subtype: "junior" },
        { words: ["main"], subtype: "main" },
      ],
      subtypeMismatch: "DIFF",
      stationCodePattern: null,
    },
    supermarket: {
      stopWords: [],
      abbreviations: {},
      subtypePhrases: [],
      subtypeMismatch: "NEAR_SUBTYPE",
      stationCodePattern: null,
    },
    hawker_centre: {
      stopWords: [],
      abbreviations: {},
      subtypePhrases: [
        { words: ["hawker"], subtype: "hawker" },
        { words: ["centre"], subtype: "centre" },
        { words: ["food"], subtype: "food" },
        { words: ["market"], subtype: "market" },
        { words: ["village"], subtype: "village" },
        { words: ["complex"], subtype: "complex" },
        { words: ["cooked"], subtype: "cooked" },
      ],
      subtypeMismatch: "NEAR_SUBTYPE",
      stationCodePattern: null,
    },
    park: {
      stopWords: [],
      abbreviations: {
        fc: "fitness corner",
        os: "open space",
        pg: "playground",
        pk: "park",
      },
      subtypePhrases: [
        { words: ["car", "park"], subtype: "car-park" },
        { words: ["fitness", "corner"], subtype: "fitness-corner" },
        { words: ["open", "space"], subtype: "open-space" },
        { words: ["nature", "reserve"], subtype: "nature-reserve" },
        { words: ["park"], subtype: "park" },
        { words: ["garden"], subtype: "garden" },
        { words: ["gardens"], subtype: "garden" },
        { words: ["playground"], subtype: "playground" },
      ],
      subtypeMismatch: "NEAR_SUBTYPE",
      stationCodePattern: null,
    },
  },
};
