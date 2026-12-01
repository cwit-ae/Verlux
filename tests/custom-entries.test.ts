import { createInstance } from '../src/index';
import type { DictionaryEntry, PhraseEntry } from '../src/index';
import * as matcher from '../src/engine/matcher';

// Counts real index builds. Every cached index starts as a build, so this
// shows whether the per-call cache can grow without reading its internals.
jest.mock('../src/engine/matcher', () => {
  const actual = jest.requireActual('../src/engine/matcher');
  return { ...actual, buildIndex: jest.fn(actual.buildIndex) };
});
const buildIndex = matcher.buildIndex as jest.MockedFunction<typeof matcher.buildIndex>;

const word = (value: string, extra: Partial<DictionaryEntry> = {}): DictionaryEntry => ({
  word: value,
  normalized: [],
  language: 'en',
  severity: 'low',
  category: 'other',
  allowPartialMatch: false,
  aliases: [],
  ...extra,
});

const phrase = (value: string, extra: Partial<PhraseEntry> = {}): PhraseEntry => ({
  phrase: value,
  words: value.split(' '),
  language: 'en',
  severity: 'low',
  category: 'other',
  ...extra,
});

const matched = (
  v: ReturnType<typeof createInstance>,
  text: string,
  languages?: string[]
): string[] => v.detect(text, languages && { languages }).map(r => r.matched);

describe('custom words and phrases are kept', () => {
  it('keeps earlier words when addWords is called again', () => {
    const v = createInstance();
    v.addWords([word('zorbleflax')]);
    v.addWords([word('quibblenax')]);
    expect(matched(v, 'zorbleflax quibblenax')).toEqual(['zorbleflax', 'quibblenax']);
  });

  it('keeps earlier phrases when addPhrases is called again', () => {
    const v = createInstance();
    v.addPhrases([phrase('mimsy borogove wabe')]);
    v.addPhrases([phrase('slithy tove gimble')]);
    expect(matched(v, 'mimsy borogove wabe')).toEqual(['mimsy borogove wabe']);
    expect(matched(v, 'slithy tove gimble')).toEqual(['slithy tove gimble']);
  });

  it('keeps custom words when addPhrases is called', () => {
    const v = createInstance();
    v.addWords([word('zorbleflax')]);
    v.addPhrases([phrase('mimsy borogove wabe')]);
    expect(matched(v, 'zorbleflax')).toEqual(['zorbleflax']);
  });

  it('keeps custom phrases when addWords is called', () => {
    const v = createInstance();
    v.addPhrases([phrase('mimsy borogove wabe')]);
    v.addWords([word('zorbleflax')]);
    expect(matched(v, 'mimsy borogove wabe')).toEqual(['mimsy borogove wabe']);
  });

  it('keeps a word whose entry object is reused for the next one', () => {
    const v = createInstance();
    const entry = word('zorbleflax');
    v.addWords([entry]);
    entry.word = 'quibblenax';
    v.addWords([entry]);
    expect(matched(v, 'zorbleflax quibblenax')).toEqual(['zorbleflax', 'quibblenax']);
  });

  it('does not share custom words between instances', () => {
    createInstance().addWords([word('zorbleflax')]);
    expect(matched(createInstance(), 'zorbleflax')).toEqual([]);
  });
});

describe('adding the same entry again', () => {
  it('replaces the earlier word instead of piling up', () => {
    const v = createInstance();
    v.addWords([word('zorbleflax'), word('quibblenax')]);
    const size = buildIndex.mock.lastCall![0].length;
    v.addWords([word('Zorbleflax', { severity: 'high' })]);
    expect(buildIndex.mock.lastCall![0].length).toBe(size);
    expect(v.detect('zorbleflax')[0].severity).toBe('high');
    expect(matched(v, 'quibblenax')).toEqual(['quibblenax']);
  });

  it('replaces the earlier phrase instead of piling up', () => {
    const v = createInstance();
    v.addPhrases([phrase('mimsy borogove wabe'), phrase('slithy tove gimble')]);
    const size = buildIndex.mock.lastCall![1]!.length;
    v.addPhrases([phrase('Mimsy borogove wabe', { severity: 'high' })]);
    expect(buildIndex.mock.lastCall![1]!.length).toBe(size);
    expect(v.detect('mimsy borogove wabe')[0].severity).toBe('high');
    expect(matched(v, 'slithy tove gimble')).toEqual(['slithy tove gimble']);
  });
});

