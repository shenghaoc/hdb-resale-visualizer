/**
 * Address search experiment (geospatial programme, T5.1): trigram search over block addresses with exact
 * re-ranking, each shortcut compared with the exact baseline, plans inspected. One command writes the whole report
 * as Markdown:
 *
 *   vp run experiment:address-search /absolute/path/report.md
 *
 * With no path the report goes to standard output (after the task runner's own first line).
 *
 * It reads no network, no database but the in-process one, and nothing under `public/data/`. The report belongs
 * in a pull request description, not in the repository. The method is in `address-search/method.ts`; the corpus
 * and the query classes are in `address-search/corpus.ts`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { SUGGEST_TOTAL_CAP } from "../../functions/_lib/suggest";
import {
  QUERY_CLASSES,
  buildCorpus,
  buildQueries,
  type AddressQuery,
  type QueryClass,
  type SeedRow,
} from "./address-search/corpus";
import {
  ADDRESS_INDEXES,
  ADDRESS_TABLES,
  KNN_ONLY,
  KNN_TIE_BREAK,
  ORACLE_FUNCTION,
  SIMILARITY_FUNCTIONS,
  applyThreshold,
  compareRanking,
  explainAnalyze,
  knnOverFetchStrategy,
  knnWholeStringStrategy,
  openAddressDatabase,
  oracleStatement,
  planShape,
  runRanking,
  sqlLiteral,
  thresholdFilterStrategy,
  toReal,
  type Disagreement,
  type Ranked,
  type SimilarityFunction,
  type Strategy,
} from "./address-search/method";
import { PRODUCTION_BLOCK_SUGGESTIONS, openProductionSuggest } from "./address-search/production";
import { wordSimilarity } from "./address-search/trigram";

/** The order of magnitude of the published block list. */
const CORPUS_SIZE = 10_000;
const CORPUS_SEED = 20_261_210;
const QUERY_SEED = 5_100;
const QUERIES_PER_CLASS = 60;
/** The most suggestions one answer holds. */
const K = SUGGEST_TOTAL_CAP;
const THRESHOLDS = [0.6, 0.5, 0.4, 0.3] as const;
const OVER_FETCH_MULTIPLES = [2, 5, 20] as const;
const WHOLE_STRING_MULTIPLES = [5, 20] as const;
/** Addresses each query is scored against in JavaScript, to check the SQL function against its definition. */
const BRUTE_FORCE_SAMPLE = 200;
const PLAN_CLASSES: readonly QueryClass[] = ["typo", "street-only"];
const FIXTURE_BLOCKS = "tests/fixtures/public-data/block-summaries.json";

const STRATEGIES: readonly Strategy[] = [
  ...THRESHOLDS.map(thresholdFilterStrategy),
  KNN_ONLY,
  KNN_TIE_BREAK,
  ...OVER_FETCH_MULTIPLES.map(knnOverFetchStrategy),
  ...WHOLE_STRING_MULTIPLES.map(knnWholeStringStrategy),
];
const PLAN_STRATEGY_IDS = new Set([
  thresholdFilterStrategy(THRESHOLDS[0]).id,
  thresholdFilterStrategy(THRESHOLDS[3]).id,
  knnWholeStringStrategy(WHOLE_STRING_MULTIPLES[0]).id,
  KNN_ONLY.id,
  KNN_TIE_BREAK.id,
  knnOverFetchStrategy(OVER_FETCH_MULTIPLES[1]).id,
]);

const out: string[] = [];
const say = (...lines: string[]) => out.push(...lines);
const progress = (text: string) => process.stderr.write(`${text}\n`);
const table = (headers: string[], rows: (string | number)[][]) =>
  say(
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
    "",
  );
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: number[]) => (values.length ? sum(values) / values.length : 0);
const percentile = (values: number[], share: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
};
const of = (count: number, total: number) => `${count}/${total}`;
const hits = (query: AddressQuery, keys: readonly string[]) => {
  const intended = new Set(query.intended);
  return keys.some((key) => intended.has(key));
};
/** `first · anywhere`: the queries whose first row is an intended address, and those with one in any row. */
const intendedFirstAndAnywhere = (pairs: readonly (readonly [AddressQuery, readonly string[]])[]) =>
  `${pairs.filter(([query, keys]) => hits(query, keys.slice(0, 1))).length} · ${pairs.filter(([query, keys]) => hits(query, keys)).length}`;
const byClass = <T>(queries: readonly AddressQuery[], values: readonly T[], wanted: QueryClass) =>
  values.filter((_, i) => queries[i]?.queryClass === wanted);

