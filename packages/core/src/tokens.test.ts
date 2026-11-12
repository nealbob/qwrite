import { describe, expect, it } from 'vitest';
import { diffTokens, tokenize } from './tokens.js';

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomText(r: () => number, n: number): string {
  const alphabet = ['a', 'b', 'word', 'Wörd', ' ', '  ', '\t', '\n', '\r\n', '\n\n', '*', '_', '[', ']', '{', '.', ',', '😀', 'é', '\r', '-'];
  let s = '';
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)];
  return s;
}

describe('tokenize', () => {
  it('splits words, whitespace runs, newline runs and punctuation', () => {
    expect(tokenize('Hello,  *world*\n\nnext\r\nline')).toEqual([
      'Hello', ',', '  ', '*', 'world', '*', '\n\n', 'next', '\r\n', 'line',
    ]);
    expect(tokenize('café 😀x')).toEqual(['café', ' ', '😀', 'x']);
    expect(tokenize('')).toEqual([]);
  });

  it('is lossless on random input', () => {
    const r = rng(3);
    for (let i = 0; i < 2000; i++) {
      const s = randomText(r, Math.floor(r() * 60));
      expect(tokenize(s).join('')).toBe(s);
    }
  });
});

describe('diffTokens', () => {
  it('reconstructs both sides', () => {
    const r = rng(11);
    for (let i = 0; i < 1500; i++) {
      const a = tokenize(randomText(r, Math.floor(r() * 40)));
      const b = r() < 0.5 ? tokenize(randomText(r, Math.floor(r() * 40))) : mutate(a, r);
      const ops = diffTokens(a, b);
      const left = ops.filter((o) => o.op !== 'ins').flatMap((o) => o.tokens);
      const right = ops.filter((o) => o.op !== 'del').flatMap((o) => o.tokens);
      expect(left).toEqual(a);
      expect(right).toEqual(b);
      for (let k = 1; k < ops.length; k++) expect(ops[k].op === ops[k - 1].op).toBe(false);
    }
  });

  it('finds a minimal diff for a one-word change', () => {
    const ops = diffTokens(tokenize('the quick brown fox'), tokenize('the slow brown fox'));
    expect(ops).toEqual([
      { op: 'same', tokens: ['the', ' '] },
      { op: 'del', tokens: ['quick'] },
      { op: 'ins', tokens: ['slow'] },
      { op: 'same', tokens: [' ', 'brown', ' ', 'fox'] },
    ]);
  });

  it('handles empty sides', () => {
    expect(diffTokens([], [])).toEqual([]);
    expect(diffTokens(['a'], [])).toEqual([{ op: 'del', tokens: ['a'] }]);
    expect(diffTokens([], ['a'])).toEqual([{ op: 'ins', tokens: ['a'] }]);
  });

  it('copes with large inputs quickly', () => {
    const words: string[] = [];
    const r = rng(5);
    for (let i = 0; i < 20000; i++) words.push('w' + Math.floor(r() * 500), ' ');
    const b = words.slice();
    for (let i = 0; i < 200; i++) b[Math.floor(r() * b.length)] = 'CHANGED';
    const t0 = Date.now();
    const ops = diffTokens(words, b);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(ops.filter((o) => o.op !== 'del').flatMap((o) => o.tokens)).toEqual(b);
  });
});

function mutate(a: string[], r: () => number): string[] {
  const b = a.slice();
  const n = Math.floor(r() * 5);
  for (let i = 0; i < n; i++) {
    const p = Math.floor(r() * (b.length + 1));
    const x = r();
    if (x < 0.33) b.splice(p, 1);
    else if (x < 0.66) b.splice(p, 0, 'new');
    else b[p] = 'chg';
  }
  return b.filter((t) => t !== undefined);
}
