import { describe, expect, it } from "vite-plus/test";
import type { PoiKind } from "../../shared/poi/kinds";
import { POI_LEXICON, type PoiLexicon } from "../../shared/poi/lexicon";
import { normalizeName, type NormalizedName } from "../../shared/poi/normalize";

/**
 * Name normalisation (.kiro/specs/poi-source-integration, T3.1; R6.1, R6.2, R6.4, R6.5). The labels are the source
 * strings that the analysis in PR #428 found. Each group of checks is a function of the normaliser it is given, so
 * that the same checks can be run against a deliberately broken normaliser, which they must refuse.
 */

type Normalize = (kind: PoiKind, raw: string | null) => NormalizedName;

const real: Normalize = (kind, raw) => normalizeName(kind, raw);

function withLexicon(lexicon: PoiLexicon): Normalize {
  return (kind, raw) => normalizeName(kind, raw, lexicon);
}

function changeKind(
  kind: PoiKind,
  change: Partial<PoiLexicon["kinds"][PoiKind]>,
  base: PoiLexicon = POI_LEXICON,
): PoiLexicon {
  return { ...base, kinds: { ...base.kinds, [kind]: { ...base.kinds[kind], ...change } } };
}

/** The seven `STATION_NA` values that are station codes (R6.4). */
const CODE_LABELS = ["CC30", "CC31", "CC32", "CC9", "DT18", "DT4", "NE18"] as const;

function checkCodeLabels(normalize: Normalize): void {
  for (const kind of ["mrt_station", "mrt_exit"] as const) {
    for (const label of CODE_LABELS) {
      expect(normalize(kind, label), `${kind} ${label}`).toMatchObject({
        labelKind: "code",
        stationCode: label,
        core: [],
        coreKey: null,
        aliases: [],
      });
    }
    expect(normalize(kind, " CC30 ").stationCode).toBe("CC30");
    expect(normalize(kind, "BEDOK MRT STATION").labelKind).toBe("name");
    // Three letters, or three digits, are not the station-code pattern.
    expect(normalize(kind, "STC").labelKind).toBe("name");
    expect(normalize(kind, "CC300").labelKind).toBe("name");
  }
  // The pattern belongs to the station kinds only.
  expect(normalize("park", "CC30")).toMatchObject({ labelKind: "name", stationCode: null });
}

type Row = {
  kind: PoiKind;
  raw: string | null;
  expected: Partial<NormalizedName>;
};

