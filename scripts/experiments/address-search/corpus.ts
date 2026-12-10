/**
 * The corpus and the query set of the address search experiment (geospatial programme, T5.1).
 *
 * Both are deterministic: every choice comes from a seeded generator, never from `Math.random`. The corpus is
 * SYNTHETIC. Its street names are built from the checked-in HDB town names and the abbreviations HDB street names
 * use; the caller may add real rows (the experiment adds the blocks of `tests/fixtures/public-data/`). It has the
 * shape and the size of the published block list, not its content.
 */

export type AddressRow = {
  addressKey: string;
  town: string;
  block: string;
  streetName: string;
  /** `<block> <street>`, the label the suggest endpoint matches (`BLOCK_LABEL` in `worker/public-data-neon.ts`). */
  address: string;
  medianPrice: number;
  transactionCount: number;
};

export type SeedRow = Pick<AddressRow, "addressKey" | "town" | "block" | "streetName">;

/** The towns the app knows (`src/shared/lib/i18n/domain.ts`); a unit test keeps this list inside that one. */
export const HDB_TOWNS = [
  "ANG MO KIO",
  "BEDOK",
  "BISHAN",
  "BUKIT BATOK",
  "BUKIT MERAH",
  "BUKIT PANJANG",
  "BUKIT TIMAH",
  "CENTRAL AREA",
  "CHOA CHU KANG",
  "CLEMENTI",
  "GEYLANG",
  "HOUGANG",
  "JURONG EAST",
  "JURONG WEST",
  "KALLANG/WHAMPOA",
  "LIM CHU KANG",
  "MARINE PARADE",
  "PASIR RIS",
  "PUNGGOL",
  "QUEENSTOWN",
  "SEMBAWANG",
  "SENGKANG",
  "SERANGOON",
  "TAMPINES",
  "TOA PAYOH",
  "WOODLANDS",
  "YISHUN",
] as const;

/** The abbreviations HDB street names use, with the long form a user may type instead. */
export const ABBREVIATION_EXPANSIONS: Readonly<Record<string, string>> = {
  AVE: "AVENUE",
  BT: "BUKIT",
  CL: "CLOSE",
  CRES: "CRESCENT",
  CTRL: "CENTRAL",
  DR: "DRIVE",
  GDNS: "GARDENS",
  HTS: "HEIGHTS",
  JLN: "JALAN",
  LOR: "LORONG",
  NTH: "NORTH",
  PL: "PLACE",
  RD: "ROAD",
  ST: "STREET",
  STH: "SOUTH",
  TER: "TERRACE",
  UPP: "UPPER",
};

export const QUERY_CLASSES = [
  "exact",
  "prefix",
  "typo",
  "transposed",
  "abbreviation",
  "blk-prefix",
  "block-only",
  "street-only",
] as const;
export type QueryClass = (typeof QUERY_CLASSES)[number];

export type AddressQuery = {
  queryClass: QueryClass;
  text: string;
  /** The address keys the query was derived from: one address, or every address of the block number or street. */
  intended: readonly string[];
};

const STREETS_PER_STEM = 21;
const MAX_STREET_WEIGHT = 4;
const LOW_BLOCK_NUMBER_SHARE = 0.1;
const BLOCK_SUFFIX_SHARE = 0.12;
const BLOCK_SUFFIXES = "ABCD";
const BLOCKS_PER_NEIGHBOURHOOD = 100;
const NEIGHBOURHOODS = 9;
const MEDIAN_PRICE_FLOOR = 300_000;
const MEDIAN_PRICE_STEP = 5_000;
const MEDIAN_PRICE_STEPS = 120;
const MAX_TRANSACTION_COUNT = 40;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** A typo is not placed in a token this short: it would leave nothing of the token. */
const MIN_TYPO_TOKEN_LENGTH = 3;
/** The suggest endpoint refuses a shorter query (`MIN_SUGGEST_QUERY_LENGTH`). */
const MIN_QUERY_LENGTH = 2;
/** A prefix keeps at least the block number and this many more characters. */
const MIN_PREFIX_TAIL = 4;
const MAX_ATTEMPTS = 10_000;

export type Random = () => number;

/** mulberry32: a small seeded generator with a full 32-bit state. */
export function createRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const below = (random: Random, limit: number) => Math.floor(random() * limit);

