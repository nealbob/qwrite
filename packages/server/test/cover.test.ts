import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { normalizeTemplateSpec } from '@qwrite/core';
import { spawnSync } from 'node:child_process';
import { applyDocxCover, COVER_FILTER, coverCss, coverDivAttrs, coverDocumentXml, coverStylesXml, docxCoverStyles, imprintSectionXml, quietIndexedMetaWarnings, solidPng, titlePageXml, typstCoverDefs, usesCover, usesImprint, usesTitleBlock } from '../src/cover.js';
import { extensionYml, listTemplates, makeTemplateThumbnail, newDocumentFromTemplate, patchDocumentXml, patchStylesXml, STARTER_FILE, stripTitleBlockXml, typstPagePartial } from '../src/template.js';
import { authorNames } from '../src/gallery.js';
import { readZip, writeZip, zipEntry } from '../src/tableNote.js';
import { BUNDLED_DIR, rmDir } from './helpers.js';

const spec = (cover: unknown) => normalizeTemplateSpec({ name: 't', page: { paper: 'a4', margins: '2.5cm' }, cover }).spec;

describe('cover spec', () => {
  it('has no cover unless the spec says so, and a default one for a bare `cover:`', () => {
    expect(normalizeTemplateSpec({ name: 't' }).spec.cover).toBeNull();
    const bare = normalizeTemplateSpec(YAML.parse('name: t\ncover:\n')).spec.cover!;
    expect(bare).toMatchObject({ image: 'full-width', background: null, color: null, align: 'left' });
    expect(bare.topPt).toBeGreaterThan(200);
    expect(normalizeTemplateSpec({ name: 't', cover: true }).spec.cover).toEqual(bare);
  });

  it('reads every key and reports bad values', () => {
    const c = spec({ image: 'full-bleed', background: '#123', color: 'FFFFFF', align: 'center', top: '9cm', title: 34, subtitle: 17, note: 11 }).cover!;
    expect(c).toEqual({ image: 'full-bleed', background: '#112233', color: '#FFFFFF', align: 'center', topPt: 255.12, sizes: { title: 34, subtitle: 17, note: 11 } });
    const bad = normalizeTemplateSpec({ name: 't', cover: { image: 'tiled', align: 'middle', top: 12, colour: 'red' } });
    expect(bad.errors.join('\n')).toMatch(/cover.image/);
    expect(bad.errors.join('\n')).toMatch(/cover.align/);
    expect(bad.errors.join('\n')).toMatch(/cover.top/);
    expect(bad.warnings).toContain('unknown key "cover.colour" (ignored)');
  });
});