function fixtureRows(): SeedRow[] {
  const blocks = JSON.parse(readFileSync(join(process.cwd(), FIXTURE_BLOCKS), "utf8")) as {
    addressKey: string;
    town: string;
    block: string;
    streetName: string;
  }[];
  return blocks.map(({ addressKey, town, block, streetName }) => ({
    addressKey,
    town,
    block,
    streetName,
  }));
}

function disagreementRow(label: string, queries: AddressQuery[], results: Outcome[]) {
  const differing = results.filter((result) => !result.disagreement.identical);
  const missing = results.map((result) => result.disagreement.missing);
  const positions = results.map((result) => result.disagreement.positionsDiffering);
  return [
    label,
    results.length,
    differing.length,
    results.filter((result) => result.disagreement.missing > 0).length,
    differing.filter((result) => result.disagreement.sameScores).length,
    results.filter((result) => !result.disagreement.sameScores).length,
    results.filter((result) => result.disagreement.short).length,
    `${mean(missing).toFixed(2)} / ${Math.max(0, ...missing)}`,
    `${mean(positions).toFixed(2)} / ${Math.max(0, ...positions)}`,
    of(
      results.filter((result, i) => hits(queries[i] as AddressQuery, result.keys)).length,
      results.length,
    ),
  ];
}
const DISAGREEMENT_HEADERS = [
  "queries",
  "differ at all",
  "top-k set differs",
  "differ in ties only",
  "score lost",
  "fewer than k rows",
  "missing oracle rows (mean / max)",
  "positions differing (mean / max)",
  `intended in top ${K}`,
];

type Outcome = { keys: string[]; disagreement: Disagreement; milliseconds: number; plan: string };

const corpus = buildCorpus({ size: CORPUS_SIZE, seed: CORPUS_SEED, seedRows: fixtureRows() });
const queries = buildQueries(corpus, { perClass: QUERIES_PER_CLASS, seed: QUERY_SEED });
const db = await openAddressDatabase(corpus);
const productionSuggest = await openProductionSuggest(db, corpus);
const one = async <Row>(statement: string) => (await db.query<Row>(statement)).rows;

// ── What ran, and on what ──────────────────────────────────────────────────────────────────────────────────────
const [versions] = await one<{ version: string; trgm: string }>(
  "SELECT version(), (SELECT extversion FROM pg_extension WHERE extname = 'pg_trgm') AS trgm",
);
const operatorClasses = await one<{ name: string }>(
  "SELECT opcname || ' (' || amname || ')' AS name FROM pg_opclass JOIN pg_am ON pg_am.oid = opcmethod WHERE opcname LIKE '%trgm%' ORDER BY 1",
);
const operators = await one<{ name: string }>(
  "SELECT oprname AS name FROM pg_operator JOIN pg_depend ON objid = pg_operator.oid AND classid = 'pg_operator'::regclass JOIN pg_extension ON pg_extension.oid = refobjid WHERE extname = 'pg_trgm' ORDER BY 1",
);
const thresholds = await one<{ name: string; setting: string }>(
  "SELECT name, setting FROM pg_settings WHERE name LIKE 'pg_trgm.%' ORDER BY 1",
);
say(
  "## Address search experiment: generated report",
  "",
  `- Engine: ${versions?.version}; pg_trgm ${versions?.trgm}; Node ${process.version}; ${process.platform} ${process.arch}; ${cpus()[0]?.model ?? "unknown CPU"}.`,
  `- Trigram operator classes in this build: ${operatorClasses.map((row) => row.name).join(", ")}. Operators: ${operators.map((row) => `\`${row.name}\``).join(" ")}. Defaults: ${thresholds.map((row) => `${row.name} = ${row.setting}`).join(", ")}.`,
  `- Corpus: ${corpus.length} addresses (\`<block> <street>\`) on ${new Set(corpus.map((row) => row.streetName)).size} streets, seed ${CORPUS_SEED}. SYNTHETIC: ${fixtureRows().length} blocks are the checked-in fixture (\`${FIXTURE_BLOCKS}\`); every other street is built from a checked-in town name and HDB's street abbreviations, and every other block number is drawn from the seed.`,
  `- Queries: ${QUERIES_PER_CLASS} per class, ${queries.length} in all, seed ${QUERY_SEED}. k = ${K}.`,
  `- Oracle: \`${oracleStatement("<query>", K)}\` on a table with no index.`,
  "",
);

