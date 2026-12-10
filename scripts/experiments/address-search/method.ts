/**
 * The method of the address search experiment (geospatial programme, T5.1), on PostgreSQL in process (PGlite) with
 * pg_trgm: an exact baseline, the shortcuts compared with it, and the comparison.
 *
 * The baseline (the oracle) scores EVERY address with `word_similarity(query, address)` on a table that has no
 * index at all, orders by score and then by address key in byte order, and takes the first k. `word_similarity`
 * is the function because a typed query is a fragment of an address: it compares the query's trigrams with the
 * best continuous extent of the address, so the rest of the address does not count against a partial query.
 * `similarity` counts it against; `strict_word_similarity` wants the extent to end on word boundaries, which a
 * half-typed word does not. A shortcut is a candidate generator, never the decision (`design.md` 1.3): each one
 * reports its disagreement with the oracle.
 */
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

export const ADDRESS_TABLES = {
  /** No index: the oracle reads this one. */
  plain: "address_plain",
  gin: "address_gin",
  gist: "address_gist",
} as const;
export const ADDRESS_INDEXES = {
  gin: "address_gin_trgm",
  gist: "address_gist_trgm",
} as const;
export const SIMILARITY_FUNCTIONS = [
  "similarity",
  "word_similarity",
  "strict_word_similarity",
] as const;
export type SimilarityFunction = (typeof SIMILARITY_FUNCTIONS)[number];
export const ORACLE_FUNCTION: SimilarityFunction = "word_similarity";
/** pg_trgm's default `pg_trgm.word_similarity_threshold`, the limit the `<%` operator applies. */
export const DEFAULT_WORD_SIMILARITY_THRESHOLD = 0.6;
/** Text is compared byte by byte, whatever the database locale. */
const BYTE_ORDER = 'COLLATE "C"';

export type AddressRecord = { addressKey: string; address: string };
export type Ranked = { key: string; score: number };

/** A SQL string literal. Statements carry the query as a literal so that the plan explained is the plan run. */
export const sqlLiteral = (text: string) => `'${text.replaceAll("'", "''")}'`;

/**
 * A database with the three address tables, each holding `records` in the order given: one bare, one with a GIN
 * and one with a GiST trigram index. Keys must be unique; no table has a primary key, so the bare table offers
 * the planner nothing but a sequential scan.
 */
export async function openAddressDatabase(records: readonly AddressRecord[]): Promise<PGlite> {
  if (new Set(records.map((record) => record.addressKey)).size !== records.length)
    throw new Error("Address keys must be unique.");
  const db = new PGlite({ extensions: { pg_trgm } });
  await db.exec("CREATE EXTENSION pg_trgm");
  for (const table of Object.values(ADDRESS_TABLES))
    await db.exec(`CREATE TABLE ${table} (address_key text NOT NULL, address text NOT NULL)`);
  await db.query(
    `INSERT INTO ${ADDRESS_TABLES.plain} (address_key, address)
     SELECT item ->> 'addressKey', item ->> 'address'
     FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS input(item, position) ORDER BY position`,
    [JSON.stringify(records)],
  );
  for (const table of [ADDRESS_TABLES.gin, ADDRESS_TABLES.gist])
    await db.exec(`INSERT INTO ${table} SELECT address_key, address FROM ${ADDRESS_TABLES.plain}`);
  await db.exec(`
    CREATE INDEX ${ADDRESS_INDEXES.gin} ON ${ADDRESS_TABLES.gin} USING gin (address gin_trgm_ops);
    CREATE INDEX ${ADDRESS_INDEXES.gist} ON ${ADDRESS_TABLES.gist} USING gist (address gist_trgm_ops);
    ANALYZE;`);
  return db;
}

/** The exact baseline: every row scored, no threshold, a total order. */
export function oracleStatement(
  query: string,
  k: number,
  similarity: SimilarityFunction = ORACLE_FUNCTION,
  table: string = ADDRESS_TABLES.plain,
): string {
  return `SELECT address_key AS key, ${similarity}(${sqlLiteral(query)}, address) AS score FROM ${table} ORDER BY score DESC, address_key ${BYTE_ORDER} ASC LIMIT ${k}`;
}

export type Strategy = {
  id: string;
  description: string;
  /** The `pg_trgm.word_similarity_threshold` the statement runs under, when it uses `<%`. */
  threshold?: number;
  statement: (query: string, k: number) => string;
};

const exactScore = (query: string) => `${ORACLE_FUNCTION}(${sqlLiteral(query)}, address)`;

/** (a) The `<%` filter, served by the GIN index when the planner chooses it, then the exact order. */
export function thresholdFilterStrategy(threshold: number): Strategy {
  return {
    id: `filter ${threshold.toFixed(1)}`,
    description: `\`query <% address\` at word_similarity_threshold ${threshold.toFixed(1)} on the GIN table, then exact re-rank`,
    threshold,
    statement: (query, k) =>
      `SELECT address_key AS key, ${exactScore(query)} AS score FROM ${ADDRESS_TABLES.gin} WHERE ${sqlLiteral(query)} <% address ORDER BY score DESC, address_key ${BYTE_ORDER} ASC LIMIT ${k}`,
  };
}

/** (b) GiST nearest-neighbour order with LIMIT k and nothing else: the index's order is the answer. */
export const KNN_ONLY: Strategy = {
  id: "knn k",
  description: "GiST `address <->> query` order, LIMIT k, no re-rank",
  statement: (query, k) =>
    `SELECT address_key AS key, ${exactScore(query)} AS score FROM ${ADDRESS_TABLES.gist} ORDER BY address <->> ${sqlLiteral(query)} LIMIT ${k}`,
};

