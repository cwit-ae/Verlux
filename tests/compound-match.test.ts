import { createInstance, verlux } from '../src/index';

/**
 * `compoundMatch` entries match inside a longer word only when everything
 * left over is an ordinary word of at least three letters.
 */
describe('compound matching', () => {
  it.each([
    'shitmagnet', 'totalshit', 'shitbucket', 'stupidshit', 'monkeyshit', 'shitservice',
    'SHITMAGNET', '$hitmagnet', 'sh1tbucket', 'what a shitphone!',
  ])('flags "%s" as "shit"', (text) => {
    expect(verlux.detect(text)).toEqual([
      expect.objectContaining({ matched: 'shit', severity: 'medium', matchType: 'normalized' }),
    ]);
  });

  it('flags a word on both sides only when both are ordinary words', () => {
    expect(verlux.detect('dogshitbucket')).toHaveLength(1);
    expect(verlux.detect('takeshita')).toEqual([]);
    expect(verlux.detect('takeshitara')).toEqual([]);
    expect(verlux.detect('harshitbucket')).toEqual([]);
  });

  it.each([
    'cars-hit', 'cars/hit', 'cars.hit.trees', 'dogs_hit', 'english-items', 'a cash-item',
    'push-it', 'publish-it-now',
  ])('does not join separate words: "%s"', (text) => {
    expect(verlux.detect(text)).toEqual([]);
  });

  it('is opt-in for custom words, and validated', () => {
    const base = {
      word: 'zorgle', normalized: [], aliases: [], language: 'en',
      severity: 'low' as const, category: 'insult' as const, allowPartialMatch: false,
    };
    const off = createInstance({ fuzzyMatch: false });
    off.addWords([base]);
    expect(off.detect('zorglemagnet')).toEqual([]);
    const on = createInstance({ fuzzyMatch: false });
    on.addWords([{ ...base, compoundMatch: true } as typeof base]);
    expect(on.detect('zorglemagnet')).toHaveLength(1);
    expect(on.detect('zorglexyz')).toEqual([]);
    expect(() => on.addWords([{ ...base, compoundMatch: "yes" } as unknown as typeof base]))
      .toThrow(TypeError);
  });

  it('respects the whitelist and minSeverity', () => {
    expect(verlux.detect('shitmagnet', { whitelist: ['shitmagnet'] })).toEqual([]);
    expect(verlux.detect('shitmagnet', { minSeverity: 'high' })).toEqual([]);
  });
});