// ── The oracle, the other two similarity functions, and the JavaScript check ───────────────────────────────────
progress("oracle");
const exact = new Map<SimilarityFunction, Ranked[][]>();
const oracleMilliseconds: number[] = [];
for (const similarity of SIMILARITY_FUNCTIONS) {
  const rankings: Ranked[][] = [];
  for (const query of queries) {
    const started = performance.now();
    rankings.push(await runRanking(db, oracleStatement(query.text, K, similarity)));
    if (similarity === ORACLE_FUNCTION) oracleMilliseconds.push(performance.now() - started);
  }
  exact.set(similarity, rankings);
}
const oracle = exact.get(ORACLE_FUNCTION) as Ranked[][];

progress("brute force");
const sample = corpus.slice(0, BRUTE_FORCE_SAMPLE);
await db.query(
  `CREATE TABLE address_sample AS SELECT item ->> 'address' AS address FROM jsonb_array_elements($1::jsonb) AS input(item)`,
  [JSON.stringify(sample)],
);
let pairs = 0;
let unequal = 0;
for (const query of queries) {
  const scored = await db.query<{ address: string; score: number }>(
    `SELECT address, ${ORACLE_FUNCTION}($1, address) AS score FROM address_sample`,
    [query.text],
  );
  for (const row of scored.rows) {
    pairs++;
    if (toReal(row.score) !== wordSimilarity(query.text, row.address)) unequal++;
  }
}
say(
  "### The oracle's function against its definition",
  "",
  `\`${ORACLE_FUNCTION}(query, address)\` in SQL against a brute-force JavaScript calculation that tries every extent of the address's trigrams: ${pairs} pairs (${queries.length} queries by the first ${sample.length} addresses), ${unequal} unequal.`,
  "",
  "### The three similarity functions: where the exact ranking puts the intended address",
  "",
  `Each column is an exact ranking (every row scored, the same tie-break) with one function. "Intended" is the address the query was made from, or any address of the block number, street or prefix it names. Each cell is \`first · in the top ${K}\`, of ${QUERIES_PER_CLASS} queries.`,
  "",
);
table(
  ["class", ...SIMILARITY_FUNCTIONS.map((name) => `\`${name}\``)],
  QUERY_CLASSES.map((queryClass) => [
    queryClass,
    ...SIMILARITY_FUNCTIONS.map((similarity) => {
      const rankings = exact.get(similarity) as Ranked[][];
      return intendedFirstAndAnywhere(
        queries.flatMap((query, i) =>
          query.queryClass === queryClass
            ? [[query, (rankings[i] as Ranked[]).map((row) => row.key)] as const]
            : [],
        ),
      );
    }),
  ]),
);

// ── Ties at the cut ───────────────────────────────────────────────────────────────────────────────────────────
progress("ties");
const atOrAboveCut: number[] = [];
for (const [i, query] of queries.entries()) {
  const last = (oracle[i] as Ranked[]).at(-1) as Ranked;
  const [row] = await one<{ rows: number }>(
    `SELECT count(*)::integer AS rows FROM ${ADDRESS_TABLES.plain} WHERE ${ORACLE_FUNCTION}(${sqlLiteral(query.text)}, address) >= ${last.score}::real`,
  );
  atOrAboveCut.push(row?.rows ?? 0);
}
say(
  "### Ties at the cut",
  "",
  `Rows that score at least as much as the oracle's row ${K}. More than ${K} means the cut falls inside a group of equal scores, and only the tie-break decides which of them are in the answer.`,
  "",
);
table(
  ["class", "queries", `cut inside a tie group`, "rows at or above the cut (median / max)"],
  QUERY_CLASSES.map((queryClass) => {
    const counts = byClass(queries, atOrAboveCut, queryClass);
    return [
      queryClass,
      counts.length,
      counts.filter((count) => count > K).length,
      `${percentile(counts, 0.5)} / ${Math.max(...counts)}`,
    ];
  }),
);

// ── The shortcuts ─────────────────────────────────────────────────────────────────────────────────────────────
const outcomes = new Map<string, Outcome[]>();
for (const strategy of STRATEGIES) {
  progress(strategy.id);
  await applyThreshold(db, strategy);
  const results: Outcome[] = [];
  for (const [i, query] of queries.entries()) {
    const statement = strategy.statement(query.text, K);
    const started = performance.now();
    const ranking = await runRanking(db, statement);
    const milliseconds = performance.now() - started;
    const shape = await planShape(db, statement);
    results.push({
      keys: ranking.map((row) => row.key),
      disagreement: compareRanking(oracle[i] as Ranked[], ranking),
      milliseconds,
      plan: `${shape.nodes.join(" > ")}${shape.indexes.length ? ` [${shape.indexes.join(", ")}]` : ""}`,
    });
  }
  outcomes.set(strategy.id, results);
}
await applyThreshold(db, {});

