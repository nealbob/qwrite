import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readReferenceDoc, referenceDocFor, referenceDocPath } from '../src/refdoc.js';
import { crc32, writeZip } from '../src/tableNote.js';
import { isTypstFormat, usesUnnumberedIds } from '../src/typstLabels.js';
import { addDefaultTableRulesXml, unwrapFloatTablesXml } from '../src/docxFloats.js';

const JQAS = path.resolve(import.meta.dirname, './fixtures/templates/jqas/reference.docx');

/** A .docx holding just these parts (stored, not deflated). */
function docx(parts: Record<string, string>): Buffer {
  const entries = Object.entries(parts).map(([name, text]) => {
    const data = Buffer.from(text, 'utf8');
    return {
      name,
      nameRaw: Buffer.from(name, 'utf8'),
      method: 0,
      time: 0,
      date: 0x21,
      crc: crc32(data),
      usize: data.length,
      compressed: data,
      extAttr: 0,
      verMade: 20,
      data: () => data,
      replace() {},
    };
  });
  return writeZip(entries);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

describe('referenceDocPath', () => {
  it('prefers format.docx over the top level, in any format shape', () => {
    expect(referenceDocPath({ 'reference-doc': 'top.docx', format: { docx: { 'reference-doc': 'own.docx' } } })).toBe('own.docx');
    expect(referenceDocPath({ 'reference-doc': 'top.docx', format: { html: {} } })).toBe('top.docx');
    expect(referenceDocPath({ format: ['html', { docx: { 'reference-doc': 'list.docx' } }] })).toBe('list.docx');
    expect(referenceDocPath({ format: 'docx' })).toBeNull();
  });
});

describe('readReferenceDoc', () => {
  it('reads page setup, theme fonts and styles through basedOn and the document defaults', () => {
    const buf = docx({
      'word/document.xml': `<w:document ${W}><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1418" w:bottom="1134" w:left="1418" w:gutter="0"/></w:sectPr></w:body></w:document>`,
      'word/theme/theme1.xml': `<a:theme xmlns:a="x"><a:majorFont><a:latin typeface="Major Sans"/></a:majorFont><a:minorFont><a:latin typeface="Minor Serif"/></a:minorFont></a:theme>`,
      'word/styles.xml':
        `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults>` +
        `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:line="360" w:lineRule="auto"/><w:jc w:val="both"/><w:rPr><w:sz w:val="99"/></w:rPr></w:pPr></w:style>` +
        `<w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="120"/><w:ind w:firstLine="360"/></w:pPr></w:style>` +
        `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="60" w:line="240" w:lineRule="exact"/></w:pPr><w:rPr><w:rFonts w:asciiTheme="majorHAnsi"/><w:b/><w:bCs/><w:color w:val="1f3864" w:themeColor="accent1"/><w:sz w:val="32"/></w:rPr></w:style>` +
        `<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Heading1"/><w:rPr><w:b w:val="0"/><w:i/><w:sz w:val="22"/></w:rPr></w:style>` +
        `</w:styles>`,
    });
    const s = readReferenceDoc(buf);
    expect(s.paper.widthMm).toBeCloseTo(210, 0);
    expect(s.paper.heightMm).toBeCloseTo(297, 0);
    expect(s.margins.top).toBeCloseTo(20, 0);
    expect(s.margins.left).toBeCloseTo(25, 0);
    expect(s.body).toMatchObject({ font: 'Minor Serif', sizePt: 11, spaceBeforePt: 0, spaceAfterPt: 6, lineMultiple: 1.5, align: 'justify', firstLineIndentPt: 18, bold: false });
    expect(s.headings[0]).toMatchObject({ font: 'Major Sans', sizePt: 16, bold: true, color: '#1F3864', lineMultiple: null, lineExactPt: 12, spaceBeforePt: 12 });
    // Heading 3 inherits Heading 1's font and turns bold off.
    expect(s.headings[2]).toMatchObject({ font: 'Major Sans', sizePt: 11, bold: false, italic: true });
    // Missing styles fall back to Normal.
    expect(s.headings[5].sizePt).toBe(11);
  });

  it('falls back to letter with 1 inch margins when the document sets no page', () => {
    const s = readReferenceDoc(docx({ 'word/document.xml': `<w:document ${W}><w:body><w:sectPr/></w:body></w:document>`, 'word/styles.xml': `<w:styles ${W}/>` }));
    expect(s.paper.widthMm).toBeCloseTo(215.9, 1);
    expect(s.margins.right).toBeCloseTo(25.4, 1);
    expect(s.body.sizePt).toBe(10);
  });

  it('reads the JQAS reference document in templates/', async () => {
    const s = readReferenceDoc(await fs.readFile(JQAS));
    expect(s.paper.widthMm).toBeCloseTo(210, 0);
    expect(s.margins.left).toBeCloseTo(25.4, 1);
    expect(s.body).toMatchObject({ font: 'Times New Roman', sizePt: 12, lineMultiple: 1.5, align: 'left' });
    expect(s.headings[0]).toMatchObject({ font: 'Times New Roman', sizePt: 14, bold: true });
    expect(s).toMatchObject({ tableSizePt: 11, tableLineMultiple: 1.5, tablePadTopPt: 3, tablePadBottomPt: 3 });
  });

  it('reports a missing file instead of failing', async () => {
    const r = await referenceDocFor({ 'reference-doc': 'nope.docx' }, import.meta.dirname);
    expect(r.style).toBeNull();
    expect(r.error).toMatch(/not found/);
    expect(await referenceDocFor({}, import.meta.dirname)).toEqual({ path: null, style: null });
  });
});

describe('unwrapFloatTablesXml', () => {
  const wrap = (inner: string) =>
    `<w:tbl><w:tblPr><w:tblStyle w:val="Table" /></w:tblPr><w:tblGrid><w:gridCol w:w="7920" /></w:tblGrid><w:tr><w:tc><w:tcPr />${inner}</w:tc></w:tr></w:tbl>`;
  const dataTable = '<w:tbl><w:tblPr /><w:tblGrid><w:gridCol w:w="1" /><w:gridCol w:w="1" /></w:tblGrid><w:tr><w:tc><w:p /></w:tc><w:tc><w:p /></w:tc></w:tr></w:tbl>';

  it('puts a wrapped table and its caption back in the body', () => {
    const inner = `<w:bookmarkStart w:id="1" w:name="tbl-a" /><w:p><w:pPr><w:pStyle w:val="TableCaption" /></w:pPr></w:p>${dataTable}<w:bookmarkEnd w:id="1" />`;
    const out = unwrapFloatTablesXml(`<w:body><w:p />${wrap(inner)}<w:p /></w:body>`);
    expect(out).toBe(`<w:body><w:p />${inner}<w:p /></w:body>`);
  });

  it("drops Quarto's trailing centring from table cells, keeping Pandoc's column alignment", () => {
    const cell = (jcs: string) => `<w:tc><w:tcPr /><w:p><w:pPr><w:pStyle w:val="Compact" />${jcs}</w:pPr></w:p></w:tc>`;
    const center = '<w:jc w:val="center" />';
    const right = '<w:jc w:val="right" />';
    const tbl = `<w:tbl><w:tblPr /><w:tblGrid><w:gridCol w:w="1" /><w:gridCol w:w="1" /><w:gridCol w:w="1" /></w:tblGrid><w:tr>${cell(center)}${cell(right + center)}${cell(center + center)}</w:tr></w:tbl>`;
    const caption = `<w:p><w:pPr><w:pStyle w:val="TableCaption" />${center}</w:pPr></w:p>`;
    const out = unwrapFloatTablesXml(wrap(`<w:bookmarkStart w:id="1" w:name="tbl-a" />${caption}${tbl}<w:bookmarkEnd w:id="1" />`))!;
    expect(out).toContain(caption);
    expect(out).toContain(`${cell('')}${cell(right)}${cell(center)}`);
  });

  it('keeps an unwrapped figure with its caption', () => {
    const inner = `<w:bookmarkStart w:id="2" w:name="fig-a" /><w:p><w:pPr><w:pStyle w:val="Compact" /><w:jc w:val="center" /></w:pPr><w:r><w:drawing>x</w:drawing></w:r></w:p><w:p><w:pPr><w:pStyle w:val="ImageCaption" /></w:pPr></w:p><w:bookmarkEnd w:id="2" />`;
    const out = unwrapFloatTablesXml(wrap(inner))!;
    expect(out).not.toContain('<w:tbl>');
    expect(out).toContain('<w:pStyle w:val="Compact" /><w:keepNext />');
    expect(out.match(/keepNext/g)).toHaveLength(1);
  });

  it('writes no-border tblBorders into layout wrappers it leaves, not into data tables or callouts', () => {
    const look = '<w:tblLook w:firstRow="0" w:val="0000" />';
    const layout = `<w:tbl><w:tblPr><w:tblStyle w:val="Table" /><w:tblLayout w:type="fixed" />${look}</w:tblPr><w:tblGrid><w:gridCol w:w="1" /><w:gridCol w:w="1" /></w:tblGrid><w:tr><w:tc><w:bookmarkStart w:id="3" w:name="fig-b" /><w:p /></w:tc><w:tc><w:p><w:r><w:drawing>x</w:drawing></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const header = `<w:tbl><w:tblPr><w:tblStyle w:val="Table" /><w:tblLook w:firstRow="1" w:val="0020" /></w:tblPr><w:tblGrid><w:gridCol w:w="1" /></w:tblGrid><w:tr><w:tc><w:p /></w:tc></w:tr></w:tbl>`;
    const callout = `<w:tbl><w:tblPr><w:tblStyle w:val="Table" />${look}<w:tblBorders><w:left w:val="single" /></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="1" /></w:tblGrid><w:tr><w:tc><w:p><w:r><w:drawing>x</w:drawing></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const out = unwrapFloatTablesXml(`${layout}${header}${callout}`)!;
    expect(out.match(/<w:bottom w:val="nil" \/>/g)).toHaveLength(1);
    expect(out.indexOf('<w:tblBorders>')).toBeLessThan(out.indexOf('<w:tblLayout'));
    expect(out.endsWith(`${header}${callout}`)).toBe(true);
  });

  it("adds top and bottom rules to Pandoc's default Table style once, leaving styles with borders alone", () => {
    const styles = '<w:styles><w:style w:default="1" w:styleId="Table" w:type="table"><w:tblPr><w:tblInd w:w="0" /><w:tblCellMar><w:top w:w="0" /></w:tblCellMar></w:tblPr><w:tblStylePr w:type="firstRow"><w:tblPr /></w:tblStylePr></w:style></w:styles>';
    const out = addDefaultTableRulesXml(styles)!;
    expect(out).toContain('<w:tblInd w:w="0" /><w:tblBorders><w:top w:val="single" w:sz="8"');
    expect(out).toMatch(/<w:bottom w:val="single" w:sz="8"[^>]*\/><\/w:tblBorders><w:tblCellMar>/);
    expect(addDefaultTableRulesXml(out)).toBeNull();
  });

  it('leaves data tables, multi-cell layouts and callouts alone', () => {
    expect(unwrapFloatTablesXml(dataTable)).toBeNull();
    expect(unwrapFloatTablesXml(wrap('<w:p><w:r><w:t>callout</w:t></w:r></w:p>'))).toBeNull();
    const twoCells = `<w:tbl><w:tblPr /><w:tblGrid><w:gridCol w:w="1" /></w:tblGrid><w:tr><w:tc><w:tcPr /><w:bookmarkStart w:id="3" w:name="fig-b" /><w:p /></w:tc><w:tc><w:p /></w:tc></w:tr></w:tbl>`;
    expect(unwrapFloatTablesXml(twoCells)).toBeNull();
  });
});

describe('typst heading labels', () => {
  it('detects unnumbered headings that carry an id', () => {
    expect(usesUnnumberedIds('# Appendix B {#sec-age .unnumbered}\n')).toBe(true);
    expect(usesUnnumberedIds('## Notes {- #notes}\n')).toBe(true);
    expect(usesUnnumberedIds('# Intro {#sec-intro}\n')).toBe(false);
    expect(usesUnnumberedIds('# Refs {.unnumbered}\n')).toBe(false);
    expect(usesUnnumberedIds('text {#a .unnumbered}\n')).toBe(false);
  });
  it('knows the Typst format keys', () => {
    expect(isTypstFormat('typst')).toBe(true);
    expect(isTypstFormat('jqas-typst')).toBe(true);
    expect(isTypstFormat('pdf')).toBe(false);
  });
});
