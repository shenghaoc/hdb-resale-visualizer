import { createHash } from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import { canonicalJson, compareBytes, type CanonicalValue } from "../../shared/poi/canonical";
import {
  entityAliasRows,
  entityId,
  observationId,
  recordId,
  resolutionDigest,
  type EntityMembership,
} from "../../shared/poi/ids";
import type { PoiKind } from "../../shared/poi/kinds";
import { sha256Hex } from "../../shared/poi/sha256";
import { seededRandom, shuffled } from "../helpers/poiResolution";

/**
 * Identifiers and the digest (.kiro/specs/poi-source-integration, T5.2; R8.1 to R8.4).
 *
 * The expected hashes below were not produced by the code under test. Each was computed with `shasum -a 256` on the
 * exact bytes, by the command written beside it (`\037` is U+001F, the part separator).
 */

/** printf '' | shasum -a 256 */
const SHA_EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
/** printf 'abc' | shasum -a 256 */
const SHA_ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
/** printf 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq' | shasum -a 256 (56 bytes: two blocks) */
const SHA_TWO_BLOCKS = "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1";
/** printf 'Caf\303\251 \342\200\224 \346\226\260\345\212\240\345\235\241' | shasum -a 256 */
const SHA_UTF8 = "d6b63e2b95c5984b907d7bd0c55ba7f137610adbeda12eb838eb9837af5b3b43";

/** printf 'poi-record\037lta-mrt-exit-geojson\037mrt_exit\03721121' | shasum -a 256 */
const RECORD_VECTOR = "8ba1d077581d3bf2d5c2926d3de7bb3fbd4469f26808746ddaba34abe243818a";
/** printf 'poi-observation\037<RECORD_VECTOR>\037pub-2026-09-16' | shasum -a 256 */
const OBSERVATION_VECTOR_FIRST = "3a54d7e05ca94d4953055a69221c4e51007c3e2ba7f9a012212c22e3aaef1ba5";
/** printf 'poi-observation\037<RECORD_VECTOR>\037pub-2027-03-16' | shasum -a 256 */
const OBSERVATION_VECTOR_SECOND =
  "3e0a96d51b9c0e9a010a0a367a108023b617d79f1aff07f267815a943867fc47";
/** printf 'poi-entity\037<RECORD_VECTOR>' | shasum -a 256 */
const ENTITY_VECTOR = "024de506290c34cf8c3ad68079731f26c3b849e8ae0f7eac1c6bf5653c34a1bc";
/**
 * printf '{"entities":[{"entityId":"e1"},{"entityId":"e2"}],"matches":[{"a":"r1","b":"r2","class":"verified"}],"ruleSetVersion":"v1"}'
 *   | shasum -a 256
 */
const DIGEST_VECTOR = "87c1a0ba911d3c9ef8194a9491c7975196bf053221a253a9391d991da0a6e2b1";

type Sha = (text: string) => string;

