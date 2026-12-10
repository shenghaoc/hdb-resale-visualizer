import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";

// The contributor documents: agent instructions, steering, architecture notes and the user guide. They name
// files, package scripts and each other, and those references went stale without any check noticing. Specs
// (`.kiro/specs/`), agent journals (`.jules/`) and skill packs are historical or vendored and are not checked.
const ROOT = resolve(".");
const DOC_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  "README.md",
  "DESIGN.md",
  "PRODUCT.md",
  ...markdownFilesUnder(".github", false),
  ...markdownFilesUnder(".kiro/steering", false),
  ...markdownFilesUnder("docs", true),
];

/** Paths a document names on purpose although the checkout does not contain them. */
const ABSENT_ON_PURPOSE = new Set([
  // Git-ignored: the retired artifact directory and the locally staged E2E fixtures.
  "public/data",
  "public/api",
  // Kept out of the repository; `docs/architecture/postgis-nearby.md` links the recovery snapshot instead.
  "scripts/neon-benchmark",
  "scripts/neon-benchmark/schema.sql",
  "scripts/neon-benchmark/runtime-role.mjs",
  // Build output.
  "dist",
]);

const PATH_ROOTS =
  /^(?:src|functions|worker|shared|scripts|tests|docs|migrations|sql|public|dist|\.kiro|\.github)\//;

function markdownFilesUnder(directory: string, recursive: boolean): string[] {
  return readdirSync(join(ROOT, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return recursive ? markdownFilesUnder(path, true) : [];
    return entry.name.endsWith(".md") ? [path] : [];
  });
}

/** GitHub's heading anchor: lower case, punctuation dropped, each space a hyphen. */
function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  for (const line of markdown.replace(/```[\s\S]*?```/g, "").split("\n")) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line)?.[1];
    if (heading === undefined) continue;
    anchors.add(
      heading
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replace(/\s/g, "-"),
    );
  }
  return anchors;
}

/** Every reference in `markdown` that does not resolve, as `kind: reference`. */
function brokenReferences(file: string, markdown: string, scripts: Set<string>): string[] {
  const broken: string[] = [];

  for (const [, target] of markdown.matchAll(/\]\(<?([^)\s>]+)>?\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const [path, anchor] = target.split("#");
    const resolved = path === "" ? join(ROOT, file) : resolve(ROOT, dirname(file), path);
    if (!existsSync(resolved)) {
      broken.push(`link: ${target}`);
    } else if (anchor && statSync(resolved).isFile() && resolved.endsWith(".md")) {
      if (!headingAnchors(readFileSync(resolved, "utf8")).has(anchor)) {
        broken.push(`anchor: ${target}`);
      }
    }
  }

  for (const [, code] of markdown.matchAll(/`([^`\n]+)`/g)) {
    const path = code.replace(/:\d+(?:-\d+)?$/, "").replace(/\/$/, "");
    // A pattern, a placeholder or a command is not one path.
    if (!PATH_ROOTS.test(code) || /[*<>{}\s]|\.\.\./.test(path)) continue;
    // A module named without its extension (`shared/data-types`) counts as its source file.
    const exists = ["", ".ts", ".tsx"].some((suffix) => existsSync(join(ROOT, path + suffix)));
    if (!ABSENT_ON_PURPOSE.has(path) && !exists) broken.push(`path: ${code}`);
  }

  for (const [, script] of markdown.matchAll(/\b(?:vp|pnpm) run ([a-z][\w:-]*)/g)) {
    if (!scripts.has(script)) broken.push(`script: ${script}`);
  }

  return broken;
}

const packageScripts = new Set(
  Object.keys(
    (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: object }).scripts,
  ),
);

describe("repository documents", () => {
  it("reports a dangling link, a missing anchor, a missing path and an unknown script", () => {
    const sample = [
      "[gone](docs/architecture/no-such-file.md)",
      "[no heading](docs/architecture/public-read-backend.md#no-such-heading)",
      "[fine](docs/architecture/public-read-backend.md#local-development)",
      "`src/lib/__tests__` and `worker/index.ts` and `functions/api/*`",
      "`vp run no-such-script` and `vp run check`",
    ].join("\n");
    expect(brokenReferences("README.md", sample, packageScripts)).toEqual([
      "link: docs/architecture/no-such-file.md",
      "anchor: docs/architecture/public-read-backend.md#no-such-heading",
      "path: src/lib/__tests__",
      "script: no-such-script",
    ]);
  });

  it.each(DOC_FILES)("%s names only files, anchors and package scripts that exist", (file) => {
    const markdown = readFileSync(join(ROOT, file), "utf8");
    expect(brokenReferences(file, markdown, packageScripts)).toEqual([]);
  });

  it("lists every spec directory exactly once in the AGENTS.md index", () => {
    const agents = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
    const linked = [...agents.matchAll(/\]\(\.kiro\/specs\/([^/)]+)\/tasks\.md\)/g)]
      .map((match) => match[1])
      .sort();
    const directories = readdirSync(join(ROOT, ".kiro/specs"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(linked).toEqual(directories);
  });
});