describe('cover generators', () => {
  const s = spec({ image: 'full-bleed', background: '#1F3A5F', color: '#FFFFFF', top: '9cm' });

  it('Typst: a page of its own with the picture as its background, and no title block when there is a cover', () => {
    const t = typstCoverDefs(s);
    // The template's cover as defaults a document's cover block can override.
    expect(t).toContain('#let qw-cover(img: none, bleed: true, wide: false, scale: 100%, fill: rgb("#1F3A5F"), color: rgb("#FFFFFF"), pos: left, from-top: 255.12pt, body) = page(');
    expect(t).toContain('background: if bleed and img != none { image(img, width: 100%, height: 100%, fit: "cover") } else { none },');
    // From the page's top edge, less the 2.5 cm top margin.
    expect(t).toContain('#pad(top: calc.max(0pt, from-top - 70.87pt))[');
    expect(t).toContain('#set text(fill: color) if color != none');
    expect(t).toMatch(/#let qw-cover-title\(size: [\d.]+pt, fill: rgb\("#FFFFFF"\), body\)/);
    expect(t).toContain('#let qw-imprint(body)');
    const fw = typstCoverDefs(spec({ image: 'full-width' }));
    expect(fw).toContain('bleed: false, wide: false, scale: 100%, fill: none, color: none');
    expect(fw).toContain('layout(size => { let im = image(img, width: size.width * scale); if measure(im).height > cap { image(img, height: cap) } else { im } })');
    expect(typstPagePartial(s)).toContain('$if(qwrite-cover)$');
  });

  it('Word: cover styles, light text only where Word shows the background, the title block hidden, no footer on page 1', () => {
    const st = docxCoverStyles(s);
    expect(Object.keys(st)).toEqual(['CoverTop', 'CoverPicture', 'CoverTitle', 'CoverSubtitle', 'CoverNote', 'CoverText', 'BlockTitle', 'BlockSubtitle', 'DocTitle', 'DocSubtitle', 'BlockAuthor', 'BlockNote', 'AbstractHeading', 'BlockAbstract', 'Imprint']);
    // A background: the reference document keeps the heading colour (white text would vanish without qwrite's pass).
    expect(st.CoverTitle).toContain('<w:color w:val="1F3A5F" />'.replace('1F3A5F', s.colors.heading.slice(1)));
    expect(st.CoverTitle).not.toContain('FFFFFF');
    expect(docxCoverStyles(spec({ color: '#AA0000' })).CoverTitle).toContain('<w:color w:val="AA0000" />');
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const styles = patchStylesXml(`<w:styles xmlns:w="${W}"><w:docDefaults /><w:style w:type="paragraph" w:styleId="Author"><w:name w:val="Author" /><w:pPr><w:jc w:val="center" /></w:pPr></w:style></w:styles>`, s);
    // The template never hides title-block styles; export removes Pandoc's leading title-block paragraphs from document.xml.
    expect(styles).not.toContain('vanish');
    const withTitle =
      `<w:document xmlns:w="${W}"><w:body>` +
      '<w:p><w:pPr><w:pStyle w:val="Title" /></w:pPr><w:r><w:t>My Title</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Author" /></w:pPr><w:r><w:t>Neal</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="CoverTop" /></w:pPr></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Title" /></w:pPr><w:r><w:t>Later Title</w:t></w:r></w:p>' +
      '</w:body></w:document>';
    const stripped = stripTitleBlockXml(withTitle);
    expect(stripped).not.toContain('My Title');
    expect(stripped).not.toContain('Neal');
    expect(stripped).toContain('CoverTop');
    // Only leading title-block paragraphs are removed; a later paragraph using Title is untouched.
    expect(stripped).toContain('Later Title');
    const doc = `<w:document xmlns:w="${W}"><w:body><w:p /><w:sectPr><w:footnotePr /></w:sectPr></w:body></w:document>`;
    expect(patchDocumentXml(doc, s)).not.toContain('titlePg');
    const cover = titlePageXml('<w:body><w:sectPr><w:cols w:space="708" /><w:docGrid /></w:sectPr></w:body>')!;
    expect(cover).toContain('<w:titlePg /><w:docGrid />');
    expect(titlePageXml(cover)).toBeNull();
  });

  it('imprint page: no header or footer (Word section, Typst marker)', () => {
    expect(usesImprint('::: {.imprint}\ntext\n:::')).toBe(true);
    expect(usesImprint('::: {.cover}\n:::')).toBe(false);
    const fin = '<w:sectPr><w:headerReference r:id="rId9" w:type="default" /><w:pgSz w:h="16838" w:w="11906" /><w:pgMar w:top="1417" /><w:cols w:space="708" /><w:titlePg /></w:sectPr>';
    const pb = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    const cover = '<w:p><w:pPr><w:pStyle w:val="CoverTitle" /></w:pPr><w:r><w:t>T</w:t></w:r></w:p>';
    const imp = '<w:p><w:pPr><w:pStyle w:val="Imprint" /></w:pPr><w:r><w:t>(c)</w:t></w:r></w:p>';
    const body = '<w:p><w:pPr><w:pStyle w:val="Heading1" /></w:pPr><w:r><w:t>H</w:t></w:r></w:p>';
    const out = imprintSectionXml(`<w:document><w:body>${cover}${pb}${imp}${imp}\n    ${pb}${body}${fin}</w:body></w:document>`)!;
    // The page break after the imprint becomes a section break with the page set-up and no header or footer.
    expect(out).toContain(`${imp}${imp}<w:p><w:pPr><w:sectPr><w:pgSz w:h="16838" w:w="11906" /><w:pgMar w:top="1417" /><w:cols w:space="708" /></w:sectPr></w:pPr></w:p>${body}`);
    // The body's section keeps its header and loses the cover's "different first page".
    expect(out).toContain('<w:headerReference r:id="rId9" w:type="default" />');
    expect(out).not.toContain('titlePg');
    // An imprint after the text (a colophon) is left alone in Word.
    expect(imprintSectionXml(`<w:document><w:body>${body}${imp}${fin}</w:body></w:document>`)).toBeNull();
    expect(typstCoverDefs(s)).toContain('#let qw-imprint(body) = { v(1fr); [#metadata(none) <qw-quiet>];');
  });

  it('HTML: hides the title block and styles the cover', () => {
    const css = coverCss(s);
    expect(css).toContain('#title-block-header { display: none; }');
    expect(css).toContain('background: var(--qw-cover-bg, #1F3A5F);');
    // The template's image placement is the default; a cover block's class switches it.
    expect(css).toContain('.cover:not(.qw-cover-pagewidth):not(.qw-cover-fullwidth) img.qw-cover-image { position: absolute;');
    expect(css).toContain('.cover.qw-cover-fullwidth img.qw-cover-image { display: inline-block;');
  });

  it('every template runs the cover filter after Quarto', () => {
    const ext = YAML.parse(extensionYml(s, 'h')).contributes.formats;
    for (const f of ['docx', 'typst', 'html']) expect(ext[f].filters).toContainEqual({ path: 'qwrite-cover.lua', at: 'post-quarto' });
    expect(COVER_FILTER).toContain("doc.meta['qwrite-cover'] = true");
    expect(COVER_FILTER).not.toContain('${');
  });

  it('finds cover divs in markdown', () => {
    expect(usesCover('::: {.cover}\nx\n:::\n')).toBe(true);
    expect(usesCover('::: {#c .cover .big}\nx\n:::\n')).toBe(true);
    expect(usesCover('::: cover\nx\n:::\n')).toBe(true);
    expect(usesCover('::: {.cover-title}\nx\n:::\n')).toBe(false);
    expect(usesCover('Some .cover text\n')).toBe(false);
  });
});

const hasQuarto = spawnSync('quarto', ['--version']).status === 0;

describe('title block written in the document (::: {.title-block})', () => {
  const s = normalizeTemplateSpec({ name: 't', sizes: { body: 11, title: 17, abstract: 10 } }).spec;

  it('finds a title block in markdown', () => {
    expect(usesTitleBlock('::: {.title-block}\nx\n:::\n')).toBe(true);
    expect(usesTitleBlock('::: {#t .title-block}\nx\n:::\n')).toBe(true);
    expect(usesTitleBlock('::: {.cover}\nx\n:::\n')).toBe(false);
  });

  it('Typst, Word and HTML: its functions, styles and CSS; Pandoc title styles hidden in Word on request', () => {
    const typ = typstCoverDefs(s);
    for (const f of ['qw-title-block', 'qw-tb-title', 'qw-tb-subtitle', 'qw-tb-author', 'qw-tb-note', 'qw-abstract', 'qw-abstract-title']) expect(typ).toContain(`#let ${f}(`);
    expect(typ).toContain('size: 17pt');
    const w = docxCoverStyles(s);
    for (const id of ['BlockTitle', 'BlockSubtitle', 'BlockAuthor', 'BlockNote', 'AbstractHeading', 'BlockAbstract']) expect(w[id]).toContain(`w:styleId="${id}"`);
    expect(coverCss(s)).toContain('#title-block-header { display: none; }');
    const body =
      '<w:document><w:body>\n' +
      '  <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>T</w:t></w:r></w:p>\n' +
      '  <w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr><w:r><w:t>S</w:t></w:r></w:p>\n' +
      '  <w:p><w:pPr><w:pStyle w:val="Author"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>\n' +
      '  <w:p><w:pPr><w:pStyle w:val="Date"/></w:pPr><w:r><w:t>D</w:t></w:r></w:p>\n' +
      '  <w:p><w:pPr><w:pStyle w:val="AbstractTitle"/></w:pPr><w:r><w:t>Abstract</w:t></w:r></w:p>\n' +
      '  <w:p><w:pPr><w:pStyle w:val="Abstract"/></w:pPr><w:r><w:t>Sum</w:t></w:r></w:p>\n' +
      '  <w:p><w:pPr><w:pStyle w:val="BlockTitle"/></w:pPr><w:r><w:t>Own Title</w:t></w:r></w:p>\n' +
      '</w:body></w:document>';
    const out = stripTitleBlockXml(body);
    expect(out).toBe('<w:document><w:body>\n  <w:p><w:pPr><w:pStyle w:val="BlockTitle"/></w:pPr><w:r><w:t>Own Title</w:t></w:r></w:p>\n</w:body></w:document>');
    // Self-closing <w:p /> stops stripping without swallowing a following Title paragraph.
    const selfClosing = '<w:document><w:body><w:p /><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Keep</w:t></w:r></w:p></w:body></w:document>';
    expect(stripTitleBlockXml(selfClosing)).toBe(selfClosing);
  });

  it('drops the Quarto warnings about indexed fields from the log, and only those', () => {
    const log = 'one\n\u001b[33mWARNING (main.lua:1) Unknown meta key author.1.name specified in a metadata Shortcode.\r\nWARNING (main.lua:1) Unknown meta key titel specified in a metadata Shortcode.\ntwo';
    expect(quietIndexedMetaWarnings(log)).toBe('one\nWARNING (main.lua:1) Unknown meta key titel specified in a metadata Shortcode.\ntwo');
  });

  it.skipIf(!hasQuarto)('the filter fills in indexed fields and turns the block into Typst paragraphs', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-tb-'));
    try {
      await fs.writeFile(path.join(dir, 'f.lua'), COVER_FILTER, 'utf8');
      const md = [
        '---',
        'author:',
        '  - name: Ada Example',
        '  - name: Ben Sample',
        '---',
        '',
        '::: {.title-block}',
        '[The Title]{.tb-title}',
        '',
        '[**?meta:author.2.name**]{.tb-author}',
        '',
        '::: {.abstract}',
        '[Abstract]{.abstract-title}',
        '',
        'The abstract.',
        ':::',
        ':::',
        '',
      ].join('\n');
      await fs.writeFile(path.join(dir, 'in.md'), md, 'utf8');
      const run = (to: string) => spawnSync('quarto', ['pandoc', 'in.md', '-f', 'markdown', '-t', to, '--lua-filter', 'f.lua'], { cwd: dir, encoding: 'utf8' });
      const typ = run('typst');
      expect(typ.status, typ.stderr).toBe(0);
      expect(typ.stdout).toContain('#qw-title-block[');
      expect(typ.stdout).toContain('#qw-tb-title[The Title]');
      expect(typ.stdout).toContain('#qw-tb-author[Ben Sample]');
      expect(typ.stdout).toContain('#qw-abstract[');
      expect(typ.stdout).toContain('#qw-abstract-title[Abstract]');
      expect(typ.stdout).not.toContain('?meta');
      expect(run('native').stdout).not.toContain('?meta');
    } finally {
      await rmDir(dir);
    }
  });
});

