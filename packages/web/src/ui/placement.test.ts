import { describe, expect, it } from 'vitest';
import { placeBox } from './placement';

const view = { width: 800, height: 600 };
const anchor = { left: 100, top: 40, right: 180, bottom: 68 };

describe('placeBox', () => {
  it('goes below the anchor, left-aligned', () => {
    const p = placeBox(anchor, { width: 220, height: 300 }, view);
    expect(p.left).toBe(100);
    expect(p.top).toBe(70);
  });

  it('shifts left to stay inside the right edge', () => {
    const p = placeBox({ left: 700, top: 40, right: 780, bottom: 68 }, { width: 260, height: 200 }, view);
    expect(p.left + 260).toBeLessThanOrEqual(800 - 8);
    expect(p.left).toBe(800 - 8 - 260);
  });

  it('never starts left of the margin, even for a box wider than the window', () => {
    const p = placeBox({ left: 20, top: 40, right: 60, bottom: 68 }, { width: 2000, height: 100 }, view);
    expect(p.left).toBe(8);
    expect(p.maxWidth).toBe(784);
  });

  it('caps the height to the room below when it is the larger side', () => {
    const p = placeBox(anchor, { width: 200, height: 900 }, view);
    expect(p.top).toBe(70);
    expect(p.maxHeight).toBe(600 - 68 - 2 - 8);
  });

  it('flips above the anchor when there is more room there', () => {
    const low = { left: 100, top: 500, right: 180, bottom: 528 };
    const p = placeBox(low, { width: 200, height: 300 }, view);
    expect(p.top + 300).toBeLessThanOrEqual(500);
    expect(p.top).toBeGreaterThanOrEqual(8);
  });
});
