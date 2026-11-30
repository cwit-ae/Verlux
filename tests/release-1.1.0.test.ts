import { createInstance, verlux } from '../src/index';

describe('abuse missed before 1.1.0', () => {
  it.each(['stfu', 'STFU', 'just stfu already', 'fukc', 'FUKC', 'fukc you'])(
    'reports "%s" as "fuck"',
    (text) => {
      expect(verlux.detect(text)[0]).toMatchObject({ matched: 'fuck', severity: 'high' });
    }
  );

  it.each(['hope you die', 'I hope you die', 'i hope u die', 'I HOPE YOU DIE!', 'hope you die soon'])(
    'reports "%s" as a high-severity threat',
    (text) => {
      expect(verlux.detect(text)).toEqual([
        expect.objectContaining({
          matched: 'hope you die', matchType: 'phrase', severity: 'high', category: 'threat',
        }),
      ]);
    }
  );

  it.each([
    'I hope you die laughing',
    'I hope you die happy',
    'I hope you die peacefully in your sleep at 100',
    'I hope you die of laughter',
    'I hope you diet well',
    'I hope you had a good day',
    'hope you did well',
  ])('leaves "%s" clean', (text) => {
    expect(verlux.detect(text)).toEqual([]);
  });

  it('only excuses "of laughter", not every "of"', () => {
    expect(verlux.detect('I hope you die of cancer').map(r => r.matched)).toContain('hope you die');
  });
});

describe('`original` is the exact source text', () => {
  it.each([
    ['a s s h o l e', 'a s s h o l e', 'asshole'],
    ['you F  U\tC K er', 'F  U\tC K', 'fuck'],
    ['well, s h i t happens', 's h i t', 'shit'],
  ])('%j → %j', (text, original, matched) => {
    const [result] = verlux.detect(text);
    expect(result).toMatchObject({ original, matched });
  });

  it.each([
    'a s s h o l e', 'fuck this', '@$$hole!', "bitch's", '"shit"', 'f.u.c.k off',
    'ｆ ｕ ｃ ｋ', 'you are a piece of shit',
  ])('matches the reported position in %j', (text) => {
    const results = verlux.detect(text);
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) expect(r.original).toBe(text.slice(...r.position));
  });
});

describe('German "bitte" ("please")', () => {
  it.each([
    'bitte', 'Bitte', 'Ja, bitte!', 'Bitte!!', '(bitte!!!)', 'Wie bitte?!',
    'Können Sie mir bitte helfen?',
  ])(
    'is clean by default: "%s"',
    (text) => {
      expect(verlux.detect(text)).toEqual([]);
    }
  );

  it('is still flagged when only French is loaded', () => {
    const fr = createInstance({ languages: ['fr'] });
    expect(fr.detect('bitte')[0]).toMatchObject({ matched: 'bite', language: 'fr' });
  });

  it('does not excuse the other French spellings', () => {
    for (const word of ['bittes', 'b1te']) {
      expect(verlux.detect(word)[0]).toMatchObject({ matched: 'bite', language: 'fr' });
    }
  });
});

describe('insults that must not be lost by excusing "bitte!"', () => {
  // These plain words are safelisted; with "!" they have always been caught.
  it.each(['you dick!', 'what a loser!', 'rand!'])('still flags "%s"', (text) => {
    expect(verlux.detect(text).length).toBeGreaterThan(0);
  });
});

describe('the surname "Putin"', () => {
  const TEXTS = [
    'Putin', 'putin', 'PUTIN', 'Putin!', 'Putin!!', '(Putin)', '*Putin*',
    "Putin's speech", 'Putin-Biden summit', '@putin', 'putin@example.com',
    'Vladimir Putin spoke today.',
  ];

  it.each(TEXTS)('is clean by default and in French: "%s"', (text) => {
    expect(verlux.detect(text)).toEqual([]);
    expect(createInstance({ languages: ['fr'] }).detect(text)).toEqual([]);
  });

  it.each(['putain', 'Putain!', 'putains', 'poutain', 'put@in', 'ptn'])(
    'does not excuse the French "putain": "%s"',
    (text) => {
      expect(verlux.detect(text)[0]).toMatchObject({ matched: 'putain', language: 'fr' });
    }
  );
});