const ROWS: Row[] = [
  {
    kind: "mrt_station",
    raw: "BEDOK MRT STATION",
    expected: { labelKind: "name", core: ["bedok"], coreKey: "bedok", subtypes: ["mrt"] },
  },
  {
    kind: "mrt_station",
    raw: "BUKIT PANJANG LRT STATION",
    expected: { core: ["bukit", "panjang"], subtypes: ["lrt"] },
  },
  {
    kind: "mrt_station",
    raw: "PAYA LEBAR INTERCHANGE",
    expected: { core: ["paya", "lebar"], subtypes: [], nameNorm: "paya lebar interchange" },
  },
  { kind: "mrt_station", raw: "BUGIS MRT", expected: { core: ["bugis"], subtypes: ["mrt"] } },
  {
    kind: "mrt_station",
    raw: "SENG KANG",
    expected: { core: ["seng", "kang"], coreKey: "sengkang" },
  },
  { kind: "mrt_station", raw: "SENGKANG", expected: { core: ["sengkang"], coreKey: "sengkang" } },
  { kind: "mrt_station", raw: "ONE-NORTH", expected: { core: ["one", "north"] } },
  // Five URA names carry a trailing space.
  {
    kind: "mrt_station",
    raw: "TELOK AYER ",
    expected: { core: ["telok", "ayer"], nameNorm: "telok ayer" },
  },
  { kind: "mrt_station", raw: "<Null>", expected: { labelKind: "absent", nameNorm: null } },
  { kind: "mrt_station", raw: null, expected: { labelKind: "absent", core: [], coreKey: null } },
  { kind: "mrt_station", raw: "   ", expected: { labelKind: "absent" } },
  { kind: "supermarket", raw: "na", expected: { labelKind: "absent" } },
  {
    kind: "hawker_centre",
    raw: "Queen Street Blk 270 (Albert Centre)",
    expected: {
      labelKind: "address",
      core: [],
      coreKey: null,
      nameNorm: "queen street blk 270",
      aliases: [
        { nameNorm: "albert centre", core: ["albert"], coreKey: "albert", subtypes: ["centre"] },
      ],
    },
  },
  {
    kind: "hawker_centre",
    raw: "New Upper Changi Road Blk 208B",
    expected: { labelKind: "address", core: [], aliases: [] },
  },
  {
    kind: "hawker_centre",
    raw: "Hawker Centre @ Our Tampines Hub",
    expected: { core: ["our", "tampines", "hub"], subtypes: ["centre", "hawker"] },
  },
  {
    kind: "hawker_centre",
    raw: "Redhill Food Centre",
    expected: { core: ["redhill"], subtypes: ["centre", "food"] },
  },
  {
    kind: "school",
    raw: "ST. MARGARET'S SCHOOL (SECONDARY)",
    expected: {
      labelKind: "name",
      nameNorm: "saint margarets school",
      core: ["saint", "margarets", "school"],
      subtypes: ["secondary"],
      aliases: [],
    },
  },
  {
    kind: "school",
    raw: "CHIJ ST. NICHOLAS GIRLS' SCHOOL",
    expected: { core: ["chij", "saint", "nicholas", "girls", "school"], subtypes: [] },
  },
  {
    kind: "school",
    raw: "ZHENGHUA PRIMARY SCHOOL",
    expected: { core: ["zhenghua", "school"], subtypes: ["primary"] },
  },
  {
    kind: "park",
    raw: "BIDADARI PK",
    expected: { core: ["bidadari"], subtypes: ["park"], nameNorm: "bidadari park" },
  },
  { kind: "park", raw: "JLN PELIKAT PG", expected: { core: ["jalan", "pelikat"] } },
  {
    kind: "park",
    raw: "TAMPINES ST 81 PG",
    expected: { core: ["tampines", "street", "81"], subtypes: ["playground"] },
  },
  {
    kind: "park",
    raw: "EAST COAST PARK AREA E1 CAR PARK",
    expected: { core: ["east", "coast", "area", "e1"], subtypes: ["car-park", "park"] },
  },
  { kind: "park", raw: "The Park", expected: { labelKind: "generic", core: [], coreKey: null } },
  { kind: "supermarket", raw: "Café & Co", expected: { core: ["cafe", "co"] } },
];

function checkAddressLabels(normalize: Normalize): void {
  const withAlias = normalize("hawker_centre", "Queen Street Blk 270 (Albert Centre)");
  expect(withAlias.labelKind).toBe("address");
  expect(withAlias.core).toEqual([]);
  expect(withAlias.aliases.map((alias) => alias.coreKey)).toEqual(["albert"]);
  const addressOnly = normalize("hawker_centre", "New Upper Changi Road Blk 208B");
  expect(addressOnly.labelKind).toBe("address");
  expect(addressOnly.aliases).toEqual([]);
}

/** Park type abbreviations and what they stand for; the subtype must survive normalisation. */
const PARK_SUFFIXES = [
  ["PK", "park"],
  ["PG", "playground"],
  ["OS", "open-space"],
  ["FC", "fitness-corner"],
] as const;

/**
 * R6.2: words that distinguish entities are features, not noise. For each pair of labels that differ only in such a
 * word, the subtype is recorded and the two results differ.
 */
function checkSubtypeWordsAreKept(normalize: Normalize): void {
  for (const [suffix, subtype] of PARK_SUFFIXES) {
    const park = normalize("park", `SENGKANG RIVERSIDE ${suffix}`);
    expect(park.core, suffix).toEqual(["sengkang", "riverside"]);
    expect(park.subtypes, suffix).toEqual([subtype]);
  }
  const distinguished: [PoiKind, string, string][] = [
    ["school", "ST. MARGARET'S SCHOOL (SECONDARY)", "ST. MARGARET'S SCHOOL (PRIMARY)"],
    ["school", "METHODIST GIRLS' SCHOOL (PRIMARY)", "METHODIST GIRLS' SCHOOL (SECONDARY)"],
    ["hawker_centre", "Redhill Market", "Redhill Food Centre"],
    ["park", "BIDADARI PK", "BIDADARI PG"],
    ["park", "PUNGGOL OS", "PUNGGOL FC"],
    ["mrt_station", "BUKIT PANJANG MRT STATION", "BUKIT PANJANG LRT STATION"],
  ];
  for (const [kind, left, right] of distinguished) {
    const a = normalize(kind, left);
    const b = normalize(kind, right);
    expect(a.subtypes.length, left).toBeGreaterThan(0);
    expect(b.subtypes.length, right).toBeGreaterThan(0);
    expect(a.subtypes, `${left} / ${right}`).not.toEqual(b.subtypes);
  }
}

