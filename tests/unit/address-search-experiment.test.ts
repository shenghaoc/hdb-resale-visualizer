// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import {
  ABBREVIATION_EXPANSIONS,
  HDB_TOWNS,
  QUERY_CLASSES,
  buildCorpus,
  buildQueries,
  type AddressRow,
  type SeedRow,
} from "../../scripts/experiments/address-search/corpus";
import {
  ADDRESS_INDEXES,
  ADDRESS_TABLES,
  KNN_ONLY,
  KNN_TIE_BREAK,
  applyThreshold,
  compareRanking,
  knnOverFetchStrategy,
  openAddressDatabase,
  oracleStatement,
  planShape,
  runRanking,
  thresholdFilterStrategy,
  type Ranked,
} from "../../scripts/experiments/address-search/method";
import { openProductionSuggest } from "../../scripts/experiments/address-search/production";
import { orderedTrigrams, wordSimilarity } from "../../scripts/experiments/address-search/trigram";
import { localizeTownName } from "../../src/shared/lib/i18n/domain";

/**
 * The method of the address search experiment (`scripts/experiments/address-search-trigram.ts`), pinned on a tiny
 * corpus in the same in-process PostgreSQL the experiment uses. It runs with the unit tests.
 *
 * A check that cannot fail proves nothing, so the comparison is also given answers that are wrong on purpose (the
 * oracle with another function, the oracle with no tie-break, a nearest-neighbour LIMIT with no re-rank, a
 * threshold filter) and must refuse each.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const K = 5;
const CORPUS_SIZE = 90;
const CORPUS_SEED = 7;
const QUERY_SEED = 11;
const QUERIES_PER_CLASS = 3;
/**
 * More blocks on one street than k, and more than 2k: the street's name scores 1 against every one of them.
 * PostgreSQL does not specify the order in which an index returns equal distances, and a GiST index of many pages
 * is built with random choices. This corpus fits in one index page, where the order is the same on every build.
 */
const TIE_STREET = "TIE ST 11";
const TIE_BLOCKS = 12;
const TIE_ROWS: SeedRow[] = Array.from({ length: TIE_BLOCKS }, (_, i) => ({
  addressKey: `bedok-${101 + i}-tie-st-11`,
  town: "BEDOK",
  block: String(101 + i),
  streetName: TIE_STREET,
}));
/** Shares trigrams with many addresses and reaches the default threshold (0.6) with none. */
const WEAK_QUERY = "BEDOK XYZZY PLUGH QWERTY";

const corpus = buildCorpus({ size: CORPUS_SIZE, seed: CORPUS_SEED, seedRows: TIE_ROWS });
const queries = buildQueries(corpus, { perClass: QUERIES_PER_CLASS, seed: QUERY_SEED });
const queryTexts = [...queries.map((query) => query.text), TIE_STREET, WEAK_QUERY];
const byteOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The exact answer with no database: every address scored in JavaScript, a total order, the first k. */
function bruteForce(query: string, rows: readonly AddressRow[] = corpus): Ranked[] {
  return rows
    .map((row) => ({ key: row.addressKey, score: wordSimilarity(query, row.address) }))
    .sort((a, b) => b.score - a.score || byteOrder(a.key, b.key))
    .slice(0, K);
}

/** Removes text that occurs exactly once in a statement. */
function without(statement: string, part: string): string {
  expect(statement.split(part)).toHaveLength(2);
  return statement.replace(part, "");
}
const TIE_BREAK = ', address_key COLLATE "C" ASC';
const ASCENDING = "address_ascending";
const DESCENDING = "address_descending";

let db: PGlite;
beforeAll(async () => {
  db = await openAddressDatabase(corpus);
  // The same rows stored in two opposite orders: an answer that depends on the stored order shows here.
  await db.exec(`
    CREATE TABLE ${ASCENDING} (address_key text NOT NULL, address text NOT NULL);
    INSERT INTO ${ASCENDING} SELECT * FROM ${ADDRESS_TABLES.plain} ORDER BY address_key COLLATE "C" ASC;
    CREATE TABLE ${DESCENDING} (address_key text NOT NULL, address text NOT NULL);
    INSERT INTO ${DESCENDING} SELECT * FROM ${ADDRESS_TABLES.plain} ORDER BY address_key COLLATE "C" DESC;`);
});
afterAll(async () => {
  await db.close();
});

