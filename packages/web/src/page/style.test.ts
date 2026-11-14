import { describe, expect, it } from 'vitest';
import { availableTargets, defaultTarget, derivePageStyle, parseGeometry } from './style';
import { parseLength } from './lengths';
import { paperSize } from './paper';

const near = (a: number, b: number, e = 0.05) => expect(Math.abs(a - b)).toBeLessThan(e);

describe('targets', () => {
  it('defaults to the first format listed', () => {
    expect(defaultTarget({ format: { docx: {}, html: {} } })).toBe('docx');
    expect(defaultTarget({ format: 'html' })).toBe('html');
    expect(defaultTarget({ format: ['pdf', { docx: null }] })).toBe('pdf');
    expect(defaultTarget({})).toBe('pdf');
    expect(availableTargets({ format: { html: {}, typst: {}, pdf: {} } })).toEqual(['html', 'pdf']);
  });
});

describe('typst defaults', () => {
  it('matches Quarto: us-letter, 1.25in margins, 11pt serif, justified', () => {
    const s = derivePageStyle({}, 'pdf');
    expect(s.engine).toBe('typst');
    near(s.paper.widthMm, 215.9);
    near(s.margins.left, 31.75);
    near(s.margins.top, 31.75);
    expect(s.fontSizePt).toBe(11);
    expect(s.justify).toBe(true);
    expect(s.bodyFont).toContain('Libertinus');
    expect(s.paged).toBe(true);
  });
  it('reads papersize, margin x/y and per-side overrides', () => {
    const s = derivePageStyle({ format: { typst: { papersize: 'a4', margin: { x: '2.5cm', y: '2cm', top: '3cm' }, columns: 2 } } }, 'pdf');
    near(s.paper.widthMm, 210);
    near(s.margins.left, 25);
    near(s.margins.bottom, 20);
    near(s.margins.top, 30);
    expect(s.columns).toBe(2);
  });
  it('format-level options override top-level ones', () => {
    const meta = { fontsize: '12pt', mainfont: 'Georgia', format: { typst: { fontsize: '10pt' } } };
    const s = derivePageStyle(meta, 'pdf');
    expect(s.fontSizePt).toBe(10);
    expect(s.bodyFont.startsWith('"Georgia"')).toBe(true);
  });
  it('linestretch scales line height; number-sections and toc are read', () => {
    const s = derivePageStyle({ linestretch: 1.5, 'number-sections': true, 'number-depth': 2, toc: true, 'toc-depth': 2, 'toc-title': 'Contents', lang: 'en-AU' }, 'pdf');
    near(s.lineHeight, 1.31 * 1.5, 0.001);
    expect(s.sectionNumbers).toEqual({ enabled: true, depth: 2 });
    expect(s.toc).toEqual({ enabled: true, depth: 2, title: 'Contents' });
    expect(s.lang).toBe('en-AU');
  });
  it('supports landscape', () => {
    const s = derivePageStyle({ papersize: 'a4', landscape: true }, 'pdf');
    near(s.paper.widthMm, 297);
    near(s.paper.heightMm, 210);
  });
});

describe('latex geometry', () => {
  it('parses margin= and per-side strings', () => {
    near(parseGeometry('margin=2.5cm').margins.left!, 25);
    const g = parseGeometry('left=3cm,right=2cm,landscape');
    near(g.margins.left!, 30);
    near(g.margins.right!, 20);
    expect(g.landscape).toBe(true);
    near(parseGeometry(['top=30mm', 'a4paper']).margins.top!, 30);
    expect(parseGeometry(['a4paper']).paper).toBe('a4paper');
  });
  it('applies geometry and papersize under format.pdf', () => {
    const s = derivePageStyle({ format: { pdf: { geometry: ['margin=2.5cm'], papersize: 'a4paper', fontsize: '12pt' } } }, 'pdf');
    expect(s.engine).toBe('latex');
    near(s.paper.widthMm, 210);
    near(s.margins.right, 25);
    expect(s.fontSizePt).toBe(12);
  });
});

describe('docx and html', () => {
  it('docx is letter with 1in margins and ignores papersize', () => {
    const s = derivePageStyle({ papersize: 'a4', format: { docx: {} } }, 'docx');
    near(s.paper.widthMm, 215.9);
    near(s.margins.left, 25.4);
    expect(s.fontSizePt).toBe(12);
    expect(s.justify).toBe(false);
  });
  it('html is continuous', () => {
    const s = derivePageStyle({ format: { html: { 'number-sections': true } } }, 'html');
    expect(s.paged).toBe(false);
    expect(s.sectionNumbers.enabled).toBe(true);
    expect(s.lineHeight).toBeCloseTo(1.5);
  });
  it('font names cannot break out of CSS', () => {
    const s = derivePageStyle({ mainfont: 'Evil"; background: url(x)' }, 'pdf');
    expect(s.bodyFont).not.toContain(';');
  });
});

describe('lengths and paper', () => {
  it('parses units', () => {
    near(parseLength('1in', { fontPt: 11 })!, 25.4);
    near(parseLength('72pt', { fontPt: 11 })!, 25.4);
    near(parseLength('10%', { fontPt: 11, basisMm: 200 })!, 20);
    expect(parseLength('wide', { fontPt: 11 })).toBeNull();
  });
  it('knows paper names', () => {
    expect(paperSize('a5')?.widthMm).toBe(148);
    expect(paperSize('us-letter')?.name).toBe('letter');
    expect(paperSize('nonsense')).toBeNull();
  });
});
