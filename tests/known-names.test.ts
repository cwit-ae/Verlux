import { createInstance, verlux } from '../src/index';

describe('knownNames', () => {
  const knownNames = ['Sofia Lund', 'Minh Phuc Vo'];

  it.each([
    'Sofia Lund called', 'sofia lund called', 'SOFIA LUND', 'Ask Sofia Lund!', "Sofia Lund's order",
    '(Sofia Lund)', 'Sofia-Lund', 'sofia.lund@example.com', 'Sofia  Lund', 'From: Minh Phuc Vo.',
  ])('clears the full name: "%s"', (text) => {
    expect(verlux.detect(text, { knownNames })).toEqual([]);
  });

  it('clears one part of a known name only with a sign that it is a name', () => {
    expect(verlux.detect('Ms Lund called', { knownNames })).toEqual([]);
    expect(verlux.detect('mera lund', { knownNames })).toHaveLength(1);
    expect(verlux.detect('Lund', { knownNames })).toHaveLength(1);
  });

  it('does not excuse the same word elsewhere in the message', () => {
    const text = 'Sofia Lund, mera lund';
    const results = verlux.detect(text, { knownNames });
    expect(results.map(r => r.position)).toEqual([[17, 21]]);
    // A whitelist entry does, which is why this option exists.
    expect(verlux.detect(text, { whitelist: ['lund'] })).toEqual([]);
  });

  it('needs the whole name, in order and not split across a sentence', () => {
    for (const text of ['Lund Sofia', 'Sofia. Lund', 'Sofia, Lund', 'Sofia and lund', 'Sofia Lunds']) {
      const plain = verlux.detect(text).length;
      expect({ text, found: verlux.detect(text, { knownNames }).length }).toEqual({ text, found: plain });
    }
    expect(verlux.detect('Sofia. Lund', { knownNames })).toHaveLength(1);
  });

  it('a one-word name is not a whitelist entry', () => {
    const one = { knownNames: ['Gaylord'] };
    expect(verlux.detect('Regards, Gaylord', one)).toEqual([]);
    expect(verlux.detect('Mr Gaylord called', one)).toEqual([]);
    expect(verlux.detect('you gaylord', one).length).toBeGreaterThan(0);
    expect(verlux.detect('you Gaylord', one).length).toBeGreaterThan(0);
    expect(verlux.detect('Mr Gaylord called').length).toBeGreaterThan(0);
  });

  it('works in the instance config and in score, isClean and censor', () => {
    const v = createInstance({ knownNames });
    expect(v.isClean('Sofia Lund called')).toBe(true);
    expect(v.score('Sofia Lund called').totalMatches).toBe(0);
    expect(v.censor('Sofia Lund, mera lund')).toBe('Sofia Lund, mera ****');
  });

  it('keeps positions right when the input needs Unicode folding', () => {
    const text = 'Ｓｏｆｉａ Lund, mera lund';
    expect(verlux.detect(text, { knownNames }).map(r => r.position)).toEqual([[17, 21]]);
  });

  it('does not clear abuse that only overlaps a name', () => {
    expect(verlux.detect('Sofia Lund you fucker', { knownNames })[0]).toMatchObject({ severity: 'high' });
  });

  it('rejects invalid values', () => {
    for (const bad of ['Sofia', [1], [''], ['  ']]) {
      expect(() => verlux.detect('x', { knownNames: bad as unknown as string[] })).toThrow(TypeError);
    }
  });
});