describe('an entry that cannot be indexed', () => {
  it('is not kept, so later additions still work', () => {
    const v = createInstance();
    v.addWords([word('zorbleflax')]);
    expect(() => v.addWords([word('broken', { aliases: [1 as unknown as string] })])).toThrow();
    v.addWords([word('quibblenax')]);
    expect(matched(v, 'zorbleflax quibblenax')).toEqual(['zorbleflax', 'quibblenax']);
  });
});

describe('custom entries with per-call languages', () => {
  it('finds custom words and phrases in the requested language', () => {
    const v = createInstance();
    v.addWords([word('zorbleflax')]);
    v.addPhrases([phrase('mimsy borogove wabe')]);
    expect(matched(v, 'zorbleflax', ['en'])).toEqual(['zorbleflax']);
    expect(matched(v, 'mimsy borogove wabe', ['en'])).toEqual(['mimsy borogove wabe']);
  });

  it('does not report them for a different language', () => {
    const v = createInstance();
    v.addWords([word('zorbleflax')]);
    v.addPhrases([phrase('mimsy borogove wabe')]);
    expect(matched(v, 'zorbleflax mimsy borogove wabe', ['fr'])).toEqual([]);
  });

  it('finds entries added after that language was first used', () => {
    const v = createInstance();
    expect(matched(v, 'zorbleflax mimsy borogove wabe', ['en'])).toEqual([]);
    v.addWords([word('zorbleflax')]);
    expect(matched(v, 'zorbleflax', ['en'])).toEqual(['zorbleflax']);
    v.addPhrases([phrase('mimsy borogove wabe')]);
    expect(matched(v, 'mimsy borogove wabe', ['en'])).toEqual(['mimsy borogove wabe']);
  });

  it('supports a language that only custom entries use', () => {
    const v = createInstance();
    v.addWords([word('zorbleflax', { language: 'xx' })]);
    v.addPhrases([phrase('mimsy borogove wabe', { language: 'yy' })]);
    expect(matched(v, 'zorbleflax', ['xx'])).toEqual(['zorbleflax']);
    expect(matched(v, 'mimsy borogove wabe', ['yy'])).toEqual(['mimsy borogove wabe']);
  });
});

describe('per-call language cache', () => {
  const buildsDuring = (run: () => void): number => {
    const before = buildIndex.mock.calls.length;
    run();
    return buildIndex.mock.calls.length - before;
  };

  it('builds nothing new for unknown, repeated or reordered codes', () => {
    const v = createInstance();
    v.detect('hello', { languages: ['en', 'fr'] });
    expect(buildsDuring(() => {
      for (let i = 0; i < 20; i++) v.detect('hello', { languages: ['en', `x${i}`, 'fr'] });
      v.detect('hello', { languages: ['fr', 'en', 'en'] });
    })).toBe(0);
  });

  it('shares one index between lists with no known code', () => {
    const v = createInstance();
    expect(buildsDuring(() => {
      for (let i = 0; i < 20; i++) {
        expect(v.detect('fuck', { languages: [`x${i}`] })).toEqual([]);
      }
    })).toBe(1);
  });

  it('keeps every combination of built-in languages', () => {
    const v = createInstance();
    const codes = v.languages();
    const everyCombination = (): void => {
      for (let mask = 0; mask < 2 ** codes.length; mask++) {
        v.detect('hello', { languages: codes.filter((_, i) => mask & (1 << i)) });
      }
    };
    everyCombination();
    expect(buildsDuring(everyCombination)).toBe(0);
  });

  it('drops the oldest index once custom languages exceed the limit', () => {
    const v = createInstance();
    const codes = Array.from({ length: 2 ** v.languages().length + 1 }, (_, i) => `x${i}`);
    v.addWords(codes.map(language => word('zorbleflax', { language })));
    for (const code of codes) v.detect('hello', { languages: [code] });

    expect(buildsDuring(() => v.detect('hello', { languages: [codes[codes.length - 1]] }))).toBe(0);
    expect(buildsDuring(() => v.detect('hello', { languages: [codes[0]] }))).toBe(1);
    expect(matched(v, 'zorbleflax', [codes[0]])).toEqual(['zorbleflax']);
  });
});