// ── The same statements on a rebuilt index ────────────────────────────────────────────────────────────────────
progress("rebuild");
await db.exec(`REINDEX INDEX ${ADDRESS_INDEXES.gist}`);
const REBUILT: readonly Strategy[] = [KNN_ONLY, KNN_TIE_BREAK];
const changedByRebuild = new Map<string, boolean[]>();
for (const strategy of REBUILT) {
  const before = outcomes.get(strategy.id) as Outcome[];
  const changed: boolean[] = [];
  for (const [i, query] of queries.entries()) {
    const ranking = await runRanking(db, strategy.statement(query.text, K));
    changed.push(ranking.map((row) => row.key).join("\n") !== before[i]?.keys.join("\n"));
  }
  changedByRebuild.set(strategy.id, changed);
}

say(
  "### Disagreement with the oracle, all classes",
  "",
  ...STRATEGIES.map((strategy) => `- **${strategy.id}**: ${strategy.description}.`),
  "",
  `"Differ in ties only": the answer differs, but its exact scores are the oracle's (other rows of an equal-score group, or another order of them). "Score lost": the answer lacks a row that scores higher than one it holds, or has fewer rows.`,
  "",
);
table(
  ["strategy", ...DISAGREEMENT_HEADERS],
  STRATEGIES.map((strategy) =>
    disagreementRow(strategy.id, queries, outcomes.get(strategy.id) as Outcome[]),
  ),
);
say(
  "### The same statement after `REINDEX`",
  "",
  `The GiST index was rebuilt from the same rows and each statement run again. A cell counts the queries whose answer (keys, in order) is not the answer before the rebuild. An answer that changes when its index is rebuilt is not a function of the data, so the counts above for every \`knn\` strategy without the key in its ORDER BY differ from run to run of this report; the oracle, the filters and \`${KNN_TIE_BREAK.id}\` do not.`,
  "",
);
table(
  ["class", ...REBUILT.map((strategy) => strategy.id)],
  [...QUERY_CLASSES, "all" as const].map((queryClass) => [
    queryClass,
    ...REBUILT.map((strategy) => {
      const changed = changedByRebuild.get(strategy.id) as boolean[];
      const inClass = queryClass === "all" ? changed : byClass(queries, changed, queryClass);
      return of(inClass.filter(Boolean).length, inClass.length);
    }),
  ]),
);
say("### Disagreement with the oracle, by query class", "");
for (const strategy of STRATEGIES) {
  say(`<details><summary>${strategy.id}</summary>`, "");
  table(
    ["class", ...DISAGREEMENT_HEADERS],
    QUERY_CLASSES.map((queryClass) =>
      disagreementRow(
        queryClass,
        queries.filter((query) => query.queryClass === queryClass),
        byClass(queries, outcomes.get(strategy.id) as Outcome[], queryClass),
      ),
    ),
  );
  say("</details>", "");
}

say(
  "### Plans the planner chose",
  "",
  `The plan of every statement run (\`EXPLAIN (FORMAT JSON)\`), grouped by shape. An index in brackets is one the plan uses.`,
  "",
);
table(
  ["strategy", "plan", "queries", "classes"],
  STRATEGIES.flatMap((strategy) => {
    const results = outcomes.get(strategy.id) as Outcome[];
    return [...new Set(results.map((result) => result.plan))].sort().map((plan) => {
      const classes = QUERY_CLASSES.map((queryClass) => {
        const count = byClass(queries, results, queryClass).filter(
          (result) => result.plan === plan,
        ).length;
        return count ? `${queryClass} ${count}` : null;
      }).filter((entry) => entry !== null);
      return [
        strategy.id,
        plan,
        results.filter((result) => result.plan === plan).length,
        classes.join(", "),
      ];
    });
  }),
);

say(
  "### Time per statement (indicative only)",
  "",
  "Wall time of one statement in PGlite (PostgreSQL compiled to WebAssembly, one process, warm, shared machine). It is not a Neon, Hyperdrive or edge timing and says nothing about them.",
  "",
);
table(
  ["strategy", "median ms", "p95 ms"],
  [
    ["oracle (sequential scan)", oracleMilliseconds] as const,
    ...STRATEGIES.map(
      (strategy) =>
        [
          strategy.id,
          (outcomes.get(strategy.id) as Outcome[]).map((result) => result.milliseconds),
        ] as const,
    ),
  ].map(([label, times]) => [
    label,
    percentile(times, 0.5).toFixed(1),
    percentile(times, 0.95).toFixed(1),
  ]),
);