describe('Word export: the cover pass', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const inline =
    '<w:drawing><wp:inline><wp:extent cx="2000000" cy="1000000" /><wp:effectExtent b="0" l="0" r="0" t="0" /><wp:docPr id="21" name="Picture" />' +
    '<a:graphic><a:graphicData uri="x"><pic:pic><pic:blipFill><a:blip r:embed="rId20" /><a:stretch><a:fillRect /></a:stretch></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
  const docXml =
    `<w:document xmlns:w="${W}"><w:body>` +
    '<w:p><w:pPr><w:pStyle w:val="CoverTop" /></w:pPr><w:bookmarkStart w:id="910001" w:name="_qwcover_start"/><w:bookmarkEnd w:id="910001"/></w:p>' +
    `<w:p><w:pPr><w:pStyle w:val="CoverPicture" /></w:pPr><w:bookmarkStart w:id="910002" w:name="_qwcover_img"/><w:bookmarkEnd w:id="910002"/><w:r>${inline}</w:r></w:p>` +
    '<w:p><w:pPr><w:pStyle w:val="CoverTitle" /></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>' +
    '<w:sectPr /></w:body></w:document>';
  const page = normalizeTemplateSpec({ name: 'p', page: { paper: 'a4' } }).spec;
  const cover = { image: 'full-bleed' as const, background: '#1F3A5F', color: '#FFFFFF', align: 'left' as const, topPt: 255, sizes: { title: 34, subtitle: 17, note: 11 } };

  it('puts the picture behind the text at page size, cropped to the page, over the background', () => {
    const r = coverDocumentXml(docXml, cover, page)!;
    expect(r.background).toBe(true);
    expect(r.xml).not.toContain('_qwcover_img');
    expect(r.xml).not.toContain('<wp:inline>');
    const anchors = r.xml.match(/<wp:anchor\b[\s\S]*?<\/wp:anchor>/g)!;
    expect(anchors).toHaveLength(2);
    expect(anchors[0]).toContain('rIdQwCoverBackground');
    expect(anchors[1]).toContain('r:embed="rId20"');
    expect(anchors[1]).toContain(`<wp:extent cx="${210 * 36000}" cy="${297 * 36000}" />`);
    // A 2:1 picture on a portrait page: cropped at the sides.
    expect(anchors[1]).toMatch(/<a:srcRect l="(\d+)" r="\1" \/>/);
    expect(r.xml.indexOf('<wp:anchor')).toBeLessThan(r.xml.indexOf('CoverTitle'));
  });

  const tspec = normalizeTemplateSpec({ name: 't', page: { paper: 'a4', margins: '2.5cm' }, colors: { heading: '#1F3A5F' }, cover: { image: 'full-bleed', background: '#1F3A5F', color: '#FFFFFF' } }).spec;
  const files = (extra: Array<[string, string]> = []) =>
    writeZip([
      zipEntry('[Content_Types].xml', Buffer.from('<Types><Default Extension="xml" ContentType="application/xml" /></Types>')),
      zipEntry('word/document.xml', Buffer.from(docXml)),
      zipEntry('word/_rels/document.xml.rels', Buffer.from('<Relationships></Relationships>')),
      ...extra.map(([n, t]) => zipEntry(n, Buffer.from(t))),
    ]);

  it('sizes a picture above the text: at text width, or across the page', () => {
    const width = (r: { xml: string }) => Number(/<wp:extent cx="(\d+)"/.exec(r.xml)![1]);
    const full = coverDocumentXml(docXml, { ...cover, background: null, image: 'full-width' }, page)!;
    const m = page.page.margins;
    expect(width(full)).toBeCloseTo(210 * 36000 - (m.left + m.right) * 12700, -2);
    const wide = coverDocumentXml(docXml, { ...cover, background: null, image: 'page-width' }, page)!;
    expect(width(wide)).toBe(210 * 36000);
    expect(wide.xml).toContain(`<w:ind w:left="${-Math.round(m.left * 20)}"`);
  });

  it('does nothing to a file without a cover', () => {
    expect(coverDocumentXml(`<w:document xmlns:w="${W}"><w:body><w:p /></w:body></w:document>`, cover, page)).toBeNull();
    const none = writeZip([zipEntry('word/document.xml', Buffer.from(`<w:document xmlns:w="${W}"><w:body><w:p /></w:body></w:document>`))]);
    expect(applyDocxCover(none, tspec, cover)).toBeNull();
  });

  it('adds the background picture and gives the cover styles the cover colour', () => {
    const docx = files([['word/styles.xml', '<w:styles><w:style w:type="paragraph" w:styleId="CoverTitle"><w:name w:val="Cover Title" /><w:rPr><w:b /><w:color w:val="1F3A5F" /><w:sz w:val="68" /></w:rPr></w:style></w:styles>']]);
    const out = Object.fromEntries(readZip(applyDocxCover(docx, tspec, cover)!).map((e) => [e.name, e.data()]));
    expect(out['word/media/qwcover-background.png'].subarray(1, 4).toString()).toBe('PNG');
    expect(out['word/_rels/document.xml.rels'].toString()).toContain('Target="media/qwcover-background.png"');
    expect(out['[Content_Types].xml'].toString()).toContain('<Default Extension="png" ContentType="image/png" />');
    const styles = out['word/styles.xml'].toString();
    expect(styles.match(/w:styleId="CoverTitle"/g)).toHaveLength(1);
    expect(styles).toMatch(/w:styleId="CoverTitle"[\s\S]*?<w:color w:val="FFFFFF" \/><w:sz w:val="68" \/>/);
    expect(styles).toContain('w:styleId="CoverText"');
  });

  it("applies a document's cover overrides: sizes, alignment and a full-width picture kept in the text", () => {
    const own = { ...cover, image: 'full-width' as const, background: null, color: '#7A1F1F', align: 'center' as const, sizes: { title: 40, subtitle: 17, note: 11 } };
    const out = Object.fromEntries(readZip(applyDocxCover(files([['word/styles.xml', '<w:styles></w:styles>']]), tspec, own)!).map((e) => [e.name, e.data().toString()]));
    expect(out['word/document.xml']).toContain('<wp:inline>');
    expect(out['word/document.xml']).not.toContain('<wp:anchor');
    expect(out['word/styles.xml']).toMatch(/w:styleId="CoverTitle"[\s\S]*?<w:jc w:val="center" \/>[\s\S]*?<w:color w:val="7A1F1F" \/><w:sz w:val="80" \/>/);
  });

  it('replaces each cover style whole, as Pandoc writes them', () => {
    const pandoc = '<w:styles><w:style w:customStyle="1" w:styleId="CoverText" w:type="paragraph"><w:name w:val="Cover Text" /><w:rPr /></w:style><w:style w:customStyle="1" w:styleId="Imprint" w:type="paragraph"><w:rPr><w:sz w:val="17" /></w:rPr></w:style></w:styles>';
    const out = coverStylesXml(pandoc, { CoverText: '<w:style w:styleId="CoverText">NEW</w:style>', CoverNote: '<w:style w:styleId="CoverNote">ADDED</w:style>' });
    expect(out).toBe(
      '<w:styles><w:style w:styleId="CoverText">NEW</w:style><w:style w:customStyle="1" w:styleId="Imprint" w:type="paragraph"><w:rPr><w:sz w:val="17" /></w:rPr></w:style><w:style w:styleId="CoverNote">ADDED</w:style></w:styles>',
    );
  });

  it("reads the cover block's attributes from the markdown", () => {
    expect(coverDivAttrs('# x\n\n::: {.cover background="#7A1F1F" image=full-width top=\'8cm\'}\nT\n:::\n')).toEqual({ background: '#7A1F1F', image: 'full-width', top: '8cm' });
    expect(coverDivAttrs('::: {.cover}\nT\n:::\n')).toEqual({});
    expect(coverDivAttrs('::: {.cover-title}\nT\n:::\n')).toBeNull();
  });

  it('makes a valid one-colour PNG', () => {
    const p = solidPng('#0F4C5C');
    expect(p.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  });
});

