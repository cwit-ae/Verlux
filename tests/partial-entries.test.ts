import { verlux } from '../src/index';

/** Decisions from `scripts/audit-partial-entries.mjs`, entry by entry. */
describe('inside-word matches on names and ordinary words', () => {
  it.each([
    'duchess', 'archduchess', 'Duchesne', 'Duchene', 'scooter', 'scooters', 'Vanscooter',
    'grasshopper', 'grasshoppers', 'chinchilla', 'chincherinchee', 'cummerbund', 'kummerbund',
    'Cummerata', 'Kummerow', 'swanky', 'twinkie', 'twinkler', 'Ostwinkle', 'Parshotam',
    'Purushottam', 'shootaround', 'Glasscock', 'Gaydos', 'Gaydosh', 'Chesher', 'Chessher',
    'baksheeshes', 'europhilia', 'dolcetto', 'strapontin', 'shagginess', 'boongary',
    'seacunnies', 'poorness', 'Poornima', 'Sporn',
  ])('"%s" is clean', (word) => {
    for (const text of [word, word.toLowerCase(), `${word}!`]) {
      expect({ text, results: verlux.detect(text) }).toEqual({ text, results: [] });
    }
  });

  it.each([
    'duche', 'cooter', 'cooters', 'asshopper', 'chinc', 'chincs', 'cummer', 'cummers',
    'kummer', 'wanky', 'twink', 'twinks', 'twinked', 'shota', 'asscock', 'gaydo', 'heshe',
    'urophilia', 'dolcett', 'strapon', 'strapons', 'shaggin', 'boonga', 'boongas', 'cunnie',
    'cunnies',
    // Entries that keep inside-word matching.
    'porn', 'pornography', 'cyberporn', 'antiporn', 'motherfuckers', 'headfuck', 'knobheads',
    'nymphomaniac',
  ])('"%s" is still flagged', (word) => {
    expect(verlux.detect(word).length).toBeGreaterThan(0);
  });
});