// ── The production ranking, as a reference ────────────────────────────────────────────────────────────────────
progress("production");
const productionRows: (string | number)[][] = [];
for (const queryClass of QUERY_CLASSES) {
  let answered = 0;
  const productionAnswers: [AddressQuery, string[]][] = [];
  const oracleAnswers: [AddressQuery, string[]][] = [];
  const disagreements: Disagreement[] = [];
  for (const [i, query] of queries.entries()) {
    if (query.queryClass !== queryClass) continue;
    const keys = await productionSuggest(query.text);
    const scored = await db.query<{ key: string; score: number }>(
      `SELECT address_key AS key, ${ORACLE_FUNCTION}($1, address) AS score FROM ${ADDRESS_TABLES.plain} WHERE address_key = ANY($2::text[])`,
      [query.text, keys],
    );
    const scores = new Map(scored.rows.map((row) => [row.key, toReal(row.score)]));
    const top = (oracle[i] as Ranked[]).slice(0, PRODUCTION_BLOCK_SUGGESTIONS);
    if (keys.length) answered++;
    productionAnswers.push([query, keys]);
    oracleAnswers.push([query, top.map((row) => row.key)]);
    disagreements.push(
      compareRanking(
        top,
        keys.map((key) => ({ key, score: scores.get(key) ?? Number.NaN })),
      ),
    );
  }
  productionRows.push([
    queryClass,
    disagreements.length,
    answered,
    disagreements.filter((result) => result.short).length,
    intendedFirstAndAnywhere(productionAnswers),
    intendedFirstAndAnywhere(oracleAnswers),
    disagreements.filter((result) => result.identical).length,
    disagreements.filter((result) => result.missing > 0).length,
    mean(disagreements.map((result) => result.missing)).toFixed(2),
  ]);
}
say(
  `### The production suggest ranking, as a reference (k = ${PRODUCTION_BLOCK_SUGGESTIONS})`,
  "",
  `The block group of \`/api/suggest\` from the shipped code on the same corpus: prefix matches of \`<block> <street>\` first, then substring matches, at most ${PRODUCTION_BLOCK_SUGGESTIONS} blocks. It is compared with the oracle's first ${PRODUCTION_BLOCK_SUGGESTIONS}. The endpoint also answers with towns and streets, which this does not count.`,
  "",
);
table(
  [
    "class",
    "queries",
    "production gives a block",
    `production gives fewer than ${PRODUCTION_BLOCK_SUGGESTIONS}`,
    `intended, production (first · in the ${PRODUCTION_BLOCK_SUGGESTIONS})`,
    `intended, oracle (first · in the ${PRODUCTION_BLOCK_SUGGESTIONS})`,
    "identical to the oracle",
    "top-k set differs",
    "missing oracle rows (mean)",
  ],
  productionRows,
);

// ── Plans ─────────────────────────────────────────────────────────────────────────────────────────────────────
progress("plans");
say("### `EXPLAIN (ANALYZE, BUFFERS)`", "");
for (const queryClass of PLAN_CLASSES) {
  const query = queries.find((candidate) => candidate.queryClass === queryClass) as AddressQuery;
  const plans: [string, Pick<Strategy, "threshold">, string][] = [
    ["oracle", {}, oracleStatement(query.text, K)],
    ...STRATEGIES.filter((strategy) => PLAN_STRATEGY_IDS.has(strategy.id)).map(
      (strategy): [string, Pick<Strategy, "threshold">, string] => [
        strategy.id,
        strategy,
        strategy.statement(query.text, K),
      ],
    ),
  ];
  for (const [label, setting, statement] of plans) {
    await applyThreshold(db, setting);
    say(
      `<details><summary>${label}, ${queryClass} query <code>${query.text}</code></summary>`,
      "",
      "```",
      statement,
      "",
      await explainAnalyze(db, statement),
      "```",
      "",
      "</details>",
      "",
    );
  }
}

say(
  "### Limits",
  "",
  "- The corpus is synthetic. Its streets share long stems and its block numbers cluster by neighbourhood, like HDB's, but the real street list is more varied; the size of tie groups and the share of rows a filter passes follow the corpus.",
  "- The queries are generated edits of corpus addresses, not what users type.",
  "- Disagreement counts and plan shapes are the result. They transfer only as far as the corpus and the planner statistics do. Times do not transfer at all.",
  "",
);
await db.close();
const [outputPath] = process.argv.slice(2);
if (outputPath) writeFileSync(outputPath, `${out.join("\n")}\n`);
else process.stdout.write(`${out.join("\n")}\n`);
