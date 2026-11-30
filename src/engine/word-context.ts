/**
 * Context for single words: when a match on an ambiguous word is really a
 * name, a word in another language, or an animal.
 *
 * Only the words in `AMBIGUOUS_WORDS` are considered. Each needs positive
 * evidence to be cleared; when the evidence is missing or mixed, the match
 * stays. Clues are tried in this order:
 *   1. sentence language  "Le retard est de deux heures"
 *   2. signs of a name    "Regards, Phuc Nguyen"
 *   3. who it is aimed at "kutta ghar ke bahar hai"
 *
 * Also home to the `knownNames` check, which shares the signs of a name.
 */

import type { Token } from './tokenizer.js';

const words = (list: string): ReadonlySet<string> => new Set(list.trim().split(/\s+/));

const MARKS_RE = /\p{M}/gu;

/** Lowercased, without accents. */
const key = (value: string): string =>
  value.normalize('NFD').replace(MARKS_RE, '').toLowerCase();

/** "Lund", not "lund" or "LUND". */
const isTitleCase = (value: string): boolean => /^\p{Lu}\p{Ll}+$/u.test(value);

const gap = (a: Token, b: Token, input: string): string => input.slice(a.end, b.start);

const SPACES_RE = /^[ \t]+$/;
const SENTENCE_END_RE = /[.!?;\n\r]/;

/**
 * How many words on each side a rule may read. This runs once per match, so
 * reading a whole unpunctuated message each time would be quadratic.
 */
const MAX_SENTENCE_REACH = 40;

/**
 * Keys of the words in the same sentence, and where token `i` is in them.
 * Null when the sentence is too long to read in full: the evidence is then
 * incomplete, and the match stays.
 */
function sentenceAround(
  tokens: readonly Token[], i: number, input: string
): { keys: string[]; at: number } | null {
  let first = i;
  while (first > 0 && !SENTENCE_END_RE.test(gap(tokens[first - 1], tokens[first], input))) {
    if (i - --first > MAX_SENTENCE_REACH) return null;
  }
  let last = i;
  while (
    last < tokens.length - 1 &&
    !SENTENCE_END_RE.test(gap(tokens[last], tokens[last + 1], input))
  ) {
    if (++last - i > MAX_SENTENCE_REACH) return null;
  }
  return { keys: tokens.slice(first, last + 1).map(t => key(t.value)), at: i - first };
}

// ── Clue 1: sentence language ──────────────────────────────────────────────

const ENGLISH = words(`
  the is are was were you your he she they we of to and for with this that
  what my so not it be have u ur r im hes shes youre theyre
`);
const FRENCH = words(`
  le la les des du de un une est sont et nous vous pour dans avec sur votre
  notre ce cette deux ont avons sommes au aux en
`);
const SPANISH = words(`
  el la los las del de un una es son y para con en mi tu su este esta quiero
  tengo hay por
`);

/**
 * At least two different words of the language, more than of `other`, and no
 * English ones. French and Spanish share "un", "de" and "la", so a tie says
 * nothing about which one it is.
 */
function isWrittenIn(
  language: ReadonlySet<string>, other: ReadonlySet<string>, keys: readonly string[]
): boolean {
  const unique = [...new Set(keys)];
  if (unique.some(k => ENGLISH.has(k))) return false;
  const count = unique.filter(k => language.has(k)).length;
  return count >= 2 && count > unique.filter(k => other.has(k)).length;
}

const FRENCH_AIMED = words('tu toi t es etes espece sale gros grosse petit petite');
const FRENCH_TO_HAVE = words('a ai as ont avons avez aura auront pris prend');
const TIME_UNITS = words('minute minutes heure heures jour jours semaine semaines mois');
const FRENCH_DETERMINERS = words('la le votre notre cette ce');
const DELAYED_THINGS = words('livraison commande paiement expedition');

/**
 * "retard" is French for "delay". A French sentence is not enough evidence
 * ("le retard de la famille" is a person), so it must also be one of the
 * usual ways to say something is late.
 */
function isFrenchDelay(keys: readonly string[], at: number): boolean {
  if (!isWrittenIn(FRENCH, SPANISH, keys) || keys.some(k => FRENCH_AIMED.has(k))) return false;
  const word = (offset: number): string => keys[at + offset] ?? '';
  // "en retard"
  if (word(-1) === 'en') return true;
  // "a du retard", but not "la mère du retard"
  if (word(-1) === 'du') return FRENCH_TO_HAVE.has(word(-2));
  // "deux heures de retard"
  if (word(-1) === 'de') return TIME_UNITS.has(word(-2));
  if (word(-1) !== 'le') return false;
  // "le retard est de deux heures"
  if (word(1) === 'est' && word(2) === 'de') return TIME_UNITS.has(word(4));
  // "le retard de livraison", "le retard de votre commande", at the end of
  // the sentence so that nothing after it can make it a person
  if (word(1) !== 'de') return false;
  const thing = FRENCH_DETERMINERS.has(word(2)) ? 3 : 2;
  return DELAYED_THINGS.has(word(thing)) && word(thing + 1) === '';
}

