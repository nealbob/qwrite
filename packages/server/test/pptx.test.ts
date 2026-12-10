import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseTemplateYaml } from '../src/template.js';
import { buildReferencePptx, pandocDefaultReferencePptx, patchMaster, patchSectionLayout, patchTheme, pptxLook } from '../src/pptx.js';
import { readZip } from '../src/tableNote.js';
import { exportFormatKey, isDeckMeta } from '../src/export.js';
import { printArgs } from '../src/deckPdf.js';

const hasQuarto = spawnSync('quarto', ['--version']).status === 0;
const deck = (extra = '') => parseTemplateYaml(`name: t\nkind: slides\nfonts: {heading: Georgia, body: Arial}\ncolors: {heading: "#1F3A5F"}\nsizes: {body: 24, h2: 40}\n${extra}`).spec;

describe('reference.pptx', () => {
  it('converts Reveal.js px to points on a 720 pt slide, and the slide height to the aspect', () => {
    const l = pptxLook(deck());
    // 960 px wide -> 720 pt: 24 px is 18 pt.
    expect(l.sz.body).toBe(1800);
    expect(l.sz.h2).toBe(3000);
    expect([l.cy, l.type]).toEqual([5143500, 'screen16x9']);
    const four = pptxLook(deck('slides: {aspect: "4:3"}\n'));
    // 720 x 540 px: 10 x 7.5 in.
    expect([four.cy, four.type]).toEqual([6858000, 'screen4x3']);
    expect(four.sz.body).toBe(2400);
    expect(l.heading).toBe('#1F3A5F');
  });

  it("patches the theme's fonts and colours, the master's title and body sizes, and the section header", () => {
    const l = pptxLook(deck());
    const theme = patchTheme('<a:dk1><a:sysClr val="windowText"/></a:dk1><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont>', l);
    expect(theme).toContain('<a:majorFont><a:latin typeface="Georgia"/>');
    expect(theme).toContain('<a:minorFont><a:latin typeface="Arial"/>');
    expect(theme).toContain('<a:accent1><a:srgbClr val="1F3A5F"/></a:accent1>');
    const master = patchMaster(
      '<p:titleStyle><a:lvl1pPr algn="ctr" x="1"><a:defRPr sz="3300" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr marL="1"><a:defRPr sz="2100"/></a:lvl1pPr><a:lvl2pPr marL="2"><a:defRPr sz="1800"/></a:lvl2pPr></p:bodyStyle>',
      l,
    );
    expect(master).toContain('<a:lvl1pPr algn="l" x="1"><a:defRPr sz="3000" b="1" i="0" kern="1200"><a:solidFill><a:srgbClr val="1F3A5F"/></a:solidFill>');
    expect(master).toContain('<a:lvl1pPr marL="1"><a:defRPr sz="1800"/>');
    expect(master).toContain('<a:lvl2pPr marL="2"><a:defRPr sz="1620"/>');
    const secXml = '<p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="722313" y="3305176"/><a:ext cx="7772400" cy="1021556"/></a:xfrm></p:spPr><p:txBody><a:bodyPr anchor="t"/><a:lstStyle><a:lvl1pPr algn="l"><a:defRPr sz="3600" b="1" cap="all"/></a:lvl1pPr></a:lstStyle>';
    const secMid = patchSectionLayout(secXml, l);
    expect(secMid).not.toContain('cap="all"');
    expect(secMid).toContain('b="1" i="0"');
    expect(secMid).toContain('<a:bodyPr anchor="ctr"/>');
    expect(secMid).not.toContain('y="3305176"');
    const secItalicTop = patchSectionLayout(secXml, pptxLook(deck('headings: {style: ["italic", "bold italic"]}\nslides: {section-align: top}\n')));
    expect(secItalicTop).toContain('b="0" i="1"');
    expect(secItalicTop).toContain('<a:bodyPr anchor="t"/>');
    const secBottom = patchSectionLayout(secXml, pptxLook(deck('slides: {section-align: bottom}\n')));
    expect(secBottom).toContain('<a:bodyPr anchor="b"/>');
  });

  it.skipIf(!hasQuarto)("builds from Pandoc's default: the slide size, the theme and the layouts keep their names", async () => {
    const base = await pandocDefaultReferencePptx();
    const out = readZip(buildReferencePptx(base, deck('slides: {aspect: "4:3", title-slide: {background: "#1F3A5F"}}\n')));
    const file = (n: string) => out.find((e) => e.name === n)!.data().toString('utf8');
    expect(file('ppt/presentation.xml')).toContain('<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>');
    expect(file('ppt/theme/theme1.xml')).toContain('<a:latin typeface="Georgia"/>');
    const layouts = out.filter((e) => e.name.startsWith('ppt/slideLayouts/slideLayout') && e.name.endsWith('.xml')).map((e) => e.data().toString('utf8'));
    const title = layouts.find((x) => x.includes('<p:cSld name="Title Slide"'))!;
    expect(title).toContain('<p:bg><p:bgPr><a:solidFill><a:srgbClr val="1F3A5F"/>');
    for (const name of ['Title and Content', 'Section Header', 'Two Content', 'Comparison', 'Blank']) expect(layouts.some((x) => x.includes(`<p:cSld name="${name}"`))).toBe(true);
    // Reproducible: the same spec gives the same bytes.
    expect(buildReferencePptx(base, deck()).equals(buildReferencePptx(base, deck()))).toBe(true);
  }, 60_000);
});

describe('deck exports', () => {
  it('a deck is a document whose first format is a slide format', () => {
    expect(isDeckMeta({ format: { 'qwrite-revealjs': 'default', html: 'default' } })).toBe(true);
    expect(isDeckMeta({ format: ['pptx'] })).toBe(true);
    expect(isDeckMeta({ format: { html: 'default', revealjs: 'default' } })).toBe(false);
    expect(isDeckMeta({})).toBe(false);
  });

  it("exports a deck's PowerPoint with its template's pptx format, and its PDF from the slides", () => {
    const meta = { format: { 'qwrite-revealjs': 'default' } };
    expect(exportFormatKey(meta, 'pptx')).toBe('qwrite-pptx');
    expect(exportFormatKey({ format: { 'qwrite-revealjs': 'default', pptx: { incremental: true } } }, 'pptx')).toBe('pptx');
    expect(exportFormatKey({ format: { revealjs: 'default' } }, 'pptx')).toBe('pptx');
    expect(exportFormatKey(meta, 'pdf')).toBe('qwrite-revealjs');
    expect(exportFormatKey({ format: { revealjs: 'default', beamer: 'default' } }, 'pdf')).toBe('beamer');
    // A document that also lists slides still exports its PDF with Typst.
    expect(exportFormatKey({ format: { typst: 'default', revealjs: 'default' } }, 'pdf')).toBe('typst');
  });

  it("prints the slides in Reveal.js's print mode with a profile of its own", () => {
    const a = printArgs('C:/x/deck.html', 'C:/x/deck.pdf', 'C:/tmp/p');
    expect(a).toContain('--headless=new');
    expect(a).toContain('--print-to-pdf=C:/x/deck.pdf');
    expect(a).toContain('--user-data-dir=C:/tmp/p');
    expect(a[a.length - 1]).toMatch(/^file:\/\/\/.*deck\.html\?print-pdf$/);
  });
});
