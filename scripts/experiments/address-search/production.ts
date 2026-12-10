/**
 * The production suggest ranking as a reference point: the block suggestions `/api/suggest` gives for a query,
 * from the shipped code (`buildSuggestions` over the Neon statements of `worker/public-data-neon.ts`) on a
 * `public.blocks` table that holds the experiment's corpus. Nothing here is reimplemented.
 */
import type { PGlite } from "@electric-sql/pglite";
import {
  MIN_SUGGEST_QUERY_LENGTH,
  buildSuggestions,
  normalizeSuggestQuery,
} from "../../../functions/_lib/suggest";
import { createNeonPublicData } from "../../../worker/public-data-neon";
import type { AddressRow } from "./corpus";

/** The most block suggestions one answer holds (`GROUP_CAPS.block` in `functions/_lib/suggest.ts`). */
export const PRODUCTION_BLOCK_SUGGESTIONS = 3;

/** Loads `rows` as `public.blocks` (the columns suggest reads) and returns the block suggestions for a query. */
export async function openProductionSuggest(
  db: PGlite,
  rows: readonly AddressRow[],
): Promise<(query: string) => Promise<string[]>> {
  await db.exec(
    `CREATE TABLE public.blocks (address_key text PRIMARY KEY, town text NOT NULL, block text NOT NULL,
       street_name text NOT NULL, median_price integer NOT NULL, transaction_count integer NOT NULL,
       postal_code text)`,
  );
  await db.query(
    `INSERT INTO public.blocks (address_key, town, block, street_name, median_price, transaction_count)
     SELECT item ->> 'addressKey', item ->> 'town', item ->> 'block', item ->> 'streetName',
       (item ->> 'medianPrice')::integer, (item ->> 'transactionCount')::integer
     FROM jsonb_array_elements($1::jsonb) AS input(item)`,
    [JSON.stringify(rows)],
  );
  await db.exec("ANALYZE public.blocks");
  const reads = createNeonPublicData(
    async (sql, params) => (await db.query<Record<string, unknown>>(sql, [...params])).rows,
  );
  return async (query) => {
    const normalized = normalizeSuggestQuery(query);
    if (normalized.length < MIN_SUGGEST_QUERY_LENGTH) return [];
    // No station names: only the block group is read.
    const suggestions = await buildSuggestions(reads, normalized, []);
    return suggestions.flatMap((suggestion) =>
      suggestion.group === "block" ? [suggestion.addressKey] : [],
    );
  };
}