const SPANISH_AIMED = words(`
  eres sos puto puta mierda maldito sucio pinche asqueroso odio tu ese esos
`);
// No animals ("perro negro" can be an insult), and no "té": without its
// accent it reads as "te" ("you").
const SPANISH_THINGS = words(`
  color coche carro auto vestido traje zapato bolso abrigo pantalon sombrero
  telefono movil cafe pan arroz humor agujero mercado cuadro fondo boton
  cable papel lapiz
`);

/** "negro" is Spanish for "black", but only clearly so when it describes a thing. */
function isSpanishColour(keys: readonly string[], at: number): boolean {
  if (!isWrittenIn(SPANISH, FRENCH, keys) || keys.some(k => SPANISH_AIMED.has(k))) return false;
  const before = keys[at - 1] ?? '';
  const beforeThat = keys[at - 2] ?? '';
  return (
    SPANISH_THINGS.has(before) ||
    ((before === 'es' || before === 'era') && SPANISH_THINGS.has(beforeThat)) ||
    (before === 'y' && beforeThat === 'blanco')
  );
}

// ── Clue 2: signs of a name ────────────────────────────────────────────────

const TITLES = words('mr mrs ms miss dr prof');
const GREETINGS = words('dear regards sincerely');
/** Words that can follow a name without turning it into abuse. */
const AFTER_NAME = words(`
  called calls will would has had was asked asks said says emailed wrote
  wants needs and from
`);