function checkPurity(normalize: Normalize): void {
  const inputs: [PoiKind, string | null][] = ROWS.map((row) => [row.kind, row.raw]);
  const first = inputs.map(([kind, raw]) => normalize(kind, raw));
  // A caller that mutates a result must not change a later one.
  for (const result of first) {
    (result.core as string[]).push("mutated");
    (result.subtypes as string[]).push("mutated");
    (result.aliases as unknown[]).length = 0;
  }
  const reversed = inputs.toReversed().map(([kind, raw]) => normalize(kind, raw));
  const second = inputs.map(([kind, raw]) => normalize(kind, raw));
  expect(reversed.toReversed()).toEqual(second);
  for (const [index, row] of ROWS.entries()) {
    expect(second[index], String(row.raw)).toMatchObject(row.expected);
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

describe("normalizeName", () => {
  it.each(ROWS)("normalises $kind $raw", ({ kind, raw, expected }) => {
    expect(real(kind, raw)).toMatchObject(expected);
  });

  it("marks the seven station-code labels as codes with no name channel", () => {
    checkCodeLabels(real);
  });

  it("refuses a normaliser that has no station-code pattern", () => {
    const mutant = withLexicon(
      changeKind(
        "mrt_exit",
        { stationCodePattern: null },
        changeKind("mrt_station", { stationCodePattern: null }),
      ),
    );
    expect(() => checkCodeLabels(mutant)).toThrow();
  });

  it("gives an address-style label no name of its own and keeps its parenthetical alias", () => {
    checkAddressLabels(real);
  });

  it("refuses a normaliser that does not detect address-style labels", () => {
    const mutant = withLexicon({
      ...POI_LEXICON,
      address: { ...POI_LEXICON.address, markers: [] },
    });
    expect(() => checkAddressLabels(mutant)).toThrow();
  });

  it("keeps level and subtype words as features", () => {
    checkSubtypeWordsAreKept(real);
  });

  it.each(["school", "hawker_centre", "park", "mrt_station"] as const)(
    "refuses a normaliser that drops the %s subtype words as stop words",
    (kind) => {
      const dropped = POI_LEXICON.kinds[kind].subtypePhrases.flatMap((phrase) => phrase.words);
      const mutant = withLexicon(
        changeKind(kind, {
          subtypePhrases: [],
          stopWords: [...POI_LEXICON.kinds[kind].stopWords, ...dropped],
        }),
      );
      expect(() => checkSubtypeWordsAreKept(mutant)).toThrow();
    },
  );

  it("is pure: repeatable, order-independent and unaffected by a caller that mutates a result", () => {
    checkPurity(real);
  });

  it("does not write to the lexicon", () => {
    const frozen = deepFreeze(structuredClone(POI_LEXICON));
    for (const row of ROWS) {
      expect(normalizeName(row.kind, row.raw, frozen)).toEqual(real(row.kind, row.raw));
    }
  });

  it("refuses a normaliser that shares state between calls", () => {
    const cache = new Map<string, NormalizedName>();
    const mutant: Normalize = (kind, raw) => {
      const key = `${kind}\u001f${String(raw)}`;
      const cached = cache.get(key) ?? normalizeName(kind, raw);
      cache.set(key, cached);
      return cached;
    };
    expect(() => checkPurity(mutant)).toThrow();
  });

  it("does not use the host locale for case folding", () => {
    // A locale-aware fold maps "I" to a dotless i under a Turkish locale; the result here must be ASCII "i".
    expect(real("park", "BISHAN PARK II").core).toEqual(["bishan", "ii"]);
  });

  it("records the lexicon version it used", () => {
    expect(real("park", "BIDADARI PK").lexiconVersion).toBe(POI_LEXICON.version);
    expect(
      normalizeName("park", "BIDADARI PK", { ...POI_LEXICON, version: 99 }).lexiconVersion,
    ).toBe(99);
  });
});