describe('gallery', () => {
  it('reads authors from a name, a list of names or Quarto author objects', () => {
    expect(authorNames('Example Institute')).toBe('Example Institute');
    expect(authorNames(['Ada', 'Ben'])).toBe('Ada, Ben');
    expect(authorNames([{ name: 'Ada Example', affiliations: ['X'] }, { name: { literal: 'Ben Sample' } }])).toBe('Ada Example, Ben Sample');
    expect(authorNames(undefined)).toBeNull();
  });

  it('every bundled template with a starter has its picture, and a picture is made from the starter as rendered', async () => {
    for (const t of (await listTemplates(os.tmpdir(), BUNDLED_DIR, path.join(os.tmpdir(), 'no-library'))).filter((x) => x.starter)) expect(t.thumb, t.name).toBe(true);
    const into = fsSync.mkdtempSync(path.join(os.tmpdir(), 'qw-thumb-'));
    try {
      const f = await makeTemplateThumbnail('letter', into, { libDir: path.join(into, 'no-library') });
      expect((await fs.readFile(f)).subarray(1, 4).toString()).toBe('PNG');
    } finally {
      rmDir(into);
    }
  }, 120_000);
});

describe('starter documents', () => {
  const tmp = fsSync.mkdtempSync(path.join(os.tmpdir(), 'qw-starter-'));
  // Not this computer's own My templates.
  const home = process.env.QWRITE_HOME;
  process.env.QWRITE_HOME = tmp;
  afterAll(() => {
    if (home === undefined) delete process.env.QWRITE_HOME;
    else process.env.QWRITE_HOME = home;
    rmDir(tmp);
  });

  it('the bundled templates with a starter are listed as such', async () => {
    const list = await listTemplates(tmp);
    const starters = list.filter((t) => t.starter).map((t) => t.name).sort();
    expect(starters).toEqual([
      'brief',
      'cv',
      'cv-modern',
      'letter',
      'letter-modern',
      'official-report',
      'preprint',
      'report',
      'talk',
      'talk-academic',
      'talk-dark',
      'talk-executive',
      'talk-field',
      'talk-studio',
      'working-paper',
    ]);
    expect(list.find((t) => t.name === 'report')!.card).toMatchObject({ widthMm: 210, heightMm: 297, cover: { image: 'full-bleed' } });
    for (const t of starters) {
      const text = await fs.readFile(path.join(BUNDLED_DIR, t, STARTER_FILE), 'utf8');
      // Each starter is set up for its own template's three formats; a deck for its Reveal.js slides.
      const deck = list.find((x) => x.name === t)!.card!.widthMm > list.find((x) => x.name === t)!.card!.heightMm;
      for (const f of deck ? ['revealjs'] : ['docx', 'typst', 'html']) expect(text, t).toContain(`${t}-${f}:`);
    }
  });

  it('writes the starter, copies its assets and installs the template; never over a file', async () => {
    fsSync.writeFileSync(path.join(tmp, '.git'), '');
    const doc = path.join(tmp, 'annual.qmd');
    const fake = writeZip([
      zipEntry('[Content_Types].xml', Buffer.from('<Types></Types>')),
      zipEntry('word/document.xml', Buffer.from('<w:document xmlns:w="w"><w:body><w:sectPr /></w:body></w:document>')),
      zipEntry('word/styles.xml', Buffer.from('<w:styles><w:docDefaults /></w:styles>')),
      zipEntry('word/_rels/document.xml.rels', Buffer.from('<Relationships></Relationships>')),
    ]);
    const r = await newDocumentFromTemplate(doc, 'report', BUNDLED_DIR, fake);
    expect(r.copiedAssets).toEqual([path.join('assets', 'cover.jpg')]);
    expect(await fs.readFile(doc, 'utf8')).toContain('::: {.cover}');
    expect(fsSync.existsSync(path.join(tmp, '_extensions', 'qwrite', 'qwrite-cover.lua'))).toBe(true);
    await expect(newDocumentFromTemplate(doc, 'report', BUNDLED_DIR, fake)).rejects.toThrow(/already exists/);
    // A second document shares the folder's styles and keeps the existing picture.
    const r2 = await newDocumentFromTemplate(path.join(tmp, 'second.qmd'), 'report', BUNDLED_DIR, fake);
    expect(r2.copiedAssets).toEqual([]);
    // Styles only: a blank document.
    const x = path.join(tmp, 'x.qmd');
    expect((await newDocumentFromTemplate(x, 'jqas', BUNDLED_DIR)).title).toBe('JQAS manuscript');
    const body = (await fs.readFile(x, 'utf8')).replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
    expect(body.trim()).toBe('');
    await expect(newDocumentFromTemplate(path.join(tmp, 'y.qmd'), 'no-such')).rejects.toThrow(/no template/);
  });
});