function shuffled<T>(values: readonly T[], random: Random): T[] {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i--) {
    const j = below(random, i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** `KALLANG/WHAMPOA` names two places; HDB writes `BUKIT` as `BT` in street names. */
function townStems(town: string): string[] {
  return town.split("/").map((part) => part.replace(/^BUKIT /, "BT ").replace(/ AREA$/, ""));
}

function streetCandidates(stem: string): string[] {
  return [
    ...range(1, 10).map((n) => `${stem} AVE ${n}`),
    ...range(1, 8).flatMap((hood) => range(1, 5).map((n) => `${stem} ST ${hood}${n}`)),
    ...["NTH", "STH", "EAST", "WEST"].flatMap((side) =>
      range(1, 4).map((n) => `${stem} ${side} AVE ${n}`),
    ),
    `${stem} CTRL`,
    ...range(1, 3).map((n) => `${stem} CTRL ${n}`),
    ...[
      "RD",
      "DR",
      "CRES",
      "RING RD",
      "PL",
      "RISE",
      "WALK",
      "LINK",
      "CL",
      "TER",
      "GDNS",
      "HTS",
    ].map((kind) => `${stem} ${kind}`),
    ...range(1, 8).map((n) => `LOR ${n} ${stem}`),
    `JLN ${stem}`,
    `UPP ${stem} RD`,
  ];
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** A block number in the street's neighbourhood (`2xx` in neighbourhood 2), sometimes low, sometimes lettered. */
function blockNumber(random: Random, neighbourhood: number): string {
  const number =
    random() < LOW_BLOCK_NUMBER_SHARE
      ? 1 + below(random, BLOCKS_PER_NEIGHBOURHOOD - 1)
      : neighbourhood * BLOCKS_PER_NEIGHBOURHOOD + below(random, BLOCKS_PER_NEIGHBOURHOOD);
  const suffix =
    random() < BLOCK_SUFFIX_SHARE
      ? BLOCK_SUFFIXES.charAt(below(random, BLOCK_SUFFIXES.length))
      : "";
  return `${number}${suffix}`;
}

/**
 * `size` addresses: the `seedRows` as given, then synthetic blocks dealt to synthetic streets (a street of weight
 * w gets about w times the blocks of a street of weight 1). The result is in a seeded order that is unrelated to
 * the address key, so nothing can pass by reading rows in key order.
 */
export function buildCorpus(options: {
  size: number;
  seed: number;
  seedRows?: readonly SeedRow[];
}): AddressRow[] {
  const random = createRandom(options.seed);
  const price = () => MEDIAN_PRICE_FLOOR + below(random, MEDIAN_PRICE_STEPS) * MEDIAN_PRICE_STEP;
  const count = () => 1 + below(random, MAX_TRANSACTION_COUNT);
  const rows: AddressRow[] = [];
  const keys = new Set<string>();
  const add = (row: SeedRow) => {
    if (keys.has(row.addressKey)) return false;
    keys.add(row.addressKey);
    rows.push({
      ...row,
      address: `${row.block} ${row.streetName}`,
      medianPrice: price(),
      transactionCount: count(),
    });
    return true;
  };
  for (const row of options.seedRows ?? []) add(row);

  const slots: { town: string; streetName: string; neighbourhood: number }[] = [];
  for (const town of HDB_TOWNS)
    for (const stem of townStems(town))
      for (const streetName of shuffled(streetCandidates(stem), random).slice(
        0,
        STREETS_PER_STEM,
      )) {
        const numbered = /\bST (\d)\d$/.exec(streetName);
        const neighbourhood = numbered ? Number(numbered[1]) : 1 + below(random, NEIGHBOURHOODS);
        const weight = 1 + below(random, MAX_STREET_WEIGHT);
        for (let i = 0; i < weight; i++) slots.push({ town, streetName, neighbourhood });
      }

  let attempts = 0;
  for (let i = 0; rows.length < options.size; i++) {
    const slot = slots[i % slots.length];
    if (!slot || attempts++ > options.size * MAX_ATTEMPTS)
      throw new Error("The corpus cannot reach the requested size.");
    const block = blockNumber(random, slot.neighbourhood);
    add({
      addressKey: slug(`${slot.town}-${block}-${slot.streetName}`),
      town: slot.town,
      block,
      streetName: slot.streetName,
    });
  }
  return shuffled(rows.slice(0, options.size), random);
}

function pickLetterPosition(address: string, block: string, random: Random): number | null {
  const positions: number[] = [];
  let offset = block.length + 1;
  for (const token of address.slice(offset).split(" ")) {
    if (token.length >= MIN_TYPO_TOKEN_LENGTH && /^[A-Z]+$/.test(token))
      for (let i = 0; i < token.length; i++) positions.push(offset + i);
    offset += token.length + 1;
  }
  return positions.length ? (positions[below(random, positions.length)] ?? null) : null;
}

/** One character of the street name substituted, deleted, or one letter inserted before it. */
function typo(row: AddressRow, random: Random): string | null {
  const at = pickLetterPosition(row.address, row.block, random);
  if (at === null) return null;
  const operation = below(random, 3);
  const original = row.address.charAt(at);
  let letter = LETTERS.charAt(below(random, LETTERS.length));
  while (letter === original) letter = LETTERS.charAt(below(random, LETTERS.length));
  const before = row.address.slice(0, at);
  if (operation === 0) return `${before}${letter}${row.address.slice(at + 1)}`;
  if (operation === 1) return `${before}${row.address.slice(at + 1)}`;
  return `${before}${letter}${row.address.slice(at)}`;
}

/** Two adjacent tokens swapped. */
function transposed(row: AddressRow, random: Random): string | null {
  const tokens = row.address.split(" ");
  const candidates = range(0, tokens.length - 2).filter((i) => tokens[i] !== tokens[i + 1]);
  const at = candidates[below(random, candidates.length)];
  if (at === undefined) return null;
  [tokens[at], tokens[at + 1]] = [tokens[at + 1] as string, tokens[at] as string];
  return tokens.join(" ");
}

/** Every abbreviation written out. */
function expanded(row: AddressRow): string | null {
  const text = row.address
    .split(" ")
    .map((token) => ABBREVIATION_EXPANSIONS[token] ?? token)
    .join(" ");
  return text === row.address ? null : text;
}

function prefix(row: AddressRow, random: Random): string | null {
  const shortest = row.block.length + MIN_PREFIX_TAIL;
  const longest = row.address.length - 1;
  if (longest < shortest) return null;
  return row.address.slice(0, shortest + below(random, longest - shortest + 1)).trimEnd();
}

/**
 * `perClass` queries of each class, each derived from a seeded draw of the corpus. How each class is made:
 *
 * - `exact`: the address as stored.
 * - `prefix`: the address cut at a seeded length that keeps the block number and at least four more characters;
 *   every address that starts with the prefix is intended.
 * - `typo`: one character of the street name (in a token of three or more letters) substituted or deleted, or one
 *   letter inserted.
 * - `transposed`: two adjacent tokens swapped.
 * - `abbreviation`: every HDB abbreviation written out (`AVE` to `AVENUE`, `ST` to `STREET`, ...).
 * - `blk-prefix`: `BLK ` in front of the address.
 * - `block-only`: a block number of two or more characters; every address with that block number is intended.
 * - `street-only`: a street name; every address on that street is intended.
 */
export function buildQueries(
  corpus: readonly AddressRow[],
  options: { perClass: number; seed: number },
): AddressQuery[] {
  // Byte order, so that the draw does not depend on the order of the corpus.
  const rows = [...corpus].sort((a, b) => (a.addressKey < b.addressKey ? -1 : 1));
  const keysWhere = (test: (row: AddressRow) => boolean) =>
    rows.filter(test).map((row) => row.addressKey);
  const one = (make: (row: AddressRow, random: Random) => string | null) => {
    return (row: AddressRow, random: Random) => {
      const text = make(row, random);
      return text === null ? null : { text, intended: [row.addressKey] };
    };
  };
  const makers: Record<
    QueryClass,
    (row: AddressRow, random: Random) => { text: string; intended: string[] } | null
  > = {
    exact: one((row) => row.address),
    prefix: (row, random) => {
      const text = prefix(row, random);
      return text === null
        ? null
        : { text, intended: keysWhere((other) => other.address.startsWith(text)) };
    },
    typo: one(typo),
    transposed: one(transposed),
    abbreviation: one(expanded),
    "blk-prefix": one((row) => `BLK ${row.address}`),
    "block-only": (row) =>
      row.block.length < MIN_QUERY_LENGTH
        ? null
        : { text: row.block, intended: keysWhere((other) => other.block === row.block) },
    "street-only": (row) => ({
      text: row.streetName,
      intended: keysWhere((other) => other.streetName === row.streetName),
    }),
  };

  const queries: AddressQuery[] = [];
  QUERY_CLASSES.forEach((queryClass, classIndex) => {
    const random = createRandom(options.seed + classIndex);
    const seen = new Set<string>();
    for (const row of shuffled(rows, random)) {
      if (seen.size === options.perClass) break;
      const made = makers[queryClass](row, random);
      if (!made || seen.has(made.text)) continue;
      seen.add(made.text);
      queries.push({ queryClass, ...made });
    }
    if (seen.size < options.perClass)
      throw new Error(`The corpus yields only ${seen.size} ${queryClass} queries.`);
  });
  return queries;
}