describe("the corpus and the queries", () => {
  it("come from the seed alone", () => {
    const random = vi.spyOn(Math, "random").mockImplementation(() => {
      throw new Error("Math.random is not allowed");
    });
    try {
      const again = buildCorpus({ size: CORPUS_SIZE, seed: CORPUS_SEED, seedRows: TIE_ROWS });
      expect(again).toEqual(corpus);
      expect(buildQueries(again, { perClass: QUERIES_PER_CLASS, seed: QUERY_SEED })).toEqual(
        queries,
      );
      // The draw of the queries does not depend on the order of the corpus.
      expect(
        buildQueries(again.toReversed(), { perClass: QUERIES_PER_CLASS, seed: QUERY_SEED }),
      ).toEqual(queries);
      expect(
        buildCorpus({ size: CORPUS_SIZE, seed: CORPUS_SEED + 1, seedRows: TIE_ROWS }),
      ).not.toEqual(corpus);
    } finally {
      random.mockRestore();
    }
  });

  it("have the stated size, unique keys and only towns the app knows", () => {
    expect(corpus).toHaveLength(CORPUS_SIZE);
    expect(new Set(corpus.map((row) => row.addressKey)).size).toBe(CORPUS_SIZE);
    expect(corpus.filter((row) => row.streetName === TIE_STREET)).toHaveLength(TIE_BLOCKS);
    for (const row of corpus) expect(row.address).toBe(`${row.block} ${row.streetName}`);
    for (const town of HDB_TOWNS) expect(localizeTownName(town, "zh-SG"), town).not.toBe(town);
    expect(corpus.every((row) => (HDB_TOWNS as readonly string[]).includes(row.town))).toBe(true);
  });

  it("make each query class the way it says", () => {
    const byKey = new Map(corpus.map((row) => [row.addressKey, row]));
    const tokens = (text: string) => text.split(" ").sort();
    for (const queryClass of QUERY_CLASSES)
      expect(queries.filter((query) => query.queryClass === queryClass)).toHaveLength(
        QUERIES_PER_CLASS,
      );
    for (const query of queries) {
      const targets = query.intended.map((key) => byKey.get(key) as AddressRow);
      const [target] = targets as [AddressRow];
      expect(targets.length, query.text).toBeGreaterThan(0);
      switch (query.queryClass) {
        case "exact":
          expect(query.text).toBe(target.address);
          break;
        case "prefix":
          expect(query.text.length).toBeLessThan(target.address.length);
          expect(targets.map((row) => row.addressKey).sort()).toEqual(
            corpus
              .filter((row) => row.address.startsWith(query.text))
              .map((row) => row.addressKey)
              .sort(),
          );
          break;
        case "typo":
          expect(query.text).not.toBe(target.address);
          expect(query.text.startsWith(`${target.block} `)).toBe(true);
          expect(Math.abs(query.text.length - target.address.length)).toBeLessThanOrEqual(1);
          break;
        case "transposed":
          expect(query.text).not.toBe(target.address);
          expect(tokens(query.text)).toEqual(tokens(target.address));
          break;
        case "abbreviation":
          expect(query.text).not.toBe(target.address);
          expect(query.text.split(" ").filter((token) => token in ABBREVIATION_EXPANSIONS)).toEqual(
            [],
          );
          break;
        case "blk-prefix":
          expect(query.text).toBe(`BLK ${target.address}`);
          break;
        case "block-only":
          expect(targets.every((row) => row.block === query.text)).toBe(true);
          break;
        case "street-only":
          expect(targets.every((row) => row.streetName === query.text)).toBe(true);
          break;
      }
    }
  });
});

describe("the exact baseline", () => {
  it("splits text into pg_trgm's trigrams", async () => {
    for (const text of ["10D Bedok STH ave 2", "BLK 372 PASIR RIS CTRL", "a", ""]) {
      const { rows } = await db.query<{ trigrams: string[] }>("SELECT show_trgm($1) AS trigrams", [
        text,
      ]);
      expect([...new Set(orderedTrigrams(text))].sort(byteOrder), text).toEqual(
        [...(rows[0]?.trigrams ?? [])].sort(byteOrder),
      );
    }
  });

  it("is the brute-force ranking, and reads no index", async () => {
    for (const text of queryTexts) {
      const statement = oracleStatement(text, K);
      expect(await runRanking(db, statement), text).toEqual(bruteForce(text));
      expect(await planShape(db, statement)).toEqual({
        nodes: ["Limit", "Sort", "Seq Scan"],
        indexes: [],
      });
    }
  });

  it("refuses an oracle that scores with another function", async () => {
    const refused: string[] = [];
    for (const text of queryTexts) {
      const mutant = await runRanking(db, oracleStatement(text, K, "similarity"));
      if (!compareRanking(bruteForce(text), mutant).identical) refused.push(text);
    }
    expect(refused.length).toBeGreaterThan(0);
  });

  it("gives the same answer whatever order the rows are stored in; without its tie-break it does not", async () => {
    const expected = bruteForce(TIE_STREET);
    expect(expected.map((row) => row.score)).toEqual(Array.from({ length: K }, () => 1));
    for (const table of [ASCENDING, DESCENDING])
      expect(
        await runRanking(db, oracleStatement(TIE_STREET, K, "word_similarity", table)),
      ).toEqual(expected);

    const mutant = (table: string) =>
      runRanking(db, without(oracleStatement(TIE_STREET, K, "word_similarity", table), TIE_BREAK));
    const [first, second] = [await mutant(ASCENDING), await mutant(DESCENDING)];
    // Not a total order: the two stored orders give two answers, so at most one of them is the oracle's.
    expect(first).not.toEqual(second);
    const refused = [first, second].filter((answer) => !compareRanking(expected, answer).identical);
    expect(refused.length).toBeGreaterThan(0);
    for (const answer of refused) expect(compareRanking(expected, answer).sameScores).toBe(true);
  });
});

