import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vite-plus/test";

/**
 * `shared/poi/` is pure logic (.kiro/specs/poi-source-integration, design section 1): no I/O, no database, no
 * network and no application code. This guard reads the source text of every file under it, and of every file those
 * files import, and fails on anything else.
 */

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const SHARED_DIR = join(REPO_ROOT, "shared");
const POI_DIR = join(SHARED_DIR, "poi");

/** `import ... from "x"`, `export ... from "x"`, `import "x"`, `import("x")` and `require("x")`. */
const MODULE_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(["'])([^"']+)\1/g;

/** Globals that reach the network, the file system, the process or the clock. */
const FORBIDDEN_GLOBALS: [name: string, pattern: RegExp][] = [
  ["fetch", /\bfetch\s*\(/],
  ["XMLHttpRequest", /\bXMLHttpRequest\b/],
  ["WebSocket", /\bWebSocket\b/],
  ["process", /\bprocess\s*\./],
  ["Deno", /\bDeno\s*\./],
  ["Date.now", /\bDate\s*\.\s*now\b/],
  ["Math.random", /\bMath\s*\.\s*random\b/],
];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function resolveImport(base: string): string | null {
  return [`${base}.ts`, join(base, "index.ts"), base].find((path) => existsSync(path)) ?? null;
}

function isInside(directory: string, file: string): boolean {
  return file.startsWith(directory + sep);
}

type Finding = { violations: string[]; imports: string[] };

/** The violations of one file, and the files under `shared/` that it imports. */
function inspect(file: string, source: string): Finding {
  const code = stripComments(source);
  const violations: string[] = [];
  const imports: string[] = [];
  for (const [name, pattern] of FORBIDDEN_GLOBALS) {
    if (pattern.test(code)) violations.push(`uses ${name}`);
  }
  for (const match of code.matchAll(MODULE_SPECIFIER)) {
    const specifier = match[2];
    if (!specifier.startsWith(".")) {
      // Every package, Node built-in and path alias: there is no allowed one.
      violations.push(`imports "${specifier}"`);
      continue;
    }
    const base = resolve(dirname(file), specifier);
    if (!isInside(SHARED_DIR, base)) {
      violations.push(`imports "${specifier}" outside shared/`);
      continue;
    }
    const target = resolveImport(base);
    if (target === null) violations.push(`imports "${specifier}", which does not resolve`);
    else imports.push(target);
  }
  return { violations, imports };
}

function poiFiles(): string[] {
  return readdirSync(POI_DIR, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .map((name) => join(POI_DIR, name))
    .sort();
}

/** Every violation reachable from `shared/poi/`, as `file: violation`. */
function violationsOfTree(read: (file: string) => string = (file) => readFileSync(file, "utf8")) {
  const seen = new Set<string>();
  const queue = poiFiles();
  const report: string[] = [];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const finding = inspect(file, read(file));
    report.push(
      ...finding.violations.map((violation) => `${relative(REPO_ROOT, file)}: ${violation}`),
    );
    queue.push(...finding.imports);
  }
  return report;
}

describe("shared/poi purity guard", () => {
  it("finds the modules it guards", () => {
    const names = poiFiles().map((file) => relative(POI_DIR, file));
    expect(names).toEqual(
      expect.arrayContaining([
        "decide.ts",
        "entities.ts",
        "ids.ts",
        "lexicon.ts",
        "name-channel.ts",
        "normalize.ts",
      ]),
    );
  });

  it("finds no I/O, database, network or application import under shared/poi", () => {
    expect(violationsOfTree()).toEqual([]);
  });

  const probe = join(POI_DIR, "normalize.ts");

  it.each([
    ['import { readFileSync } from "node:fs";', 'imports "node:fs"'],
    ['import pg from "pg";', 'imports "pg"'],
    ['import { PGlite } from "@electric-sql/pglite";', 'imports "@electric-sql/pglite"'],
    ['import "maplibre-gl";', 'imports "maplibre-gl"'],
    ['const pg = await import("pg");', 'imports "pg"'],
    ['const fs = require("fs");', 'imports "fs"'],
    ['import { cn } from "@/shared/lib/utils";', 'imports "@/shared/lib/utils"'],
    ['import type { Block } from "@shared/data-types";', 'imports "@shared/data-types"'],
    ['import { App } from "../../src/App";', 'imports "../../src/App" outside shared/'],
    ['export { queryNearbyPlaces } from "../../worker/nearby-spatial-query";', "outside shared/"],
    ['const body = await fetch("https://data.gov.sg/");', "uses fetch"],
    ["const token = process.env.ONEMAP_TOKEN;", "uses process"],
    ["const now = Date.now();", "uses Date.now"],
    ["const pick = Math.random();", "uses Math.random"],
  ])("refuses a module that contains %s", (line, expected) => {
    const finding = inspect(probe, `${line}\nexport const value = 1;\n`);
    expect(finding.violations.join("\n")).toContain(expected);
  });

  it("refuses a violation in a module that shared/poi imports from elsewhere in shared/", () => {
    const helper = join(SHARED_DIR, "yearMonth.ts");
    const report = violationsOfTree((file) => {
      if (file === probe) return 'import { x } from "../yearMonth";\nexport const value = x;\n';
      if (file === helper) return 'import pg from "pg";\nexport const x = pg;\n';
      return readFileSync(file, "utf8");
    });
    expect(report).toEqual(['shared/yearMonth.ts: imports "pg"']);
  });

  it("does not flag a forbidden word inside a comment", () => {
    const finding = inspect(
      probe,
      '/** Never call fetch( here. */\n// import pg from "pg";\nexport {};\n',
    );
    expect(finding.violations).toEqual([]);
  });
});
