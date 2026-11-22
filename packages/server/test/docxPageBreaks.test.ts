import { describe, expect, it } from 'vitest';
import { pageBreaksBeforeXml } from '../src/docxFloats.js';

const BRK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const para = (t: string, ppr = '') => `<w:p>${ppr}<w:r><w:t>${t}</w:t></w:r></w:p>`;

describe('pageBreaksBeforeXml', () => {
  it('turns a lone break paragraph into page-break-before on the next paragraph', () => {
    const out = pageBreaksBeforeXml(para('A') + BRK + para('B'));
    expect(out).toBe(para('A') + para('B', '<w:pPr><w:pageBreakBefore /></w:pPr>'));
  });
  it('puts it after the style and keep settings of an existing pPr', () => {
    const out = pageBreaksBeforeXml(BRK + para('H', '<w:pPr><w:pStyle w:val="Heading1" /><w:keepNext /><w:jc w:val="center"/></w:pPr>'));
    expect(out).toBe(para('H', '<w:pPr><w:pStyle w:val="Heading1" /><w:keepNext /><w:pageBreakBefore /><w:jc w:val="center"/></w:pPr>'));
  });
  it('leaves breaks before tables, before other breaks, and at the end', () => {
    expect(pageBreaksBeforeXml(BRK + '<w:tbl></w:tbl>')).toBeNull();
    expect(pageBreaksBeforeXml(para('A') + BRK)).toBeNull();
    const two = pageBreaksBeforeXml(BRK + BRK + para('B'));
    expect(two).toBe(BRK + para('B', '<w:pPr><w:pageBreakBefore /></w:pPr>'));
  });
});
