/**
 * An in-process PostgreSQL with PostGIS and pg_trgm (PGlite) carrying the publisher's nine tables and
 * `sql/neon/001_postgis_nearby.sql`: the state a Neon branch is in before a POI migration. SQL files are run whole,
 * as `psql -f` runs them. Nothing here contacts Neon or any network.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { postgis } from "@electric-sql/pglite-postgis";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { NEON_REFRESH_SCHEMA } from "./neonRefreshHarness";

export const POSTGIS_TEST_TIMEOUT_MS = 120_000;

export const neonSql = (name: string) =>
  readFileSync(join(process.cwd(), "sql/neon", name), "utf8");

/** Replaces text that must occur exactly once, so a mutant cannot silently be the original. */
export function mutate(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2)
    throw new Error(`Mutation target must occur exactly once: ${from}`);
  return text.replace(from, to);
}

export type PostgisDb = {
  db: PGlite;
  /** Runs a whole SQL file; on failure, rolls back whatever transaction the file left open, then rethrows. */
  run: (text: string) => Promise<void>;
  rows: <T>(text: string, params?: unknown[]) => Promise<T[]>;
  /** An independent copy of the database as it is now. */
  fork: () => Promise<PostgisDb>;
  close: () => Promise<void>;
};

function wrap(db: PGlite): PostgisDb {
  return {
    db,
    async run(text) {
      try {
        await db.exec(text);
      } catch (error) {
        await db.exec("ROLLBACK");
        throw error;
      }
    },
    rows: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    fork: async () => wrap((await db.clone()) as PGlite),
    close: () => db.close(),
  };
}

/** The nine publisher tables, the runtime role and migration 001, with no rows. */
export async function createNeonBranchFixture(): Promise<PostgisDb> {
  const db = await PGlite.create({ extensions: { postgis, pg_trgm } });
  // Until setup succeeds no caller holds the handle, so a failure here must close the database itself.
  try {
    await db.exec(`CREATE ROLE hdb_benchmark_runtime; ${NEON_REFRESH_SCHEMA}`);
    const fixture = wrap(db);
    await fixture.run(neonSql("001_postgis_nearby.sql"));
    return fixture;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}