/** Nothing after the name changes its meaning: "Phuc, …", not "Phuc you". */
function endsAsName(tokens: readonly Token[], i: number, input: string): boolean {
  const next = tokens[i + 1];
  if (!next) return true;
  const between = gap(tokens[i], next, input);
  if (/^['‘’]$/.test(between)) return key(next.value) === 's';
  if (/^[)"”]?[.,;:!?)\n\r]/.test(between)) return true;
  return SPACES_RE.test(between) && AFTER_NAME.has(next.value);
}

/** A title, greeting, sign-off or "my name is" right before token `i`. */
function isIntroduced(tokens: readonly Token[], i: number, input: string): boolean {
  const prev = tokens[i - 1];
  if (!prev) return false;
  const between = gap(prev, tokens[i], input);
  const prevKey = key(prev.value);
  if (TITLES.has(prevKey)) return /^\.?[ \t]+$/.test(between);
  if (GREETINGS.has(prevKey)) return /^,?\s+$/.test(between);
  return (
    prevKey === 'is' && SPACES_RE.test(between) &&
    i >= 3 && key(tokens[i - 2].value) === 'name' && key(tokens[i - 3].value) === 'my'
  );
}

/** Whether the word at `i` is introduced, capitalised and used like a name. */
function looksLikeName(tokens: readonly Token[], i: number, input: string): boolean {
  return (
    isTitleCase(tokens[i].value) &&
    isIntroduced(tokens, i, input) &&
    endsAsName(tokens, i, input)
  );
}

/** Whether the neighbour at `j` is capitalised, listed and separated only by spaces. */
function isNeighbour(
  tokens: readonly Token[], i: number, j: number, input: string, list: ReadonlySet<string>
): boolean {
  const other = tokens[j];
  if (!other || !isTitleCase(other.value) || !list.has(key(other.value))) return false;
  return SPACES_RE.test(j > i ? gap(tokens[i], other, input) : gap(other, tokens[i], input));
}

// Short surnames that are also words or insults (Ho, Do, To, Ly) are left out.
const VIETNAMESE_SURNAMES = words(`
  nguyen tran pham huynh hoang phan dang duong dinh truong trinh
`);
const VIETNAMESE_MIDDLE_NAMES = words('van thi duc minh hong huu quang');

function isPhucName(tokens: readonly Token[], i: number, input: string): boolean {
  if (!isTitleCase(tokens[i].value)) return false;
  if (isNeighbour(tokens, i, i + 1, input, VIETNAMESE_SURNAMES)) return true;
  if (!endsAsName(tokens, i, input)) return false;
  if (isNeighbour(tokens, i, i - 1, input, VIETNAMESE_SURNAMES)) return true;
  return (
    isNeighbour(tokens, i, i - 1, input, VIETNAMESE_MIDDLE_NAMES) &&
    isNeighbour(tokens, i - 1, i - 2, input, VIETNAMESE_SURNAMES)
  );
}

const SCANDINAVIAN_GIVEN_NAMES = words(`
  anders anna astrid bjorn emma erik eva fredrik gustav henrik ingrid johan
  karin karl kristian lars magnus maria mikael nils oskar per peter sara
  sofia sven thomas
`);
const UNIVERSITY = words('university');
const SWEDEN = words('sweden');
const HINDI = words(`
  mera meri mere tera teri tere apna uska hai hain le lo pe par ka ki ke
  choos chus chod mu muh
`);

function isLundName(tokens: readonly Token[], i: number, input: string): boolean {
  if (!isTitleCase(tokens[i].value)) return false;
  if (isNeighbour(tokens, i, i + 1, input, UNIVERSITY)) return true;
  const next = tokens[i + 1];
  if (
    next && SWEDEN.has(key(next.value)) && isTitleCase(next.value) &&
    /^,?[ \t]+$/.test(gap(tokens[i], next, input))
  ) {
    return true;
  }
  return (
    isNeighbour(tokens, i, i - 1, input, SCANDINAVIAN_GIVEN_NAMES) &&
    endsAsName(tokens, i, input)
  );
}

// ── Clue 3: who it is aimed at ─────────────────────────────────────────────

const DOG_OWNERS = words('ek mera hamara humara paltu');
const DOG_FACTS = words('ghar bahar andar bhonk bimar beemar');
/** Every word after "kutta" must be one of these or a `DOG_FACTS` word. */
const DOG_FILLERS = words('ke mein me par pe raha hai tha bahut abhi');
const HINDI_AIMED = words(`
  tu tum tumhara tera teri tere tujhe aap yeh ye woh wo voh saala sala saale
  kahin kya nikal bhag hat chup ja jaa ho
`);
const HINDI_STATEMENT_ENDS = words('hai tha');

/** "kutta" is a dog when a plain statement says where it is or what it does. */
function isActualDog(keys: readonly string[], at: number): boolean {
  if (keys.some(k => HINDI_AIMED.has(k))) return false;
  if (at > 0 && !keys.slice(0, at).every(k => DOG_OWNERS.has(k))) return false;
  // "kutta manager bahar hai" calls a manager a dog, so the fact has to come
  // right after "kutta" and nothing unexpected may follow.
  const after = keys.slice(at + 1);
  return (
    DOG_FACTS.has(after[0] ?? '') &&
    after.every(k => DOG_FACTS.has(k) || DOG_FILLERS.has(k)) &&
    HINDI_STATEMENT_ENDS.has(after[after.length - 1])
  );
}

// ── The list ───────────────────────────────────────────────────────────────

type Rule = (tokens: readonly Token[], i: number, input: string) => boolean;

const AMBIGUOUS_WORDS: ReadonlyMap<string, Rule> = new Map<string, Rule>([
  ['retard', (tokens, i, input) => {
    const sentence = sentenceAround(tokens, i, input);
    return sentence !== null && isFrenchDelay(sentence.keys, sentence.at);
  }],
  ['negro', (tokens, i, input) => {
    const sentence = sentenceAround(tokens, i, input);
    return sentence !== null && isSpanishColour(sentence.keys, sentence.at);
  }],
  ['phuc', (tokens, i, input) =>
    looksLikeName(tokens, i, input) || isPhucName(tokens, i, input)],
  ['lund', (tokens, i, input) => {
    if (!looksLikeName(tokens, i, input) && !isLundName(tokens, i, input)) return false;
    const sentence = sentenceAround(tokens, i, input);
    return sentence !== null && !sentence.keys.some(k => HINDI.has(k));
  }],
  ['kutta', (tokens, i, input) => {
    const sentence = sentenceAround(tokens, i, input);
    return sentence !== null && isActualDog(sentence.keys, sentence.at);
  }],
]);

/** Whether the context shows that the word at `i` is not abuse. */
export function isClearedByContext(
  tokens: readonly Token[], i: number, input: string
): boolean {
  const { value, start, end } = tokens[i];
  // Letters typed with spaces between them are a disguise, not a normal word.
  if (end - start !== value.length) return false;
  const rule = AMBIGUOUS_WORDS.get(value.toLowerCase());
  return rule !== undefined && rule(tokens, i, input);
}

// ── knownNames ─────────────────────────────────────────────────────────────

/** What may join the parts of one name: "Sofia Lund", "Sofia-Lund", "sofia.lund". */
const NAME_JOINER_RE = /^(?:[ \t]+|[-._'‘’])$/;

/**
 * Whether tokens `first..last` are part of a known name. Either the whole
 * name is there, or it is one part of the name used with a title, greeting or
 * sign-off ("Ms Lund"). The word on its own is not enough, so the same word
 * used as abuse elsewhere in the message is still flagged.
 */
export function isPartOfKnownName(
  names: readonly (readonly string[])[],
  tokens: readonly Token[],
  first: number,
  last: number,
  input: string
): boolean {
  const size = last - first + 1;
  for (const name of names) {
    if (size === 1 && name.includes(tokens[first].value.toLowerCase()) &&
        looksLikeName(tokens, first, input)) {
      return true;
    }
    if (name.length < 2) continue;
    for (let start = Math.max(0, last - name.length + 1); start <= first; start++) {
      const matches = name.every((part, k) => {
        const token = tokens[start + k];
        return (
          token !== undefined && token.value.toLowerCase() === part &&
          (k === 0 || NAME_JOINER_RE.test(gap(tokens[start + k - 1], token, input)))
        );
      });
      if (matches) return true;
    }
  }
  return false;
}
