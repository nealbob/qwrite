import { describe, expect, it } from 'vitest';
import {
  MAX_PDF_SCALE,
  MIN_PDF_SCALE,
  PDF_FIT_PADDING_PX,
  clampPdfScale,
  clampScroll,
  computeFitScale,
  scrollRatio,
  scrollTopAfterZoom,
  scrollTopForRatio,
  stepPdfZoom,
} from './pdfMath';

describe('pdfMath', () => {
  it('clamps scales safely', () => {
    expect(clampPdfScale(1.25)).toBe(1.25);
    expect(clampPdfScale(0.01)).toBe(MIN_PDF_SCALE);
    expect(clampPdfScale(10)).toBe(MAX_PDF_SCALE);
    expect(clampPdfScale(Number.NaN)).toBe(1);
    expect(clampPdfScale(-2)).toBe(1);
  });

  it('computes fit-to-width scale accounting for padding', () => {
    const scale = computeFitScale(628, 600);
    expect(scale).toBeCloseTo((628 - PDF_FIT_PADDING_PX) / 600, 6);
    expect(computeFitScale(0, 600)).toBe(1);
    expect(computeFitScale(500, 0)).toBe(1);
  });

  it('steps zoom cleanly up and down along discrete steps', () => {
    expect(stepPdfZoom(1, 1)).toBe(1.15);
    expect(stepPdfZoom(1, -1)).toBe(0.85);
    expect(stepPdfZoom(0.92, 1)).toBe(1);
    expect(stepPdfZoom(0.92, -1)).toBe(0.85);
    expect(stepPdfZoom(3, 1)).toBe(3);
    expect(stepPdfZoom(0.5, -1)).toBe(0.5);
  });

  it('clamps scroll offsets within scrollable bounds', () => {
    expect(clampScroll(200, 1000, 400)).toBe(200);
    expect(clampScroll(900, 1000, 400)).toBe(600);
    expect(clampScroll(-50, 1000, 400)).toBe(0);
    expect(clampScroll(100, 300, 400)).toBe(0);
  });

  it('computes bidirectional proportional scroll sync ratios', () => {
    expect(scrollRatio(300, 1000, 400)).toBeCloseTo(0.5, 6);
    expect(scrollRatio(0, 300, 400)).toBe(0);
    expect(scrollTopForRatio(0.5, 2000, 500)).toBeCloseTo(750, 6);
    expect(scrollTopForRatio(1, 2000, 500)).toBe(1500);
    expect(scrollTopForRatio(-0.2, 2000, 500)).toBe(0);
  });

  it('anchors the viewport midpoint when zooming', () => {
    // At scale 1, scrollTop=200, viewport height=400 -> anchorY=200 -> docY=400.
    // Zooming to scale 2 -> docY*2 - anchorY = 800 - 200 = 600.
    expect(scrollTopAfterZoom(200, 200, 1, 2)).toBeCloseTo(600, 6);
    expect(scrollTopAfterZoom(0, 200, 1, 0.5)).toBe(0);
  });
});