/** (b) The nearest-neighbour order with the oracle's tie-break added to the ORDER BY. */
export const KNN_TIE_BREAK: Strategy = {
  id: "knn k, key",
  description: "GiST `address <->> query` order, then address key in byte order, LIMIT k",
  statement: (query, k) =>
    `SELECT address_key AS key, ${exactScore(query)} AS score FROM ${ADDRESS_TABLES.gist} ORDER BY address <->> ${sqlLiteral(query)}, address_key ${BYTE_ORDER} ASC LIMIT ${k}`,
};

/** (b) The nearest k·m rows as candidates, then the exact order. */
export function knnOverFetchStrategy(multiple: number): Strategy {
  return {
    id: `knn k·${multiple}`,
    description: `GiST \`address <->> query\` order, LIMIT k·${multiple}, then exact re-rank`,
    statement: (query, k) =>
      `SELECT address_key AS key, ${exactScore(query)} AS score FROM (SELECT address_key, address FROM ${ADDRESS_TABLES.gist} ORDER BY address <->> ${sqlLiteral(query)} LIMIT ${k * multiple}) AS candidates ORDER BY score DESC, address_key ${BYTE_ORDER} ASC LIMIT ${k}`,
  };
}

/**
 * (b) The nearest k·m rows by ANOTHER distance, `<->` (one minus `similarity` of the whole strings), as candidates,
 * then the exact order. Unlike `<->>`, this order is not the oracle's order, so it can lose a row outright.
 */
export function knnWholeStringStrategy(multiple: number): Strategy {
  return {
    id: `knn <-> k·${multiple}`,
    description: `GiST \`address <-> query\` order (whole-string similarity), LIMIT k·${multiple}, then exact re-rank`,
    statement: (query, k) =>
      `SELECT address_key AS key, ${exactScore(query)} AS score FROM (SELECT address_key, address FROM ${ADDRESS_TABLES.gist} ORDER BY address <-> ${sqlLiteral(query)} LIMIT ${k * multiple}) AS candidates ORDER BY score DESC, address_key ${BYTE_ORDER} ASC LIMIT ${k}`,
  };
}

/** Sets the session threshold a strategy runs under; the default for a strategy that names none. */
export async function applyThreshold(db: PGlite, strategy: Pick<Strategy, "threshold">) {
  await db.exec(
    `SET pg_trgm.word_similarity_threshold = ${strategy.threshold ?? DEFAULT_WORD_SIMILARITY_THRESHOLD}`,
  );
}

/**
 * A PostgreSQL `real` as the driver returns it (the shortest decimal text, read as a double), as the 32-bit value
 * it stands for. Scores are compared for equality, so both sides must be the same kind of number.
 */
export const toReal = (value: unknown) => Math.fround(Number(value));

export async function runRanking(db: PGlite, statement: string): Promise<Ranked[]> {
  const { rows } = await db.query<{ key: string; score: number }>(statement);
  return rows.map((row) => ({ key: row.key, score: toReal(row.score) }));
}

export type Disagreement = {
  /** The same keys in the same order. */
  identical: boolean;
  /** Oracle keys the candidate does not have (the top-k set difference). */
  missing: number;
  /** Positions of the oracle's list at which the candidate has another key, or none. */
  positionsDiffering: number;
  /** The candidate has fewer rows than the oracle. */
  short: boolean;
  /**
   * The candidate's exact scores are the oracle's: it differs only in WHICH of several equally scored rows it
   * holds, or in their order. When false, the candidate lost a row that scores higher than one it kept.
   */
  sameScores: boolean;
};

/** How a candidate's top-k differs from the oracle's. Both carry exact scores. */
export function compareRanking(
  oracle: readonly Ranked[],
  candidate: readonly Ranked[],
): Disagreement {
  const candidateKeys = new Set(candidate.map((row) => row.key));
  const descending = (rows: readonly Ranked[]) =>
    rows.map((row) => row.score).sort((a, b) => b - a);
  const candidateScores = descending(candidate);
  const positionsDiffering = oracle.filter((row, i) => candidate[i]?.key !== row.key).length;
  return {
    identical: positionsDiffering === 0 && candidate.length === oracle.length,
    missing: oracle.filter((row) => !candidateKeys.has(row.key)).length,
    positionsDiffering,
    short: candidate.length < oracle.length,
    sameScores:
      candidate.length === oracle.length &&
      descending(oracle).every((score, i) => score === candidateScores[i]),
  };
}

type PlanNode = { "Node Type": string; "Index Name"?: string; Plans?: PlanNode[] };

/** The node types and index names of the plan the planner chooses for `statement` (not executed). */
export async function planShape(
  db: PGlite,
  statement: string,
): Promise<{ nodes: string[]; indexes: string[] }> {
  const { rows } = await db.query<{ "QUERY PLAN": unknown }>(`EXPLAIN (FORMAT JSON) ${statement}`);
  const raw = rows[0]?.["QUERY PLAN"];
  const [root] = (typeof raw === "string" ? JSON.parse(raw) : raw) as [{ Plan: PlanNode }];
  const nodes: string[] = [];
  const indexes: string[] = [];
  const visit = (node: PlanNode) => {
    nodes.push(node["Node Type"]);
    if (node["Index Name"]) indexes.push(node["Index Name"]);
    node.Plans?.forEach(visit);
  };
  visit(root.Plan);
  return { nodes, indexes };
}

/** `EXPLAIN (ANALYZE, BUFFERS)` of `statement`, as text. */
export async function explainAnalyze(db: PGlite, statement: string): Promise<string> {
  const { rows } = await db.query<{ "QUERY PLAN": string }>(
    `EXPLAIN (ANALYZE, BUFFERS) ${statement}`,
  );
  return rows.map((row) => row["QUERY PLAN"]).join("\n");
}
