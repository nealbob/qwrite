import { describe, expect, it } from 'vitest';
import { defaultTemplateSpec } from '@qwrite/core';
import { applyTableStyleMarkersXml, centerDataTablesXml, styleDocxCaptionsXml } from '../src/docxFloats.js';
import { docxStyles, typstBeforeBody } from '../src/template.js';

describe('DOCX table post-processing', () => {
  it('bolds Table/Figure caption prefixes and removes Quarto duplicate pPr', () => {
    const xml =
      '<w:p><w:pPr><w:jc w:val="center" /></w:pPr><w:pPr><w:jc w:val="left"/><w:pStyle w:val="TableCaption" /></w:pPr>' +
      '<w:r><w:t xml:space="preserve">Table\u00A01: Example caption</w:t></w:r></w:p>';
    const out = styleDocxCaptionsXml(xml, 'bold');
    expect(out).toBeTruthy();
    expect(out).not.toContain('<w:jc w:val="center" /></w:pPr><w:pPr>');
    expect(out).toContain('<w:rPr><w:b /><w:bCs /></w:rPr><w:t xml:space="preserve">Table\u00A01</w:t>');
    expect(out).toContain(': Example caption');
  });

  it('centres data tables by default without touching already-aligned tables', () => {
    const xml =
      '<w:tbl><w:tblPr><w:tblStyle w:val="Table" /><w:tblW w:type="auto" w:w="0" /><w:tblLook w:firstRow="1" /></w:tblPr><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>';
    const out = centerDataTablesXml(xml);
    expect(out).toContain('<w:tblW w:type="auto" w:w="0" /><w:jc w:val="center" /><w:tblLook');

    const leftXml =
      '<w:tbl><w:tblPr><w:tblStyle w:val="Table" /><w:jc w:val="left" /><w:tblLook w:firstRow="1" /></w:tblPr><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>';
    expect(centerDataTablesXml(leftXml)).toBeNull();
  });

  it('applies per-table border, stripe, and alignment markers and strips the hidden bookmark', () => {
    const xml =
      '<w:tbl><w:tblPr><w:tblStyle w:val="Table" /><w:tblW w:type="auto" w:w="0" /><w:tblLook w:firstRow="1" /></w:tblPr>' +
      '<w:tr><w:tc><w:tcPr /><w:p><w:bookmarkStart w:id="950001" w:name="_qwtbl_bordered_striped_right"/><w:bookmarkEnd w:id="950001"/><w:r><w:t>H</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:tcPr /><w:p><w:r><w:t>R1</w:t></w:r></w:p></w:tc></w:tr>' +
      '</w:tbl>';
    const out = applyTableStyleMarkersXml(xml)!;
    expect(out).not.toContain('_qwtbl_');
    expect(out).toContain('<w:jc w:val="right" />');
    expect(out).toContain('<w:insideV w:val="single"');
    expect(out).toContain('w:fill="F5F5F5"');
  });

  it('generates global border styles in Word and Typst template outputs', () => {
    const spec = defaultTemplateSpec('test');
    spec.tables.borders = 'grid';
    expect(docxStyles(spec).Table).toContain('<w:insideV w:val="single"');
    expect(typstBeforeBody(spec)).toContain('#set table(stroke: 0.5pt + luma(150))');

    spec.tables.borders = 'borderless';
    expect(docxStyles(spec).Table).toContain('<w:bottom w:val="nil" />');
    expect(typstBeforeBody(spec)).toContain('#show table.hline: none');
  });
});
