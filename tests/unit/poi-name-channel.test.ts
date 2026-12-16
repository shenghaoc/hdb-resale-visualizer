import { describe, expect, it } from "vite-plus/test";
import type { PoiKind } from "../../shared/poi/kinds";
import { POI_LEXICON } from "../../shared/poi/lexicon";
import { NAME_CHANNELS, nameChannel, type NameChannel } from "../../shared/poi/name-channel";
import { normalizeName } from "../../shared/poi/normalize";

/**
 * The name channel (.kiro/specs/poi-source-integration, T3.2; R6.3, R6.5). The checks take the channel function as
 * an argument, so that a trigram-only acceptance rule can be shown to fail them.
 */

type Channel = (kind: PoiKind, left: string | null, right: string | null) => NameChannel;

const real: Channel = (kind, left, right) =>
  nameChannel(normalizeName(kind, left), normalizeName(kind, right));

type Row = [kind: PoiKind, left: string | null, right: string | null, expected: NameChannel];

const ROWS: Row[] = [
  // Stations: LTA exit labels against URA outline names.
  ["mrt_station", "BEDOK MRT STATION", "BEDOK", "EXACT"],
  ["mrt_station", "SENG KANG", "SENGKANG MRT STATION", "EXACT"],
  ["mrt_station", "ONE-NORTH MRT STATION", "ONE NORTH", "EXACT"],
  ["mrt_station", "BUGIS", "BUGIS MRT", "EXACT"],
  ["mrt_station", "PAYA LEBAR MRT STATION", "PAYA LEBAR INTERCHANGE", "EXACT"],
  ["mrt_station", "TELOK AYER MRT STATION", "TELOK AYER ", "EXACT"],
  ["mrt_station", "JELAPANG LRT STATION", "JELEPANG", "NEAR_SPELL"],
  ["mrt_station", "SAM KEE LRT STATION", "SUM KEE", "NEAR_SPELL"],
  ["mrt_station", "BUKIT PANJANG MRT STATION", "BUKIT PANJANG LRT STATION", "NEAR_SUBTYPE"],
  ["mrt_station", "FORT CANNING MRT STATION", "RIVER VALLEY", "DIFF"],
  ["mrt_station", "YISHUN MRT STATION", "YISHUN TOWN", "NEAR_EXT"],
  ["mrt_station", "CC30", "KEPPEL", "NA"],
  ["mrt_station", "CC9", "CC9", "NA"],
  ["mrt_station", "BEDOK MRT STATION", "<Null>", "NA"],
  ["mrt_station", "BEDOK MRT STATION", null, "NA"],
  // Hawker centres: the address label and its parenthetical common name.
  ["hawker_centre", "Queen Street Blk 270 (Albert Centre)", "Albert Centre", "ALIAS"],
  ["hawker_centre", "Queen Street Blk 270 (Albert Centre)", "Tekka Centre", "DIFF"],
  ["hawker_centre", "Queen Street Blk 270 (Albert Centre)", "Albert Centre Annexe", "DIFF"],
  ["hawker_centre", "New Upper Changi Road Blk 208B", "Bedok Interchange Hawker Centre", "NA"],
  [
    "hawker_centre",
    "Hawker Centre @ Our Tampines Hub",
    "The Hawker Centre @ Our Tampines Hub",
    "EXACT",
  ],
  ["hawker_centre", "Redhill Market", "Redhill Food Centre", "NEAR_SUBTYPE"],
  ["hawker_centre", "Redhill Lane Blk 85 (Redhill Food Centre)", "Redhil Food Centre", "DIFF"],
  // Schools: the level is part of the identity.
  ["school", "ST. MARGARET'S SCHOOL (SECONDARY)", "St. Margaret's Secondary School", "EXACT"],
  ["school", "ST. MARGARET'S SCHOOL (SECONDARY)", "ST. MARGARET'S SCHOOL (PRIMARY)", "DIFF"],
  ["school", "ST. MARGARET'S SCHOOL (SECONDARY)", "St Margaret's School", "NEAR_SUBTYPE"],
  ["school", "ZHENGHUA PRIMARY SCHOOL", "ZHONGHUA PRIMARY SCHOOL", "NEAR_SPELL"],
  ["school", "ZHENGHUA PRIMARY SCHOOL", "ZHONGHUA SECONDARY SCHOOL", "DIFF"],
  ["school", "CHUA CHU KANG PRIMARY SCHOOL", "YIO CHU KANG PRIMARY SCHOOL", "DIFF"],
  // Parks: the type abbreviation is a subtype.
  ["park", "BIDADARI PK", "Bidadari Park", "EXACT"],
  ["park", "BIDADARI PK", "BIDADARI PARK SOUTH", "NEAR_EXT"],
  ["park", "BIDADARI PK", "BIDADARI PG", "NEAR_SUBTYPE"],
  ["park", "YISHUN PK", "YISHUN TOWN PK", "NEAR_EXT"],
  // A number is never a spelling variant.
  ["park", "PUNGGOL PARK AREA 101", "PUNGGOL PARK AREA 102", "DIFF"],
];

