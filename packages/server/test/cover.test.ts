import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { normalizeTemplateSpec } from '@qwrite/core';
import { applyDocxCover, COVER_FILTER, coverCss, coverDocumentXml, coverStylesXml, docxCoverStyles, solidPng, typstCoverDefs, usesCover } from '../src/cover.js';
import { BUNDLED_DIR, extensionYml, listTemplates, newDocumentFromTemplate, patchDocumentXml, patchStylesXml, STARTER_FILE, typstPagePartial } from '../src/template.js';
import { readZip, writeZip, zipEntry } from '../src/tableNote.js';
import { rmDir } from './helpers.js';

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
    expect(t).toContain('#let qw-cover(img: none, body) = page(header: none, footer: none, fill: rgb("#1F3A5F"), background: if img != none { image(img, width: 100%, height: 100%, fit: "cover") }');
    // 9 cm from the page's top edge, less the 2.5 cm top margin.
    expect(t).toContain('#pad(top: 184.25pt)[');
    expect(t).toContain('#set text(fill: rgb("#FFFFFF"))');
    expect(t).toContain('#let qw-imprint(body)');
    const fw = typstCoverDefs(spec({ image: 'full-width' }));
    expect(fw).toContain('background: none');
    expect(fw).toContain('#if img != none { image(img, width: 100%)');
    expect(typstPagePartial(s)).toContain('$if(qwrite-cover)$');
  });

  it('Word: cover styles, light text only where Word shows the background, the title block hidden, no footer on page 1', () => {
    const st = docxCoverStyles(s);
    expect(Object.keys(st)).toEqual(['CoverTop', 'CoverPicture', 'CoverTitle', 'CoverSubtitle', 'CoverNote', 'CoverText', 'Imprint']);
    // A background: the reference document keeps the heading colour (white text would vanish without qwrite's pass).
    expect(st.CoverTitle).toContain('<w:color w:val="1F3A5F" />'.replace('1F3A5F', s.colors.heading.slice(1)));
    expect(st.CoverTitle).not.toContain('FFFFFF');
    expect(docxCoverStyles(spec({ color: '#AA0000' })).CoverTitle).toContain('<w:color w:val="AA0000" />');
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const styles = patchStylesXml(`<w:styles xmlns:w="${W}"><w:docDefaults /><w:style w:type="paragraph" w:styleId="Author"><w:name w:val="Author" /><w:pPr><w:jc w:val="center" /></w:pPr></w:style></w:styles>`, s);
    expect(styles).toMatch(/w:styleId="Title"[\s\S]*?<w:vanish \/>[\s\S]*?<\/w:style>/);
    expect(styles).toMatch(/w:styleId="Author"[\s\S]*?<w:rPr><w:vanish \/><\/w:rPr><\/w:style>/);
    expect(patchStylesXml(`<w:styles xmlns:w="${W}"><w:docDefaults /></w:styles>`, spec(false))).not.toContain('vanish');
    const doc = `<w:document xmlns:w="${W}"><w:body><w:p /><w:sectPr><w:footnotePr /></w:sectPr></w:body></w:document>`;
    expect(patchDocumentXml(doc, s)).toContain('<w:titlePg />');
    expect(patchDocumentXml(doc, spec(false))).not.toContain('titlePg');
  });

  it('HTML: hides the title block and styles the cover', () => {
    const css = coverCss(s);
    expect(css).toContain('body:has(.cover) #title-block-header { display: none; }');
    expect(css).toContain('background: #1F3A5F;');
    expect(css).toContain('object-fit: cover');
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
  const page = { widthMm: 210, heightMm: 297 };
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

  it('does nothing without a cover, or for a cover Word can draw itself', () => {
    expect(coverDocumentXml(`<w:document xmlns:w="${W}"><w:body><w:p /></w:body></w:document>`, cover, page)).toBeNull();
    const plain = writeZip([zipEntry('word/document.xml', Buffer.from(docXml))]);
    expect(applyDocxCover(plain, { ...cover, image: 'full-width', background: null }, page)).toBeNull();
  });

  it('adds the background picture and colours the cover text', () => {
    const docx = writeZip([
      zipEntry('[Content_Types].xml', Buffer.from('<Types><Default Extension="xml" ContentType="application/xml" /></Types>')),
      zipEntry('word/document.xml', Buffer.from(docXml)),
      zipEntry('word/_rels/document.xml.rels', Buffer.from('<Relationships></Relationships>')),
      zipEntry('word/styles.xml', Buffer.from('<w:styles><w:style w:type="paragraph" w:styleId="CoverTitle"><w:name w:val="Cover Title" /><w:rPr><w:b /><w:color w:val="1F3A5F" /><w:sz w:val="68" /></w:rPr></w:style></w:styles>')),
    ]);
    const out = Object.fromEntries(readZip(applyDocxCover(docx, cover, page)!).map((e) => [e.name, e.data()]));
    expect(out['word/media/qwcover-background.png'].subarray(1, 4).toString()).toBe('PNG');
    expect(out['word/_rels/document.xml.rels'].toString()).toContain('Target="media/qwcover-background.png"');
    expect(out['[Content_Types].xml'].toString()).toContain('<Default Extension="png" ContentType="image/png" />');
    expect(out['word/styles.xml'].toString()).toContain('<w:b /><w:color w:val="FFFFFF" /><w:sz w:val="68" />');
  });

  it('recolours only the cover styles', () => {
    const st = '<w:style w:styleId="CoverNote"><w:rPr><w:sz w:val="22" /></w:rPr></w:style><w:style w:styleId="BodyText"><w:rPr><w:sz w:val="22" /></w:rPr></w:style>';
    expect(coverStylesXml(st, '#FFFFFF')).toBe('<w:style w:styleId="CoverNote"><w:rPr><w:color w:val="FFFFFF" /><w:sz w:val="22" /></w:rPr></w:style><w:style w:styleId="BodyText"><w:rPr><w:sz w:val="22" /></w:rPr></w:style>');
    // As Pandoc writes them: an empty rPr is `<w:rPr />`, and the next style must keep its own colours.
    const pandoc = '<w:style w:customStyle="1" w:styleId="CoverText" w:type="paragraph"><w:name w:val="Cover Text" /><w:rPr /></w:style><w:style w:customStyle="1" w:styleId="Imprint" w:type="paragraph"><w:rPr><w:sz w:val="17" /></w:rPr></w:style>';
    expect(coverStylesXml(pandoc, '#FFFFFF')).toBe(
      '<w:style w:customStyle="1" w:styleId="CoverText" w:type="paragraph"><w:name w:val="Cover Text" /><w:rPr><w:color w:val="FFFFFF" /></w:rPr></w:style><w:style w:customStyle="1" w:styleId="Imprint" w:type="paragraph"><w:rPr><w:sz w:val="17" /></w:rPr></w:style>',
    );
  });

  it('makes a valid one-colour PNG', () => {
    const p = solidPng('#0F4C5C');
    expect(p.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  });
});

describe('starter documents', () => {
  const tmp = fsSync.mkdtempSync(path.join(os.tmpdir(), 'qw-starter-'));
  afterAll(() => rmDir(tmp));

  it('the bundled templates with a starter are listed as such', async () => {
    const list = await listTemplates(tmp);
    const starters = list.filter((t) => t.starter).map((t) => t.name).sort();
    expect(starters).toEqual(['brief', 'cv', 'cv-modern', 'letter', 'letter-modern', 'preprint', 'report', 'working-paper']);
    expect(list.find((t) => t.name === 'report')!.card).toMatchObject({ widthMm: 210, heightMm: 297, cover: { image: 'full-bleed' } });
    for (const t of starters) {
      const text = await fs.readFile(path.join(BUNDLED_DIR, t, STARTER_FILE), 'utf8');
      // Each starter is set up for its own template's three formats.
      for (const f of ['docx', 'typst', 'html']) expect(text, t).toContain(`${t}-${f}:`);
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
    expect(r.copiedAssets).toEqual([path.join('assets', 'cover.png')]);
    expect(await fs.readFile(doc, 'utf8')).toContain('::: {.cover}');
    expect(fsSync.existsSync(path.join(tmp, '_extensions', 'report', 'qwrite-cover.lua'))).toBe(true);
    await expect(newDocumentFromTemplate(doc, 'report', BUNDLED_DIR, fake)).rejects.toThrow(/already exists/);
    // A second document reuses the installed template and keeps the existing picture.
    const r2 = await newDocumentFromTemplate(path.join(tmp, 'second.qmd'), 'report', BUNDLED_DIR, fake);
    expect(r2.copiedAssets).toEqual([]);
    await expect(newDocumentFromTemplate(path.join(tmp, 'x.qmd'), 'jqas', BUNDLED_DIR, fake)).rejects.toThrow(/no starter/);
  });
});
