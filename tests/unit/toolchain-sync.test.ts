import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  findToolchainDrift,
  parseCatalog,
  PLAYWRIGHT_FIX,
  VITE_PLUS_FIX,
  type ToolchainSyncInputs,
} from "../../scripts/lib/toolchain-sync";

const WORKSPACE_YAML = `catalog:
  vite: npm:@voidzero-dev/vite-plus-core@8.4.0
  vitest: 5.1.2
  vite-plus: 1.9.0
  "@vitest/browser-playwright": 5.1.2

overrides:
  vite@*: "catalog:"
`;

const IMAGE = "mcr.microsoft.com/playwright:v1.65.2-noble";

const E2E_WORKFLOW = `jobs:
  build:
    runs-on: ubuntu-latest
  # The packages are pinned to match the ${IMAGE} image.
  e2e-smoke:
    container:
      image: ${IMAGE}
      options: --ipc=host
  browser-tests:
    container:
      image: ${IMAGE}
`;

function inputs(overrides: Partial<ToolchainSyncInputs> = {}): ToolchainSyncInputs {
  return {
    workspaceYaml: WORKSPACE_YAML,
    rootManifest: { devDependencies: { playwright: "1.65.2", "@playwright/test": "1.65.2" } },
    vitePlusManifest: {
      version: "1.9.0",
      dependencies: { vite: "npm:@voidzero-dev/vite-plus-core@8.4.0", vitest: "5.1.2" },
    },
    e2eWorkflow: E2E_WORKFLOW,
    ...overrides,
  };
}

describe("parseCatalog", () => {
  it("reads quoted and bare keys and ignores the other top-level keys", () => {
    expect(parseCatalog(WORKSPACE_YAML)).toEqual({
      vite: "npm:@voidzero-dev/vite-plus-core@8.4.0",
      vitest: "5.1.2",
      "vite-plus": "1.9.0",
      "@vitest/browser-playwright": "5.1.2",
    });
  });

  it("returns an empty catalog when there is no catalog block", () => {
    expect(parseCatalog("overrides:\n  vite@*: 1.0.0\n")).toEqual({});
  });

  it("ignores trailing comments, also after a quoted value", () => {
    const commented = `catalog:
  # Upgrade this set with vp migrate.
  vite: "npm:@voidzero-dev/vite-plus-core@8.4.0" # alias set by vp migrate
  vitest: '5.1.2' # bundled by vite-plus
  vite-plus: 1.9.0 # keep the set together
  "@vitest/browser-playwright": 5.1.2 # same as vitest
`;

    expect(parseCatalog(commented)).toEqual(parseCatalog(WORKSPACE_YAML));
  });
});