/** Pairs that a similarity rule would merge (design, Problem point 1). Each is a different place. */
const CONFUSABLE: [left: string, right: string][] = [
  ["Zhenghua", "Zhonghua"],
  ["Chua Chu Kang", "Yio Chu Kang"],
  ["Yishun", "Yishun Town"],
];

const CONFUSABLE_FRAMES: [kind: PoiKind, frame: (name: string) => string][] = [
  ["school", (name) => `${name} Primary School`],
  ["mrt_station", (name) => `${name} MRT Station`],
  ["park", (name) => `${name} Park`],
  ["hawker_centre", (name) => `${name} Food Centre`],
  ["supermarket", (name) => name],
];

function confusableChannels(channel: Channel): [label: string, result: NameChannel][] {
  return CONFUSABLE.flatMap(([left, right]) =>
    CONFUSABLE_FRAMES.map(([kind, frame]): [string, NameChannel] => [
      `${kind}: ${left} / ${right}`,
      channel(kind, frame(left), frame(right)),
    ]),
  );
}

function checkConfusablePairs(channel: Channel): void {
  for (const [label, result] of confusableChannels(channel)) {
    expect(["EXACT", "ALIAS"], label).not.toContain(result);
  }
}

/** `pg_trgm`'s `similarity()`: words padded with two leading and one trailing blank, Jaccard over trigram sets. */
function trigramSimilarity(left: string, right: string): number {
  const trigrams = (text: string) => {
    const set = new Set<string>();
    for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) {
      if (word === "") continue;
      const padded = `  ${word} `;
      for (let index = 0; index + 3 <= padded.length; index++)
        set.add(padded.slice(index, index + 3));
    }
    return set;
  };
  const a = trigrams(left);
  const b = trigrams(right);
  const shared = [...a].filter((trigram) => b.has(trigram)).length;
  return shared / (a.size + b.size - shared);
}

/** `pg_trgm.similarity_threshold` as shipped. */
const TRIGRAM_DEFAULT_THRESHOLD = 0.3;

/** The mutant: accept a pair as the same name when its trigram similarity passes the threshold. */
const trigramOnly: Channel = (_kind, left, right) =>
  trigramSimilarity(left ?? "", right ?? "") >= TRIGRAM_DEFAULT_THRESHOLD ? "EXACT" : "DIFF";

describe("nameChannel", () => {
  it.each(ROWS)("%s: %s / %s is %s", (kind, left, right, expected) => {
    expect(real(kind, left, right)).toBe(expected);
    expect(real(kind, right, left)).toBe(expected);
  });

  it("covers every channel in the table", () => {
    expect(new Set(ROWS.map((row) => row[3]))).toEqual(new Set(NAME_CHANNELS));
  });

  it("never gives EXACT or ALIAS to Zhenghua/Zhonghua, Chua Chu Kang/Yio Chu Kang or Yishun/Yishun Town", () => {
    checkConfusablePairs(real);
    // The forms as tasks.md writes them, and a parenthetical variant.
    expect(["EXACT", "ALIAS"]).not.toContain(real("school", "Chua", "Yio Chu Kang"));
    expect(["EXACT", "ALIAS"]).not.toContain(real("school", "Chua (Chu Kang)", "Yio Chu Kang"));
  });

  it("refuses trigram-only acceptance, which merges every one of those pairs", () => {
    expect(() => checkConfusablePairs(trigramOnly)).toThrow();
    for (const [label, result] of confusableChannels(trigramOnly)) {
      expect(result, label).toBe("EXACT");
    }
  });

  it("uses an alias for the ALIAS channel only", () => {
    const withAlias = "Queen Street Blk 270 (Albert Centre)";
    // Alias against alias.
    expect(real("hawker_centre", withAlias, "Waterloo Street Blk 1 (Albert Centre)")).toBe("ALIAS");
    // An exact primary name outranks an alias match.
    expect(real("hawker_centre", "Albert Centre (Albert Centre)", "Albert Centre")).toBe("EXACT");
    // A near match of an alias adds nothing to a near match of the primary names.
    expect(real("park", "BIDADARI PK (Alkaff Garden)", "BIDADARI PARK SOUTH")).toBe("NEAR_EXT");
    expect(real("park", "BIDADARI PK (Alkaff Garden)", "ALKAFF GARDEN")).toBe("ALIAS");
  });

  it("refuses names normalised with another lexicon version", () => {
    const old = normalizeName("park", "BIDADARI PK", { ...POI_LEXICON, version: 0 });
    expect(() => nameChannel(old, normalizeName("park", "BIDADARI PK"))).toThrow(/lexicon/);
  });
});
