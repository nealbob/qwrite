import { describe, expect, it } from 'vitest';
import { normalizeTemplateSpec } from '@qwrite/core';
import { availableTargets, baseFormat, defaultTarget, derivePageStyle, templateReferenceStyle } from './style';
import type { ReferenceDocStyle } from '@qwrite/core/types';

const near = (a: number, b: number, e = 0.05) => expect(Math.abs(a - b)).toBeLessThan(e);

const jqas = normalizeTemplateSpec({
  name: 'jqas',
  page: { paper: 'a4', margins: '2.54cm' },
  fonts: { body: 'Times New Roman' },
  sizes: { body: 12, h1: 14, h2: 12, h3: 12, h4: 12, table: 11 },
  spacing: { line: 1.5, after: '6pt', 'table-padding': '3pt' },
  headings: { numbered: true, style: ['bold', 'bold', 'bold italic', 'italic'] },
}).spec;
const templates = { jqas };
const meta = { format: { 'jqas-docx': 'default', 'jqas-typst': 'default', 'jqas-html': 'default' } };

describe('extension formats', () => {
  it('maps <template>-<format> to its base format and preview target', () => {
    expect(baseFormat('jqas-docx')).toBe('docx');
    expect(baseFormat('my-journal-typst')).toBe('typst');
    expect(baseFormat('html')).toBe('html');
    expect(availableTargets(meta)).toEqual(['docx', 'pdf', 'html']);
    expect(defaultTarget({ format: { 'jqas-typst': 'default' } })).toBe('pdf');
  });
});

describe('preview defaults from a template', () => {
  it('Word: page and styles from the spec (as its reference.docx)', () => {
    const s = derivePageStyle(meta, 'docx', null, templates);
    near(s.paper.widthMm, 210);
    near(s.margins.left, 25.4);
    expect(s.fontSizePt).toBe(12);
    expect(s.bodyFont).toContain('Times New Roman');
    near(s.lineHeight, 1.16 * 1.5);
    near(s.paragraphGapEm, 0.5);
    near(s.headings.scale[0], 14 / 12);
    expect(s.headings.weight).toBe(700);
    expect(s.headings.italicFrom).toBe(3);
    expect(s.sectionNumbers.enabled).toBe(true);
    expect(s.table).toMatchObject({ fontPt: 11, padTopPt: 3 });
  });

  it('Word: a reference-doc in the front matter wins over the template', () => {
    const ref: ReferenceDocStyle = { ...templateReferenceStyle(jqas), paper: { widthMm: 215.9, heightMm: 279.4, landscape: false } };
    const s = derivePageStyle(meta, 'docx', ref, templates);
    near(s.paper.widthMm, 215.9);
  });

  it('Typst: spec beneath the front matter', () => {
    const s = derivePageStyle(meta, 'pdf', null, templates);
    expect(s.engine).toBe('typst');
    near(s.paper.widthMm, 210);
    near(s.margins.top, 25.4);
    expect(s.fontSizePt).toBe(12);
    expect(s.justify).toBe(false);
    expect(s.sectionNumbers.enabled).toBe(true);
    expect(s.title?.sizePt).toBe(jqas.sizes.title);

    const own = derivePageStyle(
      { ...meta, fontsize: '10pt', 'number-sections': false, format: { 'jqas-typst': { papersize: 'us-letter', margin: { x: '1in' } } } },
      'pdf',
      null,
      templates,
    );
    expect(own.fontSizePt).toBe(10);
    expect(own.sectionNumbers.enabled).toBe(false);
    near(own.paper.widthMm, 215.9);
    near(own.margins.left, 25.4);
    // Heading sizes come from the template (the front matter has no option for them), relative to the body.
    near(own.headings.scale[0], 14 / 10);
  });

  it('HTML: fonts and spacing, no pages', () => {
    const s = derivePageStyle(meta, 'html', null, templates);
    expect(s.paged).toBe(false);
    expect(s.bodyFont).toContain('Times New Roman');
    near(s.lineHeight, 1.16 * 1.5);
  });

  it('ignores templates the previewed format does not use', () => {
    const plain = derivePageStyle({ format: { typst: 'default', 'jqas-docx': 'default' } }, 'pdf', null, templates);
    expect(plain.fontSizePt).toBe(11);
    expect(plain.bodyFont).toContain('Libertinus');
    expect(derivePageStyle(meta, 'pdf', null, null).fontSizePt).toBe(11);
  });
});
