import fs from "node:fs";
import path from "node:path";
import { findToolchainDrift, type PackageManifest } from "./lib/toolchain-sync";

const ROOT_DIR = process.cwd();

function readText(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relativePath), "utf8");
}

function readManifest(relativePath: string): PackageManifest {
  return JSON.parse(readText(relativePath)) as PackageManifest;
}

const problems = findToolchainDrift({
  workspaceYaml: readText("pnpm-workspace.yaml"),
  rootManifest: readManifest("package.json"),
  vitePlusManifest: readManifest("node_modules/vite-plus/package.json"),
  e2eWorkflow: readText(".github/workflows/e2e.yml"),
});

if (problems.length > 0) {
  console.error("Toolchain versions are out of sync:\n");
  for (const problem of problems) {
    console.error(`  - ${problem}`);
  }
  console.error("\nSee the comment at the top of .github/dependabot.yml.");
  process.exit(1);
}

console.log("Toolchain versions are in sync (Vite+ catalog set, Playwright packages and images).");
