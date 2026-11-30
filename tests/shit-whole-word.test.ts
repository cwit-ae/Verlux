import { createInstance, verlux } from '../src/index';

/**
 * `shit` used to match inside longer words, so every name containing those
 * letters was reported as a medium-severity insult. It is now a whole-word
 * entry and its compounds are listed. These tests guard both directions:
 * names stay clean, and the compounds stay caught.
 */

const NAMES = [
  // South Asian given names and surnames
  'Harshit', 'Harshita', 'Harshith', 'Harshitha', 'Rakshit', 'Rakshita',
  'Rakshith', 'Rakshitha', 'Akshit', 'Akshita', 'Akshith', 'Akshitha',
  'Lakshit', 'Lakshita', 'Lakshitha', 'Dakshita', 'Dikshit', 'Dikshita',
  'Dikshitar', 'Deekshit', 'Deekshita', 'Deekshith', 'Deekshitha', 'Dishit',
  'Dishita', 'Parikshit', 'Mokshit', 'Mokshita', 'Ikshita', 'Kshitij',
  'Kshitija', 'Kshitiz', 'Ishit', 'Ishita', 'Nishit', 'Nishita', 'Nishith',
  'Nishitha', 'Rishit', 'Rishita', 'Rishitha', 'Hrishita', 'Krishita',
  'Darshit', 'Darshita', 'Varshit', 'Varshita', 'Varshitha', 'Arshita',
  'Anshita', 'Vanshita', 'Ashita', 'Ashitha', 'Yoshita', 'Joshita',
  'Joshitha', 'Shital', 'Shitala', 'Shitanshu', 'Shiti',
  // Japanese given names and surnames
  'Yamashita', 'Kinoshita', 'Matsushita', 'Morishita', 'Miyashita',
  'Takeshita', 'Iwashita', 'Sakashita', 'Mashita', 'Nishitani', 'Ishitani',
  'Yoshitaka', 'Yoshitomo', 'Yoshitsune', 'Yoshiteru', 'Toshitaka',
  'Ashitaka', 'Shitara',
  // Found in public name lists
  'Oshita', 'Eshita', 'Morishito', 'Bhushit', 'Bhooshit', 'Rushiti',
  'Livshits', 'Lifshitz', 'Lifshits',
];

describe('names containing "shit" are clean', () => {
  it.each(NAMES)('%s: alone, in any case, and in a sentence', (name) => {
    for (const text of [
      name,
      name.toLowerCase(),
      name.toUpperCase(),
      `Please ask ${name} to call me back.`,
    ]) {
      expect({ text, results: verlux.detect(text) }).toEqual({ text, results: [] });
    }
  });

  it.each(NAMES)('%s: possessive, hyphenated, email, handle and numbered', (name) => {
    const lower = name.toLowerCase();
    for (const text of [
      `${name}'s order`,
      `${name}’s order`,
      `${name}-Patel`,
      `Patel-${name}`,
      `${lower}@example.com`,
      `${lower}.patel@example.com`,
      `a.${lower}@example.com`,
      `${lower}_patel@example.com`,
      `@${lower}`,
      `${lower}99`,
      `(${name})`,
    ]) {
      expect({ text, results: verlux.detect(text) }).toEqual({ text, results: [] });
    }
  });

  it('stays clean when only English is loaded', () => {
    const en = createInstance({ languages: ['en'] });
    for (const name of NAMES) {
      expect({ name, results: en.detect(name) }).toEqual({ name, results: [] });
    }
  });
});

describe('"shit" and its compounds are still caught', () => {
  // Compounds that only the old substring match caught.
  const COMPOUNDS = [
    'shits', 'shitty', 'shittier', 'shitted', 'batshit', 'horseshit',
    'dogshit', 'chickenshit', 'ratshit', 'pigshit', 'bugshit', 'jackshit',
    'dipshits', 'shitshow', 'shitstorm', 'shitpost', 'shitposts',
    'shitposting', 'shitposter', 'shitlist', 'shitless', 'shitloads',
    'shitton', 'shitheads', 'shitholes', 'shitbird', 'shitlord', 'shitcan',
    'shitcoin', 'shitkicker', 'shitstirrer', 'shittalk', 'shittalking',
    'shitass', 'shitfest', 'shitbox', 'holyshit', 'ohshit', 'eatshit',
    'pieceofshit', 'fullofshit',
    // Inflections and common compounds found by testing words that were not
    // used to build the first version of the list.
    'shites', 'shitey', 'shittily', 'shittiness', 'shitshows', 'shitstorms',
    'shitlords', 'shitbirds', 'shitcoins', 'shitcanned', 'shitposters',
    'shitkickers', 'shitstirrers', 'shiteating', 'shitweasel', 'shitgibbon',
    'shitstick', 'shitehawk', 'hotshit', 'toughshit', 'nobullshit',
    'birdshit', 'crockofshit', 'sackofshit', 'loadofshit',
  ];

  it.each(COMPOUNDS)('%s', (word) => {
    for (const text of [word, word.toUpperCase(), `this is ${word} again`]) {
      const results = verlux.detect(text);
      expect({ text, found: results.length }).toEqual({ text, found: 1 });
      expect(results[0].severity).not.toBe('low');
    }
  });

  it('keeps reporting "dumbshits" as "dumbshit"', () => {
    expect(verlux.detect('dumbshits')[0]).toMatchObject({ matched: 'dumbshit' });
  });

  it.each([
    'shit', 'shite', 'sh1t', '$h!t', 'shiiiit', 's h i t', 's.h.i.t',
    'shit-show', "shit's broken", 'bullshit', 'shitting', 'shithead',
    'sh1tty', '$hitty', 'sh!tshow', 'b4tshit', 'shiiitty', 's h i t t y',
    's.h.i.t.s.h.o.w',
  ])('obfuscated or existing form: %s', (text) => {
    expect(verlux.detect(text).length).toBeGreaterThan(0);
  });

  it.each([
    // "!" decodes to "i", so a disguised word that ends in "!" reads "shiti".
    '$hit!', 'sh!t!', '$h!t!', '$h1t!',
  ])('disguised with a closing exclamation mark: %s', (text) => {
    expect(verlux.detect(text).length).toBeGreaterThan(0);
  });
});
