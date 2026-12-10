/**
 * pg_trgm's `word_similarity`, computed by brute force from its definition, with no index and no shortcut: "the
 * greatest similarity between the set of trigrams in the first string and any continuous extent of an ordered set
 * of trigrams in the second string". It is the independent calculation the SQL oracle of the address search
 * experiment is compared with. ASCII only: pg_trgm hashes multibyte trigrams, which this does not reproduce.
 */

const WORD_PREFIX = "  ";
const WORD_SUFFIX = " ";
const TRIGRAM_LENGTH = 3;

/** The trigrams of `text` in order, repeats kept: each lower-cased alphanumeric word, padded as pg_trgm pads it. */
export function orderedTrigrams(text: string): string[] {
  if (!/^[\x20-\x7e]*$/.test(text)) throw new Error(`Not printable ASCII: ${JSON.stringify(text)}`);
  const out: string[] = [];
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const padded = `${WORD_PREFIX}${word}${WORD_SUFFIX}`;
    for (let i = 0; i + TRIGRAM_LENGTH <= padded.length; i++)
      out.push(padded.slice(i, i + TRIGRAM_LENGTH));
  }
  return out;
}

/** `word_similarity(query, text)` as PostgreSQL's `real`: every extent of `text`'s trigrams is tried. */
export function wordSimilarity(query: string, text: string): number {
  const wanted = new Set(orderedTrigrams(query));
  const sequence = orderedTrigrams(text);
  if (wanted.size === 0) return 0;
  let best = 0;
  for (let lower = 0; lower < sequence.length; lower++) {
    const extent = new Set<string>();
    let shared = 0;
    for (let upper = lower; upper < sequence.length; upper++) {
      const trigram = sequence[upper] as string;
      if (!extent.has(trigram)) {
        extent.add(trigram);
        if (wanted.has(trigram)) shared++;
      }
      best = Math.max(best, Math.fround(shared / (wanted.size + extent.size - shared)));
    }
  }
  return best;
}
