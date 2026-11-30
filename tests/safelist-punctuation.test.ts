import { createInstance, verlux } from '../src/index';

describe('safelisted words with punctuation attached', () => {
  const WRAP: Array<[string, (w: string) => string]> = [
    ['w!', w => `${w}!`], ['w!!!!', w => `${w}!!!!`], ['w?!', w => `${w}?!`],
    ['w!?', w => `${w}!?`], ['*w*', w => `*${w}*`], ['**w**', w => `**${w}**`],
    ['~w~', w => `~${w}~`], ['"w!"', w => `"${w}!"`], ['w-', w => `${w}-`],
    ['-w', w => `-${w}`], ['w/', w => `${w}/`], ['—w', w => `—${w}`],
    ['¡w!', w => `¡${w}!`],
  ];

  it.each(WRAP)('stay clean as %s', (_label, wrap) => {
    for (const word of ['bitte', 'Dikshit', 'Dishit', 'bite', 'con', 'nike', 'sagging', 'twinkle']) {
      const text = wrap(word);
      expect({ text, results: verlux.detect(text) }).toEqual({ text, results: [] });
    }
  });

  describe('"rand": the currency, or a disguised "randi"', () => {
    it.each(['rand', '500 rand', '*rand*', 'rand?', '(rand)', 'rand-', 'South African Rand.'])(
      'currency: "%s" is clean',
      (text) => expect(verlux.detect(text)).toEqual([])
    );
    it.each(['rand!', '500 rand!', 'rand!!', 'rand|', '*rand!*', '"rand!"', 'tu rand! hai'])(
      'disguise: "%s" is flagged',
      (text) => expect(verlux.detect(text)[0]).toMatchObject({ matched: 'randi' })
    );
  });

  // Symbols that stand for letters are not punctuation.
  it.each(['$hit', '@ss', 'b!te', 'a$$', '@$$hole!', '*fuck*', 'fuck!', '~shit~', '*bitch*'])(
    'still flags "%s"',
    (text) => expect(verlux.detect(text).length).toBeGreaterThan(0)
  );

  // Safelisted for an ordinary sense, but also real insults or slurs.
  it.each([
    'you dick!', 'what a loser!', 'pansies!', 'dike!', 'you dike!!', '*dike*', 'pouf!', '*pouf*',
  ])('still flags "%s"', (text) => {
    expect(verlux.detect(text).length).toBeGreaterThan(0);
  });

  it.each(['dike', 'The dike held back the flood.', 'pouf', 'a velvet pouf, two chairs'])(
    'leaves the ordinary sense clean: "%s"',
    (text) => expect(verlux.detect(text)).toEqual([])
  );

  it('only excuses words that are safe in the loaded languages', () => {
    const fr = createInstance({ languages: ['fr'] });
    for (const text of ['bitte!', '*bite*', 'con!']) expect(fr.detect(text)).toHaveLength(1);
  });
});
