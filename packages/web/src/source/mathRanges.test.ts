import { describe, expect, it } from 'vitest';
import { findMathRanges } from './mathRanges';

const slice = (t: string) => findMathRanges(t).map((r) => t.slice(r.from, r.to));

describe('findMathRanges', () => {
  it('finds a block spanning many lines', () => {
    const body = Array.from({ length: 50 }, (_, i) => `x_${i} +`).join('\n');
    const t = `before\n\n$$\n${body}\n$$ {#eq-a}\n\nafter`;
    const r = findMathRanges(t);
    expect(r).toHaveLength(1);
    expect(t.slice(r[0].from, r[0].to)).toBe(`$$\n${body}\n$$`);
  });

  it('finds two blocks', () => {
    expect(slice('$$a$$\ntext\n$$\nb\n$$')).toEqual(['$$a$$', '$$\nb\n$$']);
  });

  it('ignores $$ inside code fences and front matter', () => {
    const t = '---\ntitle: "$$"\n---\n\n```r\nx <- "$$"\n```\n\n~~~\n$$\n~~~\n\n$$y$$';
    expect(slice(t)).toEqual(['$$y$$']);
  });

  it('does not count a $$ inside a fence as a delimiter', () => {
    expect(findMathRanges('prose\n```\n$$\n```\nmore $$ prose')).toEqual([]);
  });

  it('leaves an unbalanced trailing $$ unmatched', () => {
    expect(slice('$$a$$\nprose\n$$ never closed')).toEqual(['$$a$$']);
  });

  it('does not confuse inline $x$ with $$', () => {
    expect(findMathRanges('we have $x$ and $y$ here')).toEqual([]);
    expect(slice('$x$ then $$z$$')).toEqual(['$$z$$']);
  });
});
