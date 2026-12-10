import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

const ROOT_DIR = process.cwd();
const SCRIPT = path.join(ROOT_DIR, "scripts/check-deploy-fixtures.ts");
const TSX_IMPORT = path.join(ROOT_DIR, "node_modules/tsx/dist/esm/index.mjs");

const workspaces: string[] = [];
function workspace(files: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-deploy-fixtures-"));
  workspaces.push(dir);
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), "{}", "utf8");
  }
  return dir;
}
const run = (cwd: string) =>
  spawnSync(process.execPath, ["--import", TSX_IMPORT, SCRIPT], { cwd, encoding: "utf8" });

afterEach(() => {
  for (const dir of workspaces.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("scripts/check-deploy-fixtures.ts", () => {
  it("passes when no fixture is staged", () => {
    const result = run(workspace(["public/favicon.svg", "public/data/readme.txt"]));
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("fails when public/api/ holds staged fixtures, and says how to remove them", () => {
    const result = run(workspace(["public/api/manifest"]));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("public/api/ exists");
    expect(result.stderr).toContain("rm -rf public/api");
  });

  it("fails on an empty public/api/ too: the directory itself is the signal", () => {
    const dir = workspace(["public/favicon.svg"]);
    fs.mkdirSync(path.join(dir, "public/api"));
    expect(run(dir).status).toBe(1);
  });

  it("is the first step of build:deploy, and of no build that E2E uses", () => {
    const { scripts } = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"),
    ) as {
      scripts: Record<string, string>;
    };
    expect(scripts["check:deploy-fixtures"]).toBe("tsx scripts/check-deploy-fixtures.ts");
    expect(scripts["build:deploy"].startsWith("pnpm check:deploy-fixtures && ")).toBe(true);
    expect(scripts.build).not.toContain("check:deploy-fixtures");
    // The deployed build is the guarded one; the builds that follow `setup:fixtures` are not.
    expect(fs.readFileSync(path.join(ROOT_DIR, "wrangler.jsonc"), "utf8")).toContain(
      '"command": "pnpm build:deploy"',
    );
    const e2e = fs.readFileSync(path.join(ROOT_DIR, ".github/workflows/e2e.yml"), "utf8");
    expect(e2e).toContain("vp run setup:fixtures");
    expect(e2e).not.toMatch(/run:.*build:deploy/);
    expect(fs.readFileSync(path.join(ROOT_DIR, "playwright.config.ts"), "utf8")).not.toContain(
      "build:deploy",
    );
  });
});
