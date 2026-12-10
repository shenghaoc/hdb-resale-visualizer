/**
 * Deploy-build guard: refuses to build for deployment while staged API fixtures exist.
 *
 * `vp run setup:fixtures` copies test fixtures into `public/api/`, and the build copies `public/` into `dist/`.
 * `wrangler.jsonc` serves static assets before the Worker runs (no `run_worker_first`), so a deployed
 * `dist/api/...` file would answer `/api/*` with fixture JSON instead of the Worker. `build:deploy` runs this
 * first; the E2E build (`vp run build`) does not, because it needs the fixtures.
 */
import fs from "node:fs";
import path from "node:path";

const STAGED_FIXTURES_DIR = "public/api";

if (fs.existsSync(path.join(process.cwd(), STAGED_FIXTURES_DIR))) {
  console.error(
    `Refusing to build for deployment: ${STAGED_FIXTURES_DIR}/ exists. It holds test fixtures staged by ` +
      "`vp run setup:fixtures`, and a deployed copy would be served instead of the Worker's /api/* routes. " +
      `Remove the staged fixtures (rm -rf ${STAGED_FIXTURES_DIR}) and run the build again.`,
  );
  process.exit(1);
}
