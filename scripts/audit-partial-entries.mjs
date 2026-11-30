/**
 * Which inside-word matches hit names or ordinary words?
 *
 * Covers both kinds: `allowPartialMatch` (anywhere in a word) and
 * `compoundMatch` (only next to a word in src/dictionaries/compound-words.ts).
 * Prints the hits grouped by entry so each one can be decided on its own.
 * Turning inside-word matching off everywhere would miss real compounds.
 *
 *   npm run build
 *   node scripts/audit-partial-entries.mjs <list.txt> [more lists...]
 *
 * Each list has one name or word per line. Use large, varied lists that you
 * are allowed to use; none are stored in this repository. A hit is not always
 * wrong: "cyberporn" is a correct match, "scooter" was not.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { verlux } = createRequire(import.meta.url)('../dist/cjs/index.js');

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: node scripts/audit-partial-entries.mjs <list.txt> [more lists...]');
  process.exit(1);
}

for (const file of files) {
  const entries = new Set(
    readFileSync(file, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  );
  const hits = new Map();
  for (const entry of entries) {
    for (const r of verlux.detect(entry, { fuzzyMatch: false })) {
      // The inside-word steps are the only ones that report these confidences.
      if (r.matchType !== 'normalized' || (r.confidence !== 0.85 && r.confidence !== 0.8)) continue;
      if (!hits.has(r.matched)) hits.set(r.matched, []);
      hits.get(r.matched).push(entry);
    }
  }
  const total = [...hits.values()].reduce((sum, list) => sum + list.length, 0);
  console.log(`\n${file}: ${entries.size} checked, ${total} inside-word hits from ${hits.size} entries`);
  for (const [word, list] of [...hits].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`  ${word} (${list.length}): ${list.slice(0, 12).join(', ')}${list.length > 12 ? ', ...' : ''}`);
  }
}