describe("findToolchainDrift", () => {
  it("accepts sets that are in sync", () => {
    expect(findToolchainDrift(inputs())).toEqual([]);
  });

  it("accepts a catalog with trailing comments", () => {
    const workspaceYaml = WORKSPACE_YAML.replace(
      "vite-plus: 1.9.0",
      "vite-plus: 1.9.0 # keep the set together",
    ).replace("vitest: 5.1.2", 'vitest: "5.1.2" # bundled by vite-plus');

    expect(findToolchainDrift(inputs({ workspaceYaml }))).toEqual([]);
  });

  it("reports the alias and both vitest entries when only vite-plus was bumped", () => {
    // The state that a Dependabot pull request leaves: vite-plus moved, the rest did not.
    const problems = findToolchainDrift(
      inputs({
        workspaceYaml: WORKSPACE_YAML.replace("8.4.0", "1.0.0").replaceAll("5.1.2", "5.0.1"),
      }),
    );

    expect(problems).toEqual([
      "Catalog `vite` is `npm:@voidzero-dev/vite-plus-core@1.0.0` but vite-plus 1.9.0 needs `npm:@voidzero-dev/vite-plus-core@8.4.0`.",
      "Catalog `vitest` is `5.0.1` but vite-plus 1.9.0 needs `5.1.2`.",
      "Catalog `@vitest/browser-playwright` is `5.0.1` but vite-plus 1.9.0 needs `5.1.2`.",
      VITE_PLUS_FIX,
    ]);
  });

  it("asks for an install when node_modules has a different vite-plus", () => {
    const problems = findToolchainDrift(
      inputs({ vitePlusManifest: { version: "1.0.0", dependencies: {} } }),
    );

    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("Run `vp install` first");
  });

  it("reports a vite-plus manifest that no longer names its vite and vitest", () => {
    const problems = findToolchainDrift(
      inputs({ vitePlusManifest: { version: "1.9.0", dependencies: {} } }),
    );

    expect(problems[0]).toContain("does not declare");
  });

  it("reports invalid YAML as a problem", () => {
    const problems = findToolchainDrift(inputs({ workspaceYaml: "catalog: [\n" }));

    expect(problems[0]).toMatch(/^pnpm-workspace\.yaml is not valid YAML: /);
    expect(problems[1]).toBe(VITE_PLUS_FIX);
  });

  it("reports playwright and @playwright/test at different versions", () => {
    const problems = findToolchainDrift(
      inputs({
        rootManifest: { devDependencies: { playwright: "1.62.1", "@playwright/test": "1.65.2" } },
      }),
    );

    expect(problems).toEqual([
      "package.json has `playwright` `1.62.1` and `@playwright/test` `1.65.2`; they must be the same version.",
      PLAYWRIGHT_FIX,
    ]);
  });

  it("reports each image tag that differs from the packages", () => {
    const problems = findToolchainDrift(
      inputs({
        e2eWorkflow: E2E_WORKFLOW.replace(
          `image: ${IMAGE}`,
          "image: mcr.microsoft.com/playwright:v1.62.1-noble",
        ),
      }),
    );

    expect(problems).toEqual([
      ".github/workflows/e2e.yml job `e2e-smoke` uses the Playwright image v1.62.1 but package.json has `@playwright/test` `1.65.2`.",
      PLAYWRIGHT_FIX,
    ]);
  });

  it("rejects a version range and a missing package", () => {
    const problems = findToolchainDrift(
      inputs({ rootManifest: { devDependencies: { "@playwright/test": "^1.65.2" } } }),
    );

    expect(problems.filter((problem) => problem.includes("must be an exact version"))).toHaveLength(
      2,
    );
  });

  it("rejects `latest` images even when a comment has the right tag", () => {
    const e2eWorkflow = E2E_WORKFLOW.replaceAll(
      `image: ${IMAGE}`,
      "image: mcr.microsoft.com/playwright:latest",
    );
    // The comment above e2e-smoke still names the correct image.
    expect(e2eWorkflow).toContain(IMAGE);

    expect(findToolchainDrift(inputs({ e2eWorkflow }))).toEqual([
      ".github/workflows/e2e.yml job `e2e-smoke` uses the image `mcr.microsoft.com/playwright:latest`; it must be `mcr.microsoft.com/playwright:v<x.y.z>-noble` with an exact version.",
      ".github/workflows/e2e.yml job `browser-tests` uses the image `mcr.microsoft.com/playwright:latest`; it must be `mcr.microsoft.com/playwright:v<x.y.z>-noble` with an exact version.",
      PLAYWRIGHT_FIX,
    ]);
  });

  it("rejects an image without a version", () => {
    const e2eWorkflow = E2E_WORKFLOW.replace(
      `image: ${IMAGE}`,
      "image: mcr.microsoft.com/playwright",
    );

    expect(findToolchainDrift(inputs({ e2eWorkflow }))[0]).toContain(
      "uses the image `mcr.microsoft.com/playwright`; it must be",
    );
  });

  it("reports a required job without a container block", () => {
    const e2eWorkflow = E2E_WORKFLOW.replace(
      `  browser-tests:\n    container:\n      image: ${IMAGE}\n`,
      "  browser-tests:\n    runs-on: ubuntu-latest\n",
    );

    expect(findToolchainDrift(inputs({ e2eWorkflow }))).toEqual([
      ".github/workflows/e2e.yml job `browser-tests` has no `container`.",
      PLAYWRIGHT_FIX,
    ]);
  });

  it("reports a container without an image", () => {
    const e2eWorkflow = E2E_WORKFLOW.replace(
      `      image: ${IMAGE}\n      options`,
      "      options",
    );

    expect(findToolchainDrift(inputs({ e2eWorkflow }))).toEqual([
      ".github/workflows/e2e.yml job `e2e-smoke` has a `container` without an image.",
      PLAYWRIGHT_FIX,
    ]);
  });

  it("reports a missing required job", () => {
    const e2eWorkflow = E2E_WORKFLOW.replace(
      `  browser-tests:\n    container:\n      image: ${IMAGE}\n`,
      "",
    );

    expect(findToolchainDrift(inputs({ e2eWorkflow }))).toEqual([
      ".github/workflows/e2e.yml has no `browser-tests` job; it must run in the Playwright container image.",
      PLAYWRIGHT_FIX,
    ]);
  });

  it("reports a workflow without jobs", () => {
    const problems = findToolchainDrift(inputs({ e2eWorkflow: "jobs: {}\n" }));

    expect(problems.filter((problem) => problem.includes("job; it must run"))).toHaveLength(2);
  });

  it("accepts a container given as a plain string", () => {
    const e2eWorkflow = E2E_WORKFLOW.replace(
      `    container:\n      image: ${IMAGE}\n      options: --ipc=host\n`,
      `    container: ${IMAGE}\n`,
    );

    expect(findToolchainDrift(inputs({ e2eWorkflow }))).toEqual([]);
  });

  it("checks other jobs that use a Playwright image", () => {
    const e2eWorkflow = `${E2E_WORKFLOW}  extra:\n    container: mcr.microsoft.com/playwright:v1.60.0-jammy\n`;

    expect(findToolchainDrift(inputs({ e2eWorkflow }))).toEqual([
      ".github/workflows/e2e.yml job `extra` uses the image `mcr.microsoft.com/playwright:v1.60.0-jammy`; it must be `mcr.microsoft.com/playwright:v<x.y.z>-noble` with an exact version.",
      PLAYWRIGHT_FIX,
    ]);
  });

  it("ignores jobs that use another image", () => {
    const e2eWorkflow = `${E2E_WORKFLOW}  db:\n    container: postgres:18\n`;

    expect(findToolchainDrift(inputs({ e2eWorkflow }))).toEqual([]);
  });

  it("accepts the versions that this repository pins", () => {
    const root = process.cwd();
    const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), "utf8");

    expect(
      findToolchainDrift({
        workspaceYaml: read("pnpm-workspace.yaml"),
        rootManifest: JSON.parse(read("package.json")),
        vitePlusManifest: JSON.parse(read("node_modules/vite-plus/package.json")),
        e2eWorkflow: read(".github/workflows/e2e.yml"),
      }),
    ).toEqual([]);
  });
});