describe("the shortcuts against the oracle", () => {
  it("refuses a nearest-neighbour LIMIT k with no re-rank presented as exact", async () => {
    const expected = bruteForce(TIE_STREET);
    const knn = await runRanking(db, KNN_ONLY.statement(TIE_STREET, K));
    expect(await planShape(db, KNN_ONLY.statement(TIE_STREET, K))).toEqual({
      nodes: ["Limit", "Index Scan"],
      indexes: [ADDRESS_INDEXES.gist],
    });
    const disagreement = compareRanking(expected, knn);
    expect(disagreement.identical).toBe(false);
    // Every row it returns scores 1, as the oracle's rows do: it differs only in which tied rows it holds.
    expect(disagreement.sameScores).toBe(true);
    expect(disagreement.short).toBe(false);
  });

  it("agrees once the tie-break is in the order, or the over-fetch covers the tie group", async () => {
    for (const text of queryTexts) {
      const expected = bruteForce(text);
      expect(await runRanking(db, KNN_TIE_BREAK.statement(text, K)), text).toEqual(expected);
    }
    // 12 tied rows: 3k candidates hold them all, 2k do not.
    const covering = knnOverFetchStrategy(3);
    const partial = knnOverFetchStrategy(2);
    expect(await runRanking(db, covering.statement(TIE_STREET, K))).toEqual(bruteForce(TIE_STREET));
    const disagreement = compareRanking(
      bruteForce(TIE_STREET),
      await runRanking(db, partial.statement(TIE_STREET, K)),
    );
    expect(disagreement).toMatchObject({ identical: false, sameScores: true });
  });

  it("refuses a threshold filter presented as exact", async () => {
    const expected = bruteForce(WEAK_QUERY);
    expect(expected).toHaveLength(K);
    expect(expected[0]?.score).toBeGreaterThan(0);
    expect(expected[0]?.score).toBeLessThan(0.6);

    const atDefault = thresholdFilterStrategy(0.6);
    await applyThreshold(db, atDefault);
    const filtered = await runRanking(db, atDefault.statement(WEAK_QUERY, K));
    expect(compareRanking(expected, filtered)).toEqual({
      identical: false,
      missing: K,
      positionsDiffering: K,
      short: true,
      sameScores: false,
    });

    // Where k rows reach the threshold, the filter and the oracle agree.
    expect(await runRanking(db, atDefault.statement(TIE_STREET, K))).toEqual(
      bruteForce(TIE_STREET),
    );
    await applyThreshold(db, {});
  });
});

describe("compareRanking", () => {
  const oracle: Ranked[] = [
    { key: "a", score: 1 },
    { key: "b", score: 0.5 },
    { key: "c", score: 0.5 },
  ];
  it("tells an identical answer, a tie swap, a lost row and a short answer apart", () => {
    expect(compareRanking(oracle, oracle)).toEqual({
      identical: true,
      missing: 0,
      positionsDiffering: 0,
      short: false,
      sameScores: true,
    });
    expect(
      compareRanking(oracle, [
        { key: "a", score: 1 },
        { key: "c", score: 0.5 },
        { key: "d", score: 0.5 },
      ]),
    ).toEqual({
      identical: false,
      missing: 1,
      positionsDiffering: 2,
      short: false,
      sameScores: true,
    });
    expect(
      compareRanking(oracle, [
        { key: "b", score: 0.5 },
        { key: "c", score: 0.5 },
        { key: "e", score: 0.25 },
      ]),
    ).toEqual({
      identical: false,
      missing: 1,
      positionsDiffering: 3,
      short: false,
      sameScores: false,
    });
    expect(compareRanking(oracle, oracle.slice(0, 2))).toEqual({
      identical: false,
      missing: 1,
      positionsDiffering: 1,
      short: true,
      sameScores: false,
    });
  });
});

describe("the production reference", () => {
  it("is the shipped block suggestion: a stored address is found, a typo is not", async () => {
    const suggest = await openProductionSuggest(db, corpus);
    const target = corpus.find((row) => row.streetName !== TIE_STREET) as AddressRow;
    expect(await suggest(target.address)).toEqual([target.addressKey]);
    expect(await suggest(target.address.toLowerCase())).toEqual([target.addressKey]);
    expect(await suggest(`${target.address} X`)).toEqual([]);
    expect(await suggest(`BLK ${target.address}`)).toEqual([]);
    expect(await suggest(TIE_STREET)).toHaveLength(3);
  });
});