function checkShaVectors(sha: Sha): void {
  expect(sha("")).toBe(SHA_EMPTY);
  expect(sha("abc")).toBe(SHA_ABC);
  expect(sha("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(SHA_TWO_BLOCKS);
  expect(sha("Café — 新加坡")).toBe(SHA_UTF8);
}

type Ids = {
  record: (sourceId: string, kind: PoiKind, recordKey: string) => string;
  observation: (record: string, publicationId: string) => string;
  entity: (anchorRecordId: string) => string;
};

const realIds: Ids = { record: recordId, observation: observationId, entity: entityId };

function checkIdVectors(ids: Ids): void {
  const record = ids.record("lta-mrt-exit-geojson", "mrt_exit", "21121");
  expect(record).toBe(RECORD_VECTOR);
  expect(ids.observation(record, "pub-2026-09-16")).toBe(OBSERVATION_VECTOR_FIRST);
  expect(ids.observation(record, "pub-2027-03-16")).toBe(OBSERVATION_VECTOR_SECOND);
  expect(ids.entity(record)).toBe(ENTITY_VECTOR);
}

/**
 * R8.1, R8.2: one record in two publications has one record id and two observation ids, and the entity that it
 * anchors keeps its id. `publish` is the path an adapter takes: it derives all three ids for one publication.
 */
function checkRecordAcrossPublications(ids: Ids): void {
  const publish = (publicationId: string) => {
    const record = ids.record("nea-hawker-centres-geojson", "hawker_centre", "119477");
    return {
      record,
      observation: ids.observation(record, publicationId),
      entity: ids.entity(record),
    };
  };
  const first = publish("pub-a");
  const second = publish("pub-b");
  const again = publish("pub-a");
  expect(second.record).toBe(first.record);
  expect(second.observation).not.toBe(first.observation);
  expect(second.entity).toBe(first.entity);
  // A rerun of the same publication gives the same row key.
  expect(again).toEqual(first);
  for (const id of Object.values(first)) expect(id).toMatch(/^[0-9a-f]{64}$/);
  expect(new Set(Object.values(first)).size).toBe(3);
}

/** Different inputs never share an id: the parts are separated, and the three kinds of id have their own domain. */
function checkInjectivity(ids: Ids): void {
  // Without a separator both of these are the bytes "aparkparkb".
  expect(ids.record("a", "park", "parkb")).not.toBe(ids.record("apark", "park", "b"));
  expect(ids.record("a", "park", "1")).not.toBe(ids.record("a", "school", "1"));
  expect(ids.observation("a", "bc")).not.toBe(ids.observation("ab", "c"));
  expect(ids.observation("x", "y")).not.toBe(ids.entity("x"));
  expect(() => ids.record("a\u001fb", "park", "c")).toThrow();
  expect(() => ids.record("a", "park", "")).toThrow();
  expect(() => ids.observation("", "pub")).toThrow();
  expect(() => ids.entity("")).toThrow();
}

const group = (id: string, ...members: string[]): EntityMembership => ({
  entityId: id,
  memberRecordIds: members,
});

describe("sha256Hex", () => {
  it("matches vectors computed with shasum", () => {
    checkShaVectors(sha256Hex);
  });

  it("refuses a hash of the UTF-16 code units and a truncated hash", () => {
    const utf16: Sha = (text) =>
      createHash("sha256").update(Buffer.from(text, "utf16le")).digest("hex");
    const truncated: Sha = (text) => sha256Hex(text).slice(0, 32);
    expect(() => checkShaVectors(utf16)).toThrow();
    expect(() => checkShaVectors(truncated)).toThrow();
  });

  it("agrees with node:crypto for every length across three blocks and for non-ASCII text", () => {
    const random = seededRandom(20261210);
    const alphabet = ["a", "Z", "0", " ", "\u001f", "é", "新", "\u{1F600}"];
    for (let length = 0; length <= 200; length++) {
      const text = Array.from(
        { length },
        () => alphabet[Math.floor(random() * alphabet.length)],
      ).join("");
      expect(sha256Hex(text), `length ${length}`).toBe(
        createHash("sha256").update(text, "utf8").digest("hex"),
      );
    }
  });
});

describe("canonicalJson", () => {
  it("writes the bytes that were hashed by hand", () => {
    // Keys in byte order, arrays in their own order, no white space.
    const value = { b: [2, 1], a: { z: null, y: true }, é: "x" };
    expect(canonicalJson(value)).toBe('{"a":{"y":true,"z":null},"b":[2,1],"é":"x"}');
  });

  it("does not depend on the order in which keys were written", () => {
    expect(canonicalJson({ a: 1, b: { c: 2, d: [3, { e: 4, f: 5 }] } })).toBe(
      canonicalJson({ b: { d: [3, { f: 5, e: 4 }], c: 2 }, a: 1 }),
    );
  });

  it("keeps array order, because order can carry meaning", () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });

  it("refuses values that JSON cannot carry exactly", () => {
    expect(() => canonicalJson(Number.NaN)).toThrow();
    expect(() => canonicalJson({ a: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => canonicalJson({ a: undefined } as unknown as CanonicalValue)).toThrow();
  });

  it('orders keys by UTF-8 bytes, as COLLATE "C" does, not by UTF-16 code units', () => {
    // U+FF5E is below U+1F600 as bytes (EF.. < F0..) and above it as UTF-16 code units (FF5E > D83D).
    const fullwidthTilde = "～";
    const emoji = "\u{1F600}";
    expect(fullwidthTilde < emoji).toBe(false);
    expect(compareBytes(fullwidthTilde, emoji)).toBeLessThan(0);
    expect(canonicalJson({ [emoji]: 1, [fullwidthTilde]: 2 })).toBe(
      `{"${fullwidthTilde}":2,"${emoji}":1}`,
    );
    expect(compareBytes("a", "ab")).toBeLessThan(0);
    expect(compareBytes("b", "ab")).toBeGreaterThan(0);
    expect(compareBytes("ab", "ab")).toBe(0);
  });
});

describe("record, observation and entity ids", () => {
  it("match hand-computed vectors", () => {
    checkIdVectors(realIds);
  });

  it("gives one record id, two observation ids and one entity id to a record in two publications", () => {
    checkRecordAcrossPublications(realIds);
  });

  it("never gives two different inputs one id", () => {
    checkInjectivity(realIds);
  });

  it("refuses an observation id that ignores the publication", () => {
    const mutant: Ids = { ...realIds, observation: (record) => observationId(record, "any") };
    expect(() => checkRecordAcrossPublications(mutant)).toThrow();
    expect(() => checkIdVectors(mutant)).toThrow();
  });

  it("refuses an entity id derived from the observation id", () => {
    // The mutant resolves an anchor to its current observation, so the id moves with every publication.
    let publication = "pub-a";
    const mutant: Ids = {
      ...realIds,
      observation: (record, publicationId) => {
        publication = publicationId;
        return observationId(record, publicationId);
      },
      entity: (anchor) => entityId(observationId(anchor, publication)),
    };
    expect(() => checkRecordAcrossPublications(mutant)).toThrow();
  });

  it("refuses a record id that concatenates its parts without a separator", () => {
    const mutant: Ids = {
      ...realIds,
      record: (sourceId, kind, recordKey) => sha256Hex(`poi-record${sourceId}${kind}${recordKey}`),
    };
    expect(() => checkInjectivity(mutant)).toThrow();
    expect(() => checkIdVectors(mutant)).toThrow();
  });
});

describe("entityAliasRows", () => {
  it("writes no row when nothing changed, or when an entity only gained or lost members", () => {
    const before = [group("e1", "r1", "r2"), group("e2", "r3")];
    expect(entityAliasRows(before, before)).toEqual([]);
    expect(entityAliasRows(before, [group("e1", "r1", "r2", "r9"), group("e2", "r3")])).toEqual([]);
    expect(
      entityAliasRows(before, [group("e1", "r1"), group("e7", "r2"), group("e2", "r3")]),
    ).toEqual([]);
  });

  it("maps an entity whose anchor changed to its new id", () => {
    expect(entityAliasRows([group("e1", "r1", "r2")], [group("e9", "r0", "r1", "r2")])).toEqual([
      { oldEntityId: "e1", newEntityId: "e9", reason: "anchor-changed" },
    ]);
  });

  it("maps a merged entity to the one that absorbed it", () => {
    expect(
      entityAliasRows([group("e1", "r1"), group("e2", "r2")], [group("e1", "r1", "r2")]),
    ).toEqual([{ oldEntityId: "e2", newEntityId: "e1", reason: "merged" }]);
  });

  it("maps a split entity to every part, in byte order", () => {
    expect(
      entityAliasRows(
        [group("e1", "r1", "r2", "r3")],
        [group("e8", "r3"), group("e7", "r1", "r2")],
      ),
    ).toEqual([
      { oldEntityId: "e1", newEntityId: "e7", reason: "split" },
      { oldEntityId: "e1", newEntityId: "e8", reason: "split" },
    ]);
  });

  it("writes no row for an entity all of whose records are gone", () => {
    expect(entityAliasRows([group("e1", "r1")], [group("e2", "r2")])).toEqual([]);
  });

  it("does not depend on the order of entities or members", () => {
    const before = [group("e1", "r1", "r2", "r3"), group("e2", "r4"), group("e3", "r5")];
    const after = [group("e7", "r1", "r2"), group("e8", "r3"), group("e9", "r4", "r5")];
    const expected = entityAliasRows(before, after);
    expect(expected).toHaveLength(4);
    const random = seededRandom(3);
    const mix = (entities: EntityMembership[]) =>
      shuffled(entities, random).map((entity) => ({
        ...entity,
        memberRecordIds: shuffled(entity.memberRecordIds, random),
      }));
    for (let round = 0; round < 20; round++) {
      expect(entityAliasRows(mix(before), mix(after))).toEqual(expected);
    }
  });

  it("refuses a record that is in two entities", () => {
    expect(() => entityAliasRows([group("e1", "r1"), group("e2", "r1")], [])).toThrow(
      /two entities/,
    );
  });
});

describe("resolutionDigest", () => {
  const matches = [{ a: "r1", b: "r2", class: "verified" }];
  const entities = [{ entityId: "e2" }, { entityId: "e1" }];

  it("matches a hand-computed vector", () => {
    expect(resolutionDigest("v1", matches, entities)).toBe(DIGEST_VECTOR);
  });

  it("does not depend on row order or key order", () => {
    expect(resolutionDigest("v1", matches, entities.toReversed())).toBe(DIGEST_VECTOR);
    expect(resolutionDigest("v1", [{ class: "verified", b: "r2", a: "r1" }], entities)).toBe(
      DIGEST_VECTOR,
    );
  });

  it("changes with the rule-set version, a match and an entity", () => {
    expect(resolutionDigest("v2", matches, entities)).not.toBe(DIGEST_VECTOR);
    expect(resolutionDigest("v1", [{ ...matches[0], class: "rule-supported" }], entities)).not.toBe(
      DIGEST_VECTOR,
    );
    expect(resolutionDigest("v1", matches, [...entities, { entityId: "e3" }])).not.toBe(
      DIGEST_VECTOR,
    );
    // A match row is not an entity row.
    expect(resolutionDigest("v1", [], [...entities, ...matches])).not.toBe(DIGEST_VECTOR);
  });
});
