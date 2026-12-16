import { describe, expect, it } from 'vitest';
import { listUnits, paginate, type BlockMeasure } from './paginate';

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
  it('keeps a page break on a nearly full page instead of leaving a blank page', () => {
    const r = paginate([b(480), b(20, { breakAfter: true }), b(50)], 500);
    expect(r.pageOf).toEqual([1, 1, 2]);
    expect(r.pages).toBe(2);
    expect(r.breaks).toEqual([{ index: 2, fill: 0, page: 1 }]);
  });
  it('still gives a blank page for two breaks in a row', () => {
    const r = paginate([b(50), b(20, { breakAfter: true }), b(20, { breakAfter: true }), b(50)], 500);
    expect(r.pageOf).toEqual([1, 1, 2, 3]);
  });
  it('accounts for content above the first block', () => {
    const r = paginate([b(200), b(200)], 500, 250);
    expect(r.pageOf).toEqual([1, 2]);
  });
  it('does not pull a page-top block back up unless it fits with slack', () => {
    // 100 + 10 + 380 = 490 fits in 500, but a sticky block needs 20px to spare.
    const bl = [b(100), b(380)];
    expect(paginate(bl, 500).pageOf).toEqual([1, 1]);
    expect(paginate(bl, 500, 0, { sticky: new Set([1]), slack: 20 }).pageOf).toEqual([1, 2]);
    expect(paginate([b(100), b(360)], 500, 0, { sticky: new Set([1]), slack: 20 }).pageOf).toEqual([1, 1]);
  });
  it('is empty-safe', () => {
    expect(paginate([], 500).pages).toBe(1);
  });

  describe('splitting paragraphs', () => {
    const lines = (n: number, lh = 20) => Array.from({ length: n }, (_, k) => ({ top: k * lh, bottom: (k + 1) * lh }));
    const para = (n: number, extra: Partial<BlockMeasure> = {}) => b(n * 20, { lines: lines(n), ...extra });
    it('splits a paragraph that does not fit between two lines', () => {
      // 400 used + gap 10 -> 90 px left: 4 lines of 20 fit
      const r = paginate([b(400), para(10)], 500);
      expect(r.breaks).toEqual([{ index: 1, line: 4, fill: 500 - (410 + 80), page: 1 }]);
      expect(r.pages).toBe(2);
      expect(r.trail).toBe(500 - 6 * 20);
    });
    it('keeps two lines on each side (widow/orphan control)', () => {
      // only one line fits: the paragraph moves whole
      expect(paginate([b(460), para(10)], 500).breaks).toEqual([{ index: 1, fill: 40, page: 1 }]);
      // nine of ten lines would fit: the split leaves two on the next page
      expect(paginate([b(300), para(10)], 500).breaks[0]).toMatchObject({ index: 1, line: 8 });
      // three lines cannot be split 2 + 2: moves whole
      expect(paginate([b(440), para(3)], 500).breaks[0]).toEqual({ index: 1, fill: 60, page: 1 });
    });
    it('splits a paragraph longer than a page more than once', () => {
      const r = paginate([para(60)], 500);
      expect(r.breaks.map((x) => x.line)).toEqual([25, 50]);
      expect(r.pages).toBe(3);
      expect(r.trail).toBe(500 - 10 * 20);
    });
    it('keeps a heading on the page when the first two lines of the next paragraph fit, then splits it', () => {
      // 400 + heading (10 + 30) leaves 60 px: gap 10 + two lines of 20 fit
      const r = paginate([b(400), b(30, { keepWithNext: true }), para(10)], 500);
      expect(r.breaks).toEqual([{ index: 2, line: 2, fill: 500 - (450 + 40), page: 1 }]);
      // only one line would fit after the heading: heading and paragraph move together
      expect(paginate([b(420), b(30, { keepWithNext: true }), para(10)], 500).breaks[0]).toMatchObject({ index: 1 });
    });
    it('does not split a block without lines, nor one kept with the next', () => {
      expect(paginate([b(400), b(200)], 500).breaks[0].line).toBeUndefined();
      expect(paginate([b(400), para(10, { keepWithNext: true }), b(10)], 500).breaks[0].line).toBeUndefined();
    });
  });

  describe('list items', () => {
    // 10 items of 40 px, 6 px between items, in a list that starts 10 px below the previous block
    const items = Array.from({ length: 10 }, (_, k) => ({ top: k * 46, bottom: k * 46 + 40 }));
    const list = (extra: Partial<BlockMeasure>[] = []) => listUnits({ top: 0, bottom: 454 }, items, 10).map((u, i) => ({ ...u, ...extra[i] }));
    it('builds one unit per item with the gaps between them', () => {
      const u = listUnits({ top: 0, bottom: 456 }, items, 10);
      expect(u).toHaveLength(10);
      expect(u[0]).toEqual({ h: 40, gapBefore: 10 });
      expect(u[1]).toEqual({ h: 40, gapBefore: 6 });
      expect(u[9].h).toBe(456 - 414);
    });
    it('breaks between items instead of moving the whole list', () => {
      // paragraph 100, then items: 100 + 10 + 40 + 5 * (6 + 40) = 380; the sixth item needs 426 -> fits, seventh 472 -> break
      const r = paginate([b(100), ...list()], 450);
      expect(r.pages).toBe(2);
      expect(r.breaks.map((x) => x.index)).toEqual([8]);
      expect(r.breaks[0].line).toBeUndefined();
      expect(r.pageOf.slice(1, 8)).toEqual([1, 1, 1, 1, 1, 1, 1]);
      expect(r.pageOf.slice(8)).toEqual([2, 2, 2]);
    });
    it('drops the gap above an item that starts a page', () => {
      const r = paginate(list(), 100);
      // 40 + 6 + 40 = 86 fits, the third needs 132: items start pages at 2, 4, ...
      expect(r.breaks.map((x) => x.index)).toEqual([2, 4, 6, 8]);
      expect(r.trail).toBe(14);
    });
    it('keeps a heading after the list with the next block, and a heading before it with the first item', () => {
      const h = b(30, { keepWithNext: true });
      const r = paginate([b(420), h, ...list()], 500);
      // heading (10 + 30) + first item (10 + 40) does not fit after 420: both move
      expect(r.breaks.map((x) => x.index)).toEqual([1]);
      // list, then a heading and a paragraph: the heading never ends a page alone
      const r2 = paginate([...list(), h, b(100)], 454 + 10 + 20);
      expect(r2.breaks.map((x) => x.index)).toEqual([10]);
    });
    it('lets one item taller than a page overflow', () => {
      const r = paginate([b(100), b(800), b(100)], 500);
      expect(r.pageOf).toEqual([1, 2, 3]);
    });
  });

  describe('per-page footnotes', () => {
    const lines = (n: number, lh = 20) => Array.from({ length: n }, (_, k) => ({ top: k * lh, bottom: (k + 1) * lh }));
    it('reserves footnote space on the page where referenced and reduces trail', () => {
      // Page height 500, fnRuleH 16. Block 0 (200) has a 40px footnote -> 200 + 16 + 40 = 256 used.
      // Block 1 (240, gap 10) needs 250 -> 256 + 250 = 506 > 500, so it moves to page 2!
      const r = paginate([b(200, { footnotes: [{ id: 0, h: 40 }] }), b(240)], 500, 0, { fnRuleH: 16 });
      expect(r.pages).toBe(2);
      expect(r.breaks).toEqual([{ index: 1, fill: 500 - 200 - 56, fnH: 56, footnotes: [0], page: 1 }]);
      expect(r.lastFnH).toBe(0);
      expect(r.lastFootnotes).toEqual([]);
      expect(r.trail).toBe(500 - 240);
    });
    it('places last-page footnotes in lastFootnotes and subtracts their height from trail', () => {
      const r = paginate([b(200, { footnotes: [{ id: 0, h: 30 }, { id: 1, h: 25 }] })], 500, 0, { fnRuleH: 15 });
      expect(r.pages).toBe(1);
      expect(r.lastFnH).toBe(15 + 30 + 25);
      expect(r.lastFootnotes).toEqual([0, 1]);
      expect(r.trail).toBe(500 - 200 - 70);
    });
    it('splits footnotes by line when a paragraph breaks across pages', () => {
      // 300 used + gap 10 = 310 -> 190 left. Paragraph has 8 lines (20px each = 160px).
      // Footnote 0 (50px) is on line 1, footnote 1 (50px) is on line 5.
      // With fnRuleH=16, lines 0..5 (120px) + fn0 (66px) = 186px <= 190px; adding line 5's fn1 (50px) -> 236 > 190!
      // So split at line 5: fn 0 stays on page 1, fn 1 moves to page 2.
      const p = b(160, {
        lines: lines(8, 20),
        footnotes: [
          { id: 0, h: 50, line: 1 },
          { id: 1, h: 50, line: 5 },
        ],
      });
      const r = paginate([b(300), p], 500, 0, { fnRuleH: 16 });
      expect(r.pages).toBe(2);
      expect(r.breaks[0]).toMatchObject({ index: 1, line: 5, footnotes: [0], fnH: 66 });
      expect(r.lastFootnotes).toEqual([1]);
      expect(r.lastFnH).toBe(66);
    });
  });

  describe('table rows', () => {
    it('keeps header row with first body row and splits remaining rows across pages', () => {
      // Header row (50px, keepWithNext) + 8 body rows (60px each, gap 0).
      const rows: BlockMeasure[] = [
        { h: 50, gapBefore: 10, keepWithNext: true },
        ...Array.from({ length: 8 }, () => ({ h: 60, gapBefore: 0 })),
      ];
      // After a 300px block on a 500px page: 300 + 10 + 50 + 60 = 420 fits, + 60 = 480 fits, + 60 = 540 breaks at row 3!
      const r = paginate([b(300), ...rows], 500);
      expect(r.pages).toBe(2);
      expect(r.breaks.map((x) => x.index)).toEqual([4]);
      expect(r.pageOf.slice(1, 4)).toEqual([1, 1, 1]);
      expect(r.pageOf.slice(4)).toEqual([2, 2, 2, 2, 2, 2]);
    });
    it('reserves repeated header row height on continuation pages', () => {
      // Page height 300. Header row (50px) + 10 body rows (50px each, repeatHeadH: 50).
      // Page 1: header (50) + 5 body rows (250) = 300 -> breaks before row 6 (index 6).
      // Page 2: repeated header (50) + 5 body rows (250) = 300 -> fits exactly, trail = 0!
      const rows: BlockMeasure[] = [
        { h: 50, gapBefore: 0, keepWithNext: true },
        ...Array.from({ length: 10 }, () => ({ h: 50, gapBefore: 0, repeatHeadH: 50 })),
      ];
      const r = paginate(rows, 300);
      expect(r.pages).toBe(2);
      expect(r.breaks.map((x) => x.index)).toEqual([6]);
      expect(r.trail).toBe(0);
    });
  });

  describe('explicit page breaks', () => {
    it('a page break immediately after a heading does not push the heading to the next page', () => {
      // Page height 500: body 440 + heading (gap 10, h 40) = 490 fits on page 1.
      // Explicit page break (gap 10, h 20, breakAfter: true) follows the heading:
      // heading must stay on page 1 and the break must fall after it, not above it.
      const r = paginate(
        [b(440, { gapBefore: 0 }), { h: 40, gapBefore: 10, keepWithNext: true }, { h: 20, gapBefore: 10, breakAfter: true }, b(100, { gapBefore: 10 })],
        500,
      );
      expect(r.pages).toBe(2);
      expect(r.breaks.map((x) => x.index)).toEqual([3]);
      expect(r.pageOf).toEqual([1, 1, 1, 2]);
    });
  });
});
