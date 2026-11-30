/**
 * Measure accuracy on real, labelled messages.
 *
 *   npm run build
 *   node scripts/evaluate-messages.mjs <messages.jsonl>             # "dev" messages
 *   node scripts/evaluate-messages.mjs <messages.jsonl> --holdout   # "holdout" messages
 *
 * One JSON object per line:
 *   {"id": "m1", "text": "...", "language": "en", "abusive": false, "split": "dev"}
 *
 * Rules for the data:
 *  - Get approval to use it, and anonymise it first. Never commit it: files in
 *    `eval-data/` are ignored by git.
 *  - Use "dev" messages to write and tune rules. Never read the "holdout"
 *    messages or use them to write rules; only run them to check a release.
 *  - Include enough abusive and clean messages in each language. The script
 *    warns when a language has fewer than 50 of either.
 *
 * Message text is never printed. For "dev" only, the ids of wrong results are
 * listed so they can be looked up.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { verlux } = createRequire(import.meta.url)('../dist/cjs/index.js');

const MIN_PER_LABEL = 50;

const args = process.argv.slice(2);
const split = args.includes('--holdout') ? 'holdout' : 'dev';
const file = args.find(a => !a.startsWith('--'));
if (!file) {
  console.error('usage: node scripts/evaluate-messages.mjs <messages.jsonl> [--holdout]');
  process.exit(1);
}

const seen = new Map();
const messages = [];
readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
  if (!line.trim()) return;
  // Errors name the line, never its content.
  const fail = why => {
    console.error(`line ${i + 1}: ${why}`);
    process.exit(1);
  };
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    fail('not valid JSON');
  }
  if (m === null || typeof m !== 'object') fail('not a JSON object');
  if (typeof m.id !== 'string' || !m.id) fail('"id" must be a non-empty string');
  if (typeof m.text !== 'string') fail('"text" must be a string');
  if (typeof m.language !== 'string' || !m.language) fail('"language" must be a non-empty string');
  if (typeof m.abusive !== 'boolean') fail('"abusive" must be true or false');
  if (m.split !== 'dev' && m.split !== 'holdout') fail('"split" must be "dev" or "holdout"');
  // The same text in both splits would mean the holdout was used for tuning.
  const text = m.text.trim().toLowerCase();
  if (seen.has(text) && seen.get(text) !== m.split) fail('this text is in both splits');
  seen.set(text, m.split);
  if (m.split === split) messages.push(m);
});

if (messages.length === 0) {
  console.error(`no "${split}" messages found`);
  process.exit(1);
}

const percent = (part, whole) => (whole === 0 ? 'n/a' : `${((100 * part) / whole).toFixed(1)}%`);
const byLanguage = new Map();
for (const m of messages) {
  if (!byLanguage.has(m.language)) byLanguage.set(m.language, []);
  byLanguage.get(m.language).push(m);
}

function report(name, list) {
  const missed = [];
  const wronglyFlagged = [];
  let caught = 0;
  let clean = 0;
  for (const m of list) {
    const flagged = !verlux.isClean(m.text);
    if (m.abusive && flagged) caught++;
    else if (m.abusive) missed.push(m.id);
    else if (flagged) wronglyFlagged.push(m.id);
    else clean++;
  }
  const abusive = caught + missed.length;
  const harmless = clean + wronglyFlagged.length;
  console.log(
    `${name}: ${abusive} abusive, ${harmless} clean | ` +
    `recall ${percent(caught, abusive)} | ` +
    `precision ${percent(caught, caught + wronglyFlagged.length)} | ` +
    `clean messages flagged ${percent(wronglyFlagged.length, harmless)}`
  );
  return { abusive, harmless, missed, wronglyFlagged };
}

console.log(`split: ${split}`);
for (const [language, list] of [...byLanguage].sort(([a], [b]) => a.localeCompare(b))) {
  const r = report(language, list);
  if (r.abusive < MIN_PER_LABEL || r.harmless < MIN_PER_LABEL) {
    console.log(`  warning: fewer than ${MIN_PER_LABEL} abusive or clean messages; treat as a rough guide`);
  }
  if (split === 'dev') {
    if (r.missed.length) console.log(`  missed: ${r.missed.join(', ')}`);
    if (r.wronglyFlagged.length) console.log(`  wrongly flagged: ${r.wronglyFlagged.join(', ')}`);
  }
}
report('all', messages);
