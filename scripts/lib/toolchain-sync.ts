/**
 * Detects drift inside the two package sets that must be upgraded as a whole.
 *
 * 1. Vite+ set: the `vite-plus`, `vite` (an npm alias to the Vite+ core),
 *    `vitest` and `@vitest/browser-playwright` entries of the pnpm catalog.
 *    Each `vite-plus` release names the exact `vite` alias and `vitest`
 *    version it is built against. A second `vitest` version puts the jest-dom
 *    matcher types on a different `Assertion` type from the one that
 *    `vite-plus/test` exports, and a stale alias makes `vp build` refuse to run.
 * 2. Playwright set: `playwright`, `@playwright/test` and the
 *    `mcr.microsoft.com/playwright` container images in the E2E workflow.
 *    Playwright looks for browser binaries at a version-specific path, so the
 *    image and both packages must be the same version.
 *
 * Both YAML files are read with a YAML parser, so comments never count: the
 * catalog comes from the `catalog` map of pnpm-workspace.yaml, and the images
 * come from `jobs.<job>.container` (a map with `image`, or a plain string) of
 * the E2E workflow. The jobs in REQUIRED_PLAYWRIGHT_JOBS must each declare a
 * `mcr.microsoft.com/playwright:v<x.y.z>-noble` image. Any other job that uses
 * a Playwright image must follow the same rule.
 *
 * Dependabot cannot update the npm alias or the image tags, so a pull request
 * from it leaves each set split. This check names the split and the fix.
 */

import { parse } from "yaml";

