import { describe, expect, it } from 'vitest';
import { MIN_COL, commitWidths, dragBorder, fitBorder, scaleTo } from './widths';

const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);
/** x position of the right edge of column i */
const edge = (a: number[], i: number) => sum(a.slice(0, i + 1));

describe('dragBorder', () => {
  const w = [200, 150, 250];

  it('moves only the two columns next to the border, keeping the total', () => {
    const r = dragBorder(w, 0, 30);
    expect(r).toEqual([230, 120, 250]);
    expect(sum(r)).toBe(sum(w));
    expect(dragBorder(w, 1, -50)).toEqual([200, 100, 300]);
  });

  it('the dragged border moves by exactly the pointer distance; no other border moves', () => {
    const r = dragBorder(w, 1, 40);
    expect(edge(r, 1)).toBe(edge(w, 1) + 40);
    expect(edge(r, 0)).toBe(edge(w, 0));
    expect(edge(r, 2)).toBe(edge(w, 2));
  });

  it('enforces the minimum column width on both sides', () => {
    expect(dragBorder(w, 0, -500)).toEqual([MIN_COL, 200 + 150 - MIN_COL, 250]);
    expect(dragBorder(w, 0, 500)).toEqual([200 + 150 - MIN_COL, MIN_COL, 250]);
  });

  it('does not force an already narrow column wider', () => {
    expect(dragBorder([20, 200], 0, 0)).toEqual([20, 200]);
    expect(dragBorder([20, 200], 0, -10)[0]).toBe(20);
  });

  it('ignores a border that does not exist', () => {
    expect(dragBorder(w, 2, 10)).toEqual(w);
    expect(dragBorder(w, -1, 10)).toEqual(w);
  });
});

describe('fitBorder', () => {
  it('gives the column its natural width, taking the difference from the neighbour', () => {
    expect(fitBorder([200, 100], 0, 120)).toEqual([120, 180]);
  });

  it('stops at the neighbour minimum', () => {
    expect(fitBorder([100, 100], 0, 400)).toEqual([200 - MIN_COL, MIN_COL]);
  });
});

describe('scaleTo', () => {
  it('scales widths to a total', () => {
    expect(scaleTo([100, 300], 800)).toEqual([200, 600]);
  });
});

describe('commitWidths', () => {
  it('leaves untouched columns exactly as stored and keeps the stored total', () => {
    const stored = [213, 107, 320];
    const out = commitWidths(stored, [300, 150, 450], 0, [330, 120]);
    expect(out[2]).toBe(320);
    expect(sum(out)).toBe(sum(stored));
    expect(out[0]).toBe(Math.round((330 / 450) * 320));
  });

  it('uses the measured widths when the document has none', () => {
    expect(commitWidths([null, null, null], [100.4, 200.2, 300.4], 1, [150.2, 250.1])).toEqual([100, 150, 250]);
  });
});
