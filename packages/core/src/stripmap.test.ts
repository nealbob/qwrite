import { describe, expect, it } from 'vitest';
import { stripComments, stripCommentsWithMap } from './index.js';

const T = 'Pre {==anchor words==}{>>@n #c1: q<<}{>>@m: r<<} post.';

describe('stripCommentsWithMap', () => {
  it('matches stripComments and maps interior offsets exactly', () => {
    const m = stripCommentsWithMap(T);
    expect(m.text).toBe('Pre anchor words post.');
    expect(m.text).toBe(stripComments(T));
    expect(m.toOriginal(0)).toBe(0);
    expect(m.toOriginal(2)).toBe(2);
    // inside the anchor
    expect(T.slice(m.toOriginal(8, 'start'))).toMatch(/^or words==\}/);
    // inside the prose after the thread
    expect(T.slice(m.toOriginal(m.text.length - 3))).toBe('st.');
    expect(m.toOriginal(m.text.length, 'end')).toBe(T.length);
  });

  it('biases at boundaries: ranges never swallow adjacent markup, inner ranges stay inside', () => {
    const m = stripCommentsWithMap(T);
    const aStart = 'Pre '.length;
    const aEnd = aStart + 'anchor words'.length;
    const o = T.indexOf('{==');
    // start of anchor: end bias is before the markup, start bias is inside the anchor
    expect(m.toOriginal(aStart, 'end')).toBe(o);
    expect(m.toOriginal(aStart, 'start')).toBe(o + 3);
    // end of anchor: end bias is inside the anchor, start bias is after the entries
    expect(m.toOriginal(aEnd, 'end')).toBe(T.indexOf('==}'));
    expect(m.toOriginal(aEnd, 'start')).toBe(T.indexOf(' post'));
    // a range wholly inside the anchor, touching both ends, stays inside the braces
    const s = m.toOriginal(aStart, 'start');
    const e = m.toOriginal(aEnd, 'end');
    expect(T.slice(s, e)).toBe('anchor words');
    // a range just before the thread excludes it
    expect(T.slice(m.toOriginal(0, 'start'), m.toOriginal(aStart, 'end'))).toBe('Pre ');
    // a range just after the thread excludes it
    expect(T.slice(m.toOriginal(aEnd, 'start'), m.toOriginal(m.text.length, 'end'))).toBe(' post.');
  });

  it('handles point comments and adjacent threads', () => {
    const t = 'a{>>@n #c1: x<<}b{==c==}{>>@n #c2: y<<}{==d==}{>>@n #c3: z<<}e';
    const m = stripCommentsWithMap(t);
    expect(m.text).toBe('abcde');
    // boundary of the point comment (between a and b)
    expect(m.toOriginal(1, 'end')).toBe(1);
    expect(m.toOriginal(1, 'start')).toBe(t.indexOf('b'));
    // boundary between the two adjacent threads (c|d)
    expect(m.toOriginal(3, 'end')).toBe(t.indexOf('==}'));
    expect(m.toOriginal(3, 'start')).toBe(t.indexOf('d'));
    // every offset maps to a position holding the same character (or end of text)
    for (let i = 0; i < m.text.length; i++) expect(t[m.toOriginal(i, 'start')]).toBe(m.text[i]);
  });

  it('strips nested markup inside an anchor', () => {
    const t = 'x {==outer {>>@n #c2: inner<<} text==}{>>@n #c1: o<<} y';
    const m = stripCommentsWithMap(t);
    expect(m.text).toBe('x outer  text y');
    expect(t.slice(m.toOriginal(2, 'start'), m.toOriginal(7, 'end'))).toBe('outer');
    expect(t[m.toOriginal(m.text.indexOf('text'), 'start')]).toBe('t');
  });

  it('does not treat CriticMarkup in code as comments', () => {
    const t = 'Use `{==x==}{>>@n: y<<}` here.\n\n```\n{==a==}{>>@n: b<<}\n```\n\n{==real==}{>>@n #c1: c<<}\n';
    const m = stripCommentsWithMap(t);
    expect(m.text).toBe(
      'Use `{==x==}{>>@n: y<<}` here.\n\n```\n{==a==}{>>@n: b<<}\n```\n\nreal\n',
    );
    expect(t.slice(m.toOriginal(m.text.indexOf('real'), 'start')).startsWith('real==}')).toBe(true);
    expect(m.toOriginal(5)).toBe(5);
  });

  it('works with CRLF line endings', () => {
    const t = 'one\r\n{==two==}{>>@n #c1: x<<}\r\nthree\r\n';
    const m = stripCommentsWithMap(t);
    expect(m.text).toBe('one\r\ntwo\r\nthree\r\n');
    expect(t.slice(m.toOriginal(m.text.indexOf('two'), 'start')).startsWith('two==}')).toBe(true);
    expect(t.slice(m.toOriginal(m.text.indexOf('\r\nthree'), 'start'))).toBe('\r\nthree\r\n');
  });

  it('is the identity without comments and clamps offsets', () => {
    const m = stripCommentsWithMap('plain text');
    expect(m.text).toBe('plain text');
    expect(m.toOriginal(4)).toBe(4);
    expect(m.toOriginal(-5)).toBe(0);
    expect(m.toOriginal(99, 'end')).toBe(10);
    expect(stripCommentsWithMap('').toOriginal(0)).toBe(0);
  });
});
