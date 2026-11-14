import { describe, expect, it } from 'vitest';
import { paginate, type BlockMeasure } from './paginate';

const b = (h: number, extra: Partial<BlockMeasure> = {}): BlockMeasure => ({ h, gapBefore: 10, ...extra });

describe('paginate', () => {
  it('keeps everything on one page when it fits', () => {
    const r = paginate([b(100), b(100), b(100)], 500);
    expect(r.pages).toBe(1);
    expect(r.breaks).toEqual([]);
    expect(r.trail).toBe(500 - 320);
  });
  it('breaks before the block that does not fit and reports the fill', () => {
    const r = paginate([b(200), b(200), b(200)], 500);
    expect(r.pages).toBe(2);
    expect(r.breaks).toEqual([{ index: 2, fill: 500 - 410, page: 1 }]);
    expect(r.pageOf).toEqual([1, 1, 2]);
  });
  it('drops the gap at the top of a page', () => {
    const r = paginate([b(300), b(300), b(100)], 500);
    expect(r.pageOf).toEqual([1, 2, 2]);
    expect(r.trail).toBe(500 - 410);
  });
  it('keeps a heading with the following block', () => {
    const r = paginate([b(400), b(30, { keepWithNext: true }), b(100)], 500);
    expect(r.breaks.map((x) => x.index)).toEqual([1]);
  });
  it('lets a block taller than a page overflow, then breaks after it', () => {
    const r = paginate([b(100), b(900), b(100)], 500);
    expect(r.pageOf).toEqual([1, 2, 3]);
    expect(r.pages).toBe(3);
  });
  it('honours explicit page breaks', () => {
    const r = paginate([b(50), b(20, { breakAfter: true }), b(50)], 500);
    expect(r.breaks.map((x) => x.index)).toEqual([2]);
    expect(r.pages).toBe(2);
  });
  it('accounts for content above the first block', () => {
    const r = paginate([b(200), b(200)], 500, 250);
    expect(r.pageOf).toEqual([1, 2]);
  });
  it('is empty-safe', () => {
    expect(paginate([], 500).pages).toBe(1);
  });
});
