import { describe, expect, it } from 'vitest';
import { isSectionHeading, layoutSlides, startsSlide, type SlideBlock } from './slides';
import { normalizeTemplateSpec } from '@qwrite/core';
import { deriveSlideStyle, isDeck } from './style';
import { styleToVars } from './css';
import { sourceHasCover } from '../source/slideOutline';

const b = (h: number, o: Partial<SlideBlock> = {}): SlideBlock => ({ h, gapBefore: 10, starts: false, notes: false, ...o });

describe('layoutSlides', () => {
  it('starts a slide at each starting block, never because the sheet is full', () => {
    const s = layoutSlides([b(40, { starts: true }), b(100), b(40, { starts: true }), b(500), b(200)], 400, false);
    expect(s.map((x) => [x.first, x.end])).toEqual([
      [0, 2],
      [2, 5],
    ]);
    expect(s[0]).toMatchObject({ used: 150, fill: 250, over: 0 });
    expect(s[1]).toMatchObject({ used: 760, fill: 0, over: 360 });
  });

  it('puts the title block on a slide of its own', () => {
    const s = layoutSlides([b(30), b(40, { starts: true })], 300, true);
    expect(s.map((x) => x.first)).toEqual([-1, 0, 1]);
  });

  it('leaves trailing speaker notes off the sheet', () => {
    const s = layoutSlides([b(40, { starts: true }), b(100), b(300, { notes: true }), b(40, { starts: true })], 400, false);
    expect(s[0]).toMatchObject({ first: 0, end: 2, used: 150 });
    expect(s[1]).toMatchObject({ first: 3, end: 4 });
  });

  it('counts notes in the middle of a slide', () => {
    const s = layoutSlides([b(40, { starts: true }), b(50, { notes: true }), b(100)], 400, false);
    expect(s[0]).toMatchObject({ end: 3, used: 210 });
  });

  it('handles an empty document', () => {
    expect(layoutSlides([], 400, false)).toEqual([]);
    expect(layoutSlides([], 400, true)).toHaveLength(1);
  });

  it('vertically aligns section divider slides according to sectionAlign', () => {
    const blocks = [b(60, { starts: true, section: true }), b(40, { starts: true }), b(100)];
    const mid = layoutSlides(blocks, 400, false, 'middle');
    expect(mid[0]).toMatchObject({ used: 60, topFill: 170, fill: 170, over: 0 });
    expect(mid[1]).toMatchObject({ used: 150, topFill: 0, fill: 250, over: 0 });
    const bot = layoutSlides(blocks, 400, false, 'bottom');
    expect(bot[0]).toMatchObject({ used: 60, topFill: 340, fill: 0, over: 0 });
    const top = layoutSlides(blocks, 400, false, 'top');
    expect(top[0]).toMatchObject({ used: 60, topFill: 0, fill: 340, over: 0 });
  });
});

describe('startsSlide', () => {
  it('follows the slide level', () => {
    expect(startsSlide('heading', 1, 2)).toBe(true);
    expect(startsSlide('heading', 2, 2)).toBe(true);
    expect(startsSlide('heading', 3, 2)).toBe(false);
    expect(startsSlide('horizontalRule', undefined, 2)).toBe(true);
    expect(startsSlide('paragraph', undefined, 2)).toBe(false);
    expect(isSectionHeading('heading', 1, 2)).toBe(true);
    expect(isSectionHeading('heading', 2, 2)).toBe(false);
    expect(isSectionHeading('heading', 1, 1)).toBe(false);
  });
});

describe('deriveSlideStyle', () => {
  const talk = normalizeTemplateSpec({ name: 'talk', kind: 'slides', sizes: { body: 26 }, slides: { 'title-slide': { background: '#1F3A5F' } } }).spec;
  const PT_MM = 25.4 / 72;

  it('knows a deck by its first format', () => {
    expect(isDeck({ format: { 'talk-revealjs': 'default' } })).toBe(true);
    expect(isDeck({ format: { pptx: 'default', html: 'default' } })).toBe(true);
    expect(isDeck({ format: { html: 'default', revealjs: 'default' } })).toBe(false);
    expect(isDeck({})).toBe(false);
  });

  it("takes the slide size, type and colours from the deck's template", () => {
    const s = deriveSlideStyle({ format: { 'talk-revealjs': 'default' } }, { talk });
    expect(s.engine).toBe('slides');
    expect(s.paged).toBe(true);
    expect(Math.abs(s.paper.widthMm - 960 * PT_MM)).toBeLessThan(0.01);
    expect(Math.abs(s.paper.heightMm - 540 * PT_MM)).toBeLessThan(0.01);
    expect(s.fontSizePt).toBe(26);
    expect(s.slides).toMatchObject({ level: 2, number: true, sectionAlign: 'middle', titleSlide: { background: '#1F3A5F' } });
    expect(s.toc.enabled).toBe(false);
  });

  it('emits per-level heading weights and italic styles as CSS custom properties', () => {
    const custom = normalizeTemplateSpec({
      name: 'custom',
      kind: 'slides',
      headings: { style: ['bold italic', 'italic', 'normal', 'bold'] },
      slides: { 'section-align': 'bottom' },
    }).spec;
    const s = deriveSlideStyle({ format: { 'custom-revealjs': 'default' } }, { custom });
    expect(s.slides?.sectionAlign).toBe('bottom');
    const vars = styleToVars(s, true);
    expect(vars['--pv-h1-weight']).toBe('700');
    expect(vars['--pv-h1-style']).toBe('italic');
    expect(vars['--pv-h2-weight']).toBe('400');
    expect(vars['--pv-h2-style']).toBe('italic');
    expect(vars['--pv-h3-weight']).toBe('400');
    expect(vars['--pv-h3-style']).toBe('normal');
    expect(vars['--pv-h4-weight']).toBe('700');
    expect(vars['--pv-h4-style']).toBe('normal');
  });

  it("follows the front matter's width, height and slide-level, else Reveal.js's defaults", () => {
    const s = deriveSlideStyle({ format: { revealjs: { width: 1280, height: 720, 'slide-level': 1 } } }, null);
    expect(Math.round(s.paper.widthMm / PT_MM)).toBe(1280);
    expect(s.slides?.level).toBe(1);
    const d = deriveSlideStyle({ format: 'revealjs' }, null);
    expect(Math.round(d.paper.widthMm / PT_MM)).toBe(1050);
    expect(d.fontSizePt).toBe(40);
  });
});

describe('a deck that opens with a cover block', () => {
  it('finds ::: {.cover} or ::: cover first after the front matter', () => {
    expect(sourceHasCover('---\ntitle: T\n---\n\n::: {.cover}\n[x]{.cover-title}\n:::\n\n## A\n')).toBe(true);
    expect(sourceHasCover('---\ntitle: T\n---\n::: cover\n:::\n')).toBe(true);
    expect(sourceHasCover('::: {.cover background="#000"}\n:::\n')).toBe(true);
    expect(sourceHasCover('---\ntitle: T\n---\n\n## A\n\n::: {.cover}\n:::\n')).toBe(false);
    expect(sourceHasCover('---\ntitle: T\n---\n\n::: {.cover-note}\n:::\n')).toBe(false);
  });
});