export type PackageManifest = {
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

export type ToolchainSyncInputs = {
  /** Contents of pnpm-workspace.yaml. */
  workspaceYaml: string;
  /** The root package.json. */
  rootManifest: PackageManifest;
  /** node_modules/vite-plus/package.json, as published (overrides do not change it). */
  vitePlusManifest: PackageManifest;
  /** Contents of .github/workflows/e2e.yml. */
  e2eWorkflow: string;
};

/** E2E workflow jobs that run inside the Playwright container image. */
export const REQUIRED_PLAYWRIGHT_JOBS = ["e2e-smoke", "browser-tests"] as const;

const E2E_WORKFLOW_PATH = ".github/workflows/e2e.yml";
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const PLAYWRIGHT_REPOSITORY = /^mcr\.microsoft\.com\/playwright(?:[:@]|$)/;
const PINNED_PLAYWRIGHT_IMAGE = /^mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-noble$/;

export const VITE_PLUS_FIX =
  "Fix: set the `vite-plus` catalog version, run `vp install`, then run `vp migrate --no-interactive` with the project-local vp (`pnpm exec vp ...`) and keep its pnpm-workspace.yaml changes.";
export const PLAYWRIGHT_FIX = `Fix: set \`playwright\` and \`@playwright/test\` in package.json and the \`container.image\` of each Playwright job in ${E2E_WORKFLOW_PATH} to one exact version (\`mcr.microsoft.com/playwright:v<version>-noble\`), then run \`vp install\`.`;

class YamlInputError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseYaml(text: string, file: string): unknown {
  try {
    return parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw new YamlInputError(`${file} is not valid YAML: ${reason}`);
  }
}

/**
 * Reads the default `catalog` map of pnpm-workspace.yaml. Scalar values are
 * returned as strings; entries that are not scalars are left out.
 */
export function parseCatalog(workspaceYaml: string): Record<string, string> {
  const workspace = parseYaml(workspaceYaml, "pnpm-workspace.yaml");
  const catalog: Record<string, string> = {};

  if (!isRecord(workspace) || !isRecord(workspace.catalog)) {
    return catalog;
  }

  for (const [name, value] of Object.entries(workspace.catalog)) {
    if (typeof value === "string" || typeof value === "number") {
      catalog[name] = String(value);
    }
  }

  return catalog;
}

/** The image of a job's `container`, which is a map with `image` or a plain string. */
function containerImage(job: unknown): { container: boolean; image: unknown } {
  if (!isRecord(job) || job.container === undefined || job.container === null) {
    return { container: false, image: undefined };
  }
  if (typeof job.container === "string") {
    return { container: true, image: job.container };
  }
  return { container: true, image: isRecord(job.container) ? job.container.image : undefined };
}

function show(value: string | undefined): string {
  return value === undefined ? "nothing" : `\`${value}\``;
}

function findVitePlusDrift(inputs: ToolchainSyncInputs): string[] {
  const catalog = parseCatalog(inputs.workspaceYaml);
  const installed = inputs.vitePlusManifest;
  const problems: string[] = [];

  if (catalog["vite-plus"] !== installed.version) {
    // The remaining comparisons need the manifest of the cataloged release.
    return [
      `Catalog \`vite-plus\` is ${show(catalog["vite-plus"])} but node_modules has vite-plus ${show(installed.version)}. Run \`vp install\` first.`,
    ];
  }

  const expectedVite = installed.dependencies?.vite;
  const expectedVitest = installed.dependencies?.vitest;

  if (expectedVite === undefined || expectedVitest === undefined) {
    return [
      `vite-plus ${show(installed.version)} does not declare its \`vite\` and \`vitest\` dependencies, so this check cannot tell which versions it needs. Update scripts/lib/toolchain-sync.ts.`,
    ];
  }

  const expected: Record<string, string> = {
    vite: expectedVite,
    vitest: expectedVitest,
    "@vitest/browser-playwright": expectedVitest,
  };

  for (const [name, want] of Object.entries(expected)) {
    if (catalog[name] !== want) {
      problems.push(
        `Catalog \`${name}\` is ${show(catalog[name])} but vite-plus ${installed.version} needs \`${want}\`.`,
      );
    }
  }

  return problems;
}

function findImageDrift(e2eWorkflow: string, runner: string | undefined): string[] {
  const workflow = parseYaml(e2eWorkflow, E2E_WORKFLOW_PATH);
  const jobs = isRecord(workflow) && isRecord(workflow.jobs) ? workflow.jobs : {};
  const problems: string[] = [];
  const required: readonly string[] = REQUIRED_PLAYWRIGHT_JOBS;

  for (const name of REQUIRED_PLAYWRIGHT_JOBS) {
    if (!(name in jobs)) {
      problems.push(
        `${E2E_WORKFLOW_PATH} has no \`${name}\` job; it must run in the Playwright container image.`,
      );
    }
  }

  for (const [name, job] of Object.entries(jobs)) {
    const { container, image } = containerImage(job);
    const isRequired = required.includes(name);
    const usesPlaywright = typeof image === "string" && PLAYWRIGHT_REPOSITORY.test(image);

    if (!isRequired && !usesPlaywright) {
      continue;
    }
    if (!container) {
      problems.push(`${E2E_WORKFLOW_PATH} job \`${name}\` has no \`container\`.`);
      continue;
    }
    if (typeof image !== "string" || image.trim() === "") {
      problems.push(`${E2E_WORKFLOW_PATH} job \`${name}\` has a \`container\` without an image.`);
      continue;
    }

    const pinned = PINNED_PLAYWRIGHT_IMAGE.exec(image);
    if (!pinned) {
      problems.push(
        `${E2E_WORKFLOW_PATH} job \`${name}\` uses the image \`${image}\`; it must be \`mcr.microsoft.com/playwright:v<x.y.z>-noble\` with an exact version.`,
      );
    } else if (pinned[1] !== runner) {
      problems.push(
        `${E2E_WORKFLOW_PATH} job \`${name}\` uses the Playwright image v${pinned[1]} but package.json has \`@playwright/test\` ${show(runner)}.`,
      );
    }
  }

  return problems;
}

function findPlaywrightDrift(inputs: ToolchainSyncInputs): string[] {
  const dev = inputs.rootManifest.devDependencies ?? {};
  const library = dev.playwright;
  const runner = dev["@playwright/test"];
  const problems: string[] = [];

  for (const [name, version] of [
    ["playwright", library],
    ["@playwright/test", runner],
  ] as const) {
    if (version === undefined || !EXACT_VERSION.test(version)) {
      problems.push(
        `package.json \`${name}\` is ${show(version)}; it must be an exact version, because the container image has the browsers of one version only.`,
      );
    }
  }

  if (library !== runner) {
    problems.push(
      `package.json has \`playwright\` ${show(library)} and \`@playwright/test\` ${show(runner)}; they must be the same version.`,
    );
  }

  return [...problems, ...collect(() => findImageDrift(inputs.e2eWorkflow, runner))];
}

/** Runs a check and turns a YAML syntax error into a reported problem. */
function collect(find: () => string[]): string[] {
  try {
    return find();
  } catch (error) {
    if (error instanceof YamlInputError) {
      return [error.message];
    }
    throw error;
  }
}

/** Returns one message per mismatch, followed by the fix for each affected set. */
export function findToolchainDrift(inputs: ToolchainSyncInputs): string[] {
  const vitePlus = collect(() => findVitePlusDrift(inputs));
  const playwright = findPlaywrightDrift(inputs);

  return [
    ...vitePlus,
    ...(vitePlus.length > 0 ? [VITE_PLUS_FIX] : []),
    ...playwright,
    ...(playwright.length > 0 ? [PLAYWRIGHT_FIX] : []),
  ];
}
