import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { normalizeTemplateSpec, splitExtensionFormat, splitPlaceholders } from '@qwrite/core';
import {
  brandYml,
  buildReferenceDocx,
  extensionYml,
  findExtensionDir,
  formatWithTemplate,
  generateTemplate,
  htmlCss,
  installTemplate,
  isStale,
  listTemplates,
  parseTemplateYaml,
  SPEC_FILE,
  specHash,
  templateStatus,
  typstBeforeBody,
  typstPagePartial,
  templateProvidesFilters,
  copyMissingTemplates,
  createTemplate,
  formatWithoutTemplate,
  parseFontLines,
  parseWindowsFontNames,
  readSpecFile,
  saveSpec,
  updateSpecText,
  revealScss,
  revealFormat,
  titleSlideTyp,
  newDocumentFromTemplate,
} from '../src/template.js';
import { readReferenceDoc } from '../src/refdoc.js';
import { readZip, writeZip, zipEntry } from '../src/tableNote.js';
import { exportFormatKey } from '../src/export.js';
import { createQwriteApp } from '../src/app.js';
import { BUNDLED_DIR, makeRepo, rmDir } from './helpers.js';

const near = (a: number, b: number, e = 0.05) => expect(Math.abs(a - b)).toBeLessThan(e);

/** A small stand-in for Pandoc's default reference.docx: the parts the generator patches. */
function fakeBase(): Buffer {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const styles =
    `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W}">` +
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" /><w:sz w:val="24" /></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" /></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal" /><w:qFormat /></w:style>' +
    '<w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text" /><w:basedOn w:val="Normal" /><w:pPr><w:spacing w:before="180" w:after="180" /></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1" /><w:basedOn w:val="Normal" /><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi" /><w:color w:val="0F4761" w:themeColor="accent1" w:themeShade="BF" /><w:sz w:val="40" /></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="Heading1Char"><w:name w:val="Heading 1 Char" /><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" /><w:color w:val="0F4761" w:themeColor="accent1" w:themeShade="BF" /></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="VerbatimChar"><w:name w:val="Verbatim Char" /><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" /><w:sz w:val="22" /></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink" /><w:rPr><w:color w:val="4F81BD" w:themeColor="accent1" /></w:rPr></w:style>' +
    '</w:styles>';
  const doc = `<?xml version="1.0" encoding="utf-8"?><w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p /><w:sectPr><w:footnotePr><w:numRestart w:val="eachSect" /></w:footnotePr></w:sectPr></w:body></w:document>`;
  const rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="x/styles" Id="rId2" Target="styles.xml" /></Relationships>';
  const ct = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml" /></Types>';
  return writeZip([
    zipEntry('[Content_Types].xml', Buffer.from(ct)),
    zipEntry('word/document.xml', Buffer.from(doc)),
    zipEntry('word/styles.xml', Buffer.from(styles)),
    zipEntry('word/_rels/document.xml.rels', Buffer.from(rels)),
  ]);
}

const files = (buf: Buffer) => Object.fromEntries(readZip(buf).map((e) => [e.name, e.data().toString('utf8')]));
const style = (styles: string, id: string) => new RegExp(`<w:style\\b[^>]*w:styleId="${id}"[^>]*>[\\s\\S]*?</w:style>`).exec(styles)?.[0] ?? '';

describe('spec parsing', () => {
  it('fills every default for an empty spec', () => {
    const { spec, errors, warnings } = normalizeTemplateSpec(null, 'x');
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(spec.name).toBe('x');
    expect(spec.page.paper).toBe('a4');
    expect(spec.sizes.body).toBe(11);
    expect(spec.headings.levels).toHaveLength(6);
    expect(spec.footer.center).toBe('{page}');
  });

  it('reads the bundled JQAS spec without errors or warnings', async () => {
    const r = parseTemplateYaml(await fs.readFile(path.join(BUNDLED_DIR, 'jqas', SPEC_FILE), 'utf8'));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const s = r.spec;
    expect(s.name).toBe('jqas');
    expect(s.page.margins.top).toBe(72); // 2.54cm
    expect(s.fonts).toEqual({ body: 'Times New Roman', heading: 'Times New Roman', mono: 'Consolas' });
    expect(s.spacing.line).toBe(1.5);
    expect(s.spacing.afterPt).toBe(6);
    expect(s.headings.numbered).toBe(true);
    expect(s.headings.levels.map((l) => [l.bold, l.italic])).toEqual([
      [true, false],
      [true, false],
      [true, true],
      [false, true],
      [false, true],
      [false, true],
    ]);
    expect(s.sizes.h5).toBe(12); // follows h4
  });

  it('reads the bundled article spec without errors', async () => {
    const r = parseTemplateYaml(await fs.readFile(path.join(BUNDLED_DIR, 'article', SPEC_FILE), 'utf8'));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.spec.header.right).toBe('{title}');
  });

  it('accepts margins as one length, {x, y} or per side, in cm/mm/in/pt', () => {
    expect(normalizeTemplateSpec({ page: { margins: '1in' } }).spec.page.margins).toEqual({ top: 72, right: 72, bottom: 72, left: 72 });
    const m = normalizeTemplateSpec({ page: { margins: { x: '20mm', y: '1in', left: '3cm' } } }).spec.page.margins;
    near(m.right, 56.69);
    near(m.left, 85.04);
    expect(m.top).toBe(72);
  });

  it('turns letter landscape into a wide page', () => {
    const p = normalizeTemplateSpec({ page: { paper: 'US-Letter', orientation: 'landscape' } }).spec.page;
    expect(p).toMatchObject({ paper: 'letter', widthMm: 279.4, heightMm: 215.9, landscape: true });
  });

  it('reads line spacing as a multiple or an exact length', () => {
    expect(normalizeTemplateSpec({ spacing: { line: 2 } }).spec.spacing).toMatchObject({ line: 2, lineExactPt: null });
    expect(normalizeTemplateSpec({ spacing: { line: '14pt' } }).spec.spacing).toMatchObject({ line: null, lineExactPt: 14 });
  });

  it('warns about unknown keys and reports bad values with the key path', () => {
    const r = normalizeTemplateSpec({
      colour: 'red',
      page: { paper: 'b5', margins: 2, size: 1 },
      sizes: { body: 'big' },
      spacing: { line: 9 },
      headings: { style: ['heavy'] },
      captions: { table: 'left' },
      colors: { link: 'blue' },
      justify: 'maybe',
      footer: { center: 'Page {page} of {total}' },
    });
    expect(r.warnings).toEqual(expect.arrayContaining(['unknown key "colour" (ignored)', 'unknown key "page.size" (ignored)', expect.stringContaining('{total}')]));
    const all = r.errors.join('\n');
    for (const k of ['page.paper', 'page.margins', 'sizes.body', 'spacing.line', 'headings.style[1]', 'captions.table', 'colors.link', 'justify']) expect(all).toContain(`"${k}"`);
    expect(all).toContain('give a unit'); // bare number margins
    // Invalid values fall back to the defaults.
    expect(r.spec.page.paper).toBe('a4');
    expect(r.spec.sizes.body).toBe(11);
  });

  it('reports YAML syntax errors', () => {
    const r = parseTemplateYaml('page: [a4\n');
    expect(r.errors[0]).toMatch(/not valid YAML/);
  });

  it('splits header/footer placeholders', () => {
    expect(splitPlaceholders('Page {page} of {pages} {x}')).toEqual([{ text: 'Page ' }, { field: 'page' }, { text: ' of ' }, { field: 'pages' }, { text: ' {x}' }]);
  });

  it('names extension formats as Quarto does', () => {
    expect(splitExtensionFormat('jqas-docx')).toEqual({ template: 'jqas', base: 'docx' });
    expect(splitExtensionFormat('my-journal-typst')).toEqual({ template: 'my-journal', base: 'typst' });
    expect(splitExtensionFormat('docx')).toBeNull();
    expect(splitExtensionFormat('html5')).toBeNull();
  });
});

describe('reference.docx generator', () => {
  const jqas = () => parseTemplateYaml(fsSync.readFileSync(path.join(BUNDLED_DIR, 'jqas', SPEC_FILE), 'utf8')).spec;

  it('sets page size, margins, styles and a page-number footer', () => {
    const out = buildReferenceDocx(fakeBase(), jqas());
    const ref = readReferenceDoc(out);
    near(ref.paper.widthMm, 210);
    near(ref.paper.heightMm, 297);
    near(ref.margins.left, 25.4);
    expect(ref.body).toMatchObject({ font: 'Times New Roman', sizePt: 12, lineMultiple: 1.5, spaceAfterPt: 6, align: 'left' });
    expect(ref.headings[0]).toMatchObject({ font: 'Times New Roman', sizePt: 14, bold: true, italic: false, spaceBeforePt: 18 });
    expect(ref.headings[2]).toMatchObject({ bold: true, italic: true });
    expect(ref.caption.sizePt).toBe(11);
    expect(ref.tableSizePt).toBe(11);
    expect(ref.tablePadTopPt).toBe(3);
    const f = files(out);
    const st = f['word/styles.xml'];
    expect(style(st, 'TableNote')).toContain('<w:sz w:val="20" />');
    // booktabs: outer bottom rule under the last row, header rules from the firstRow conditional
    expect(style(st, 'Table')).toMatch(/<w:tblBorders><w:top w:val="nil" \/><w:left w:val="nil" \/><w:bottom w:val="single" w:sz="8"/);
    expect(style(st, 'FootnoteText')).toContain('<w:sz w:val="20" />');
    expect(style(st, 'VerbatimChar')).toContain('w:ascii="Consolas"');
    expect(style(st, 'Hyperlink')).toContain('<w:color w:val="000000" />');
    expect(st).not.toMatch(/themeColor="accent1"|Theme="major/);
    expect(f['word/footer1.xml']).toMatch(/<w:jc w:val="center" \/>[\s\S]*<w:instrText xml:space="preserve"> PAGE <\/w:instrText>/);
    expect(f['word/header1.xml']).toBeUndefined();
    expect(f['word/document.xml']).toContain('<w:footerReference w:type="default" r:id="rIdQwFooterDefault" />');
    expect(f['word/document.xml']).toContain('<w:pgSz w:w="11906" w:h="16838" />');
    expect(f['word/_rels/document.xml.rels']).toContain('Target="footer1.xml"');
    expect(f['[Content_Types].xml']).toContain('PartName="/word/footer1.xml"');
  });

  it('writes a header with tab stops and fields, justification and indent', () => {
    const { spec } = normalizeTemplateSpec({
      justify: true,
      spacing: { indent: '1cm', line: '15pt' },
      header: { left: 'Draft & <notes>', right: '{title}' },
      footer: { right: 'Page {page} of {pages}' },
      colors: { heading: '#1f4e79' },
    });
    const f = files(buildReferenceDocx(fakeBase(), spec));
    const st = f['word/styles.xml'];
    expect(style(st, 'BodyText')).toContain('<w:jc w:val="both" />');
    expect(style(st, 'BodyText')).toContain('<w:ind w:firstLine="567" />');
    expect(style(st, 'FirstParagraph')).toContain('<w:ind w:firstLine="0" />');
    expect(style(st, 'Compact')).toContain('<w:jc w:val="left" />');
    expect(style(st, 'Normal')).toContain('w:line="300" w:lineRule="exact"');
    // A right tab stop at the text width (A4 less the default 2.54 cm margins) for [text]{.right}, before <w:spacing> (schema order).
    expect(style(st, 'Normal')).toContain('<w:tabs><w:tab w:val="right" w:pos="9026" /></w:tabs><w:spacing');
    expect(style(st, 'Heading1')).toContain('<w:color w:val="1F4E79" />');
    expect(style(st, 'Heading1Char')).toContain('<w:color w:val="1F4E79" />');
    const hdr = f['word/header1.xml'];
    expect(hdr).toContain('<w:tab w:val="right"');
    expect(hdr).toContain('Draft &amp; &lt;notes&gt;');
    expect(hdr).toContain(' TITLE ');
    expect(f['word/footer1.xml']).toMatch(/<w:jc w:val="right" \/>[\s\S]* PAGE [\s\S]* NUMPAGES /);
    expect(f['word/document.xml']).toMatch(/headerReference[\s\S]*footerReference/);
  });

  it('gives the same bytes for the same input', () => {
    const base = fakeBase();
    expect(buildReferenceDocx(base, jqas()).equals(buildReferenceDocx(base, jqas()))).toBe(true);
  });

  it('matches the committed JQAS reference.docx styles', () => {
    const committed = readReferenceDoc(fsSync.readFileSync(path.join(BUNDLED_DIR, 'jqas', 'reference.docx')));
    const fresh = readReferenceDoc(buildReferenceDocx(fakeBase(), jqas()));
    expect(fresh.body).toEqual(committed.body);
    expect(fresh.headings).toEqual(committed.headings);
    expect(fresh.margins).toEqual(committed.margins);
  });
});

describe('Typst, HTML and _extension.yml generators', () => {
  const { spec } = normalizeTemplateSpec({
    name: 'demo',
    page: { paper: 'letter', margins: '2cm' },
    fonts: { body: 'Charter', heading: 'Inter' },
    sizes: { body: 10, h1: 16 },
    spacing: { line: 1.5, after: '4pt', indent: '12pt' },
    headings: { numbered: true },
    captions: { table: 'below', label: 'bold', separator: '.' },
    header: { center: 'Cost $5 "quoted" #tag {title}' },
  });

  it('page.typ: Quarto page set-up with fallbacks, header, rules', () => {
    const t = typstPagePartial(spec);
    expect(t).toContain('paper: $if(papersize)$"$papersize$"$else$"us-letter"$endif$');
    expect(t).toContain('(top: 2cm, right: 2cm, bottom: 2cm, left: 2cm)');
    // Literal text is a Typst string, `$` doubled for the Pandoc template; {title} is the template variable.
    expect(t).toContain('#"Cost $$5 \\"quoted\\" #tag "$if(title)$$title$$endif$');
    expect(t).toContain('$if(page-numbering)$$else$  footer: { set text(size: 9pt); context if query(<qw-quiet>).any((q) => q.location().page() == here().page()) { none } else { align(center)[#context counter(page).display("1")] } },$endif$');
    expect(t).toMatch(/#set par\(leading: [\d.]+pt, spacing: [\d.]+pt \+ 4pt, first-line-indent: 12pt\)/);
    expect(t).toContain('#show heading.where(level: 1): set text(size: 16pt, weight: "bold", style: "normal")');
    expect(t).toContain('#show heading: set text(font: ("Inter",)');
    expect(t).toContain('#let article = article.with(heading-family: ("Inter",)');
    expect(t).toContain('#show figure.caption: it => context [#text(weight: "bold")');
    expect(typstBeforeBody(spec)).toContain('#set par(justify: false)');
  });

  it('_extension.yml: formats, options and the spec hash', () => {
    const y = extensionYml(spec, 'abc123');
    expect(y).toMatch(/^# generated by qwrite/);
    expect(y).toContain('# qwrite-template-hash: abc123');
    const ext = YAML.parse(y);
    const f = ext.contributes.formats;
    expect(f.common).toEqual({ 'tbl-cap-location': 'bottom', 'fig-cap-location': 'bottom', 'number-sections': true, crossref: { 'title-delim': '.' } });
    const cover = { path: 'qwrite-cover.lua', at: 'post-quarto' };
    expect(f.docx).toEqual({ 'reference-doc': 'reference.docx', filters: ['qwrite-tables.lua', 'qwrite-right.lua', cover] });
    expect(f.typst).toMatchObject({
      papersize: 'us-letter',
      mainfont: 'Charter',
      fontsize: '10pt',
      'section-numbering': '1.1.1',
      'template-partials': ['page.typ'],
      'include-before-body': ['qwrite-before.typ'],
      filters: ['qwrite-typst.lua', 'qwrite-tables.lua', 'qwrite-right.lua', cover],
    });
    expect(f.typst.margin).toEqual({ top: '2cm', right: '2cm', bottom: '2cm', left: '2cm' });
    // Quarto's default page numbering is off, so the template's own footer (with its {page}) is drawn.
    expect(f.typst['page-numbering']).toBe(false);
    expect(f.html).toEqual({ css: ['qwrite-template.css'], filters: ['qwrite-right.lua', cover] });
  });

  it('footer: none turns off the Typst page numbers; `---` is a full-width rule', () => {
    const { spec: bare } = normalizeTemplateSpec({ name: 'bare', footer: 'none', colors: { heading: '#1F3864' } });
    expect(YAML.parse(extensionYml(bare, 'x')).contributes.formats.typst['page-numbering']).toBe(false);
    expect(typstPagePartial(bare)).toContain('#let horizontalrule = line(length: 100%, stroke: 0.6pt + rgb("#1F3864"))');
  });

  it('_brand.yml and CSS carry the typography', () => {
    const b = YAML.parse(brandYml(spec));
    expect(b.typography.base).toEqual({ family: 'Charter', size: '10pt', 'line-height': 1.77 });
    expect(b.typography.headings.family).toBe('Inter');
    const css = htmlCss(spec);
    expect(css).toContain('font-family: "Charter", serif; font-size: 10pt; line-height: 1.77;');
    expect(css).toContain('h1:not(.title) { font-size: 1.6em; font-weight: 700');
    expect(css).toContain('text-indent: 1.2em');
  });
});

describe('templates on disk', () => {
  let root: string;
  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-template-'));
    await fs.mkdir(path.join(root, '.git'));
    await fs.mkdir(path.join(root, 'paper', 'sub'), { recursive: true });
    await fs.writeFile(path.join(root, '_quarto.yml'), 'project:\n  type: default\n');
    await fs.mkdir(path.join(root, '_extensions', 'house'), { recursive: true });
    await fs.writeFile(path.join(root, '_extensions', 'house', SPEC_FILE), 'title: House style\nsizes:\n  body: 10\n');
    await fs.mkdir(path.join(root, '_extensions', 'acme', 'plain'), { recursive: true });
    await fs.writeFile(path.join(root, '_extensions', 'acme', 'plain', '_extension.yml'), 'title: plain\n');
  });
  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('in a Quarto project, finds a template from the document folder up to the project folder', async () => {
    const docDir = path.join(root, 'paper', 'sub');
    expect(findExtensionDir(docDir, 'house')).toEqual({ dir: path.join(root, '_extensions', 'house'), hasSpec: true });
    expect(findExtensionDir(docDir, 'plain')).toEqual({ dir: path.join(root, '_extensions', 'acme', 'plain'), hasSpec: false });
    expect(findExtensionDir(docDir, 'nope')).toBeNull();
    const st = await templateStatus({ format: { 'house-docx': 'default', 'house-typst': { toc: true }, 'plain-html': 'default', pdf: 'default' } }, docDir, BUNDLED_DIR);
    expect(st.used).toHaveLength(1);
    expect(st.used[0]).toMatchObject({ name: 'house', formats: ['house-docx', 'house-typst'], stale: true, errors: [] });
    expect(st.used[0].spec.sizes.body).toBe(10);
    expect(st.missing).toEqual(['plain-html']);
    expect(st.available.map((t) => `${t.source}:${t.name}`)).toEqual(expect.arrayContaining(['project:house', 'bundled:jqas', 'bundled:article']));
  });

  it('without a project, looks only beside the document, as Quarto does; a missing template is copied in', async () => {
    const top = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-lookup-'));
    try {
      const docDir = path.join(top, 'sub');
      await fs.mkdir(docDir);
      await fs.mkdir(path.join(top, '_extensions', 'mine'), { recursive: true });
      await fs.writeFile(path.join(top, '_extensions', 'mine', SPEC_FILE), 'title: Mine\n');
      expect(findExtensionDir(docDir, 'mine')).toBeNull();
      const meta = { format: { 'mine-docx': 'default', 'brief-typst': 'default', 'unknown-html': 'default', html: 'default' } };
      expect(await copyMissingTemplates(meta, docDir, BUNDLED_DIR, path.join(top, 'no-library'))).toEqual(['mine', 'brief']);
      expect(findExtensionDir(docDir, 'mine')).toEqual({ dir: path.join(docDir, '_extensions', 'mine'), hasSpec: true });
      expect(await copyMissingTemplates(meta, docDir)).toEqual([]);
    } finally {
      rmDir(top);
    }
  });

  it('generates next to the spec and is then up to date', async () => {
    const dir = path.join(root, '_extensions', 'house');
    const r = await generateTemplate(dir, { base: fakeBase() });
    expect(r.written.sort()).toEqual(['_brand.yml', '_extension.yml', 'page.typ', 'qwrite-before.typ', 'qwrite-cover.lua', 'qwrite-right.lua', 'qwrite-slides.scss', 'qwrite-tables.lua', 'qwrite-template.css', 'qwrite-typst.lua', 'reference.docx']);
    expect(await isStale(dir)).toBe(false);
    // The export does not add its own copies of the filters the extension runs.
    const docDir = path.join(root, 'paper', 'sub');
    expect(templateProvidesFilters(docDir, 'house-typst')).toBe(true);
    expect(templateProvidesFilters(docDir, 'house-docx')).toBe(true);
    expect(templateProvidesFilters(docDir, 'house-html', 'qwrite-right.lua')).toBe(true);
    expect(templateProvidesFilters(docDir, 'plain-typst')).toBe(false);
    expect(templateProvidesFilters(docDir, 'typst')).toBe(false);
    expect((await generateTemplate(dir, { base: fakeBase() })).written).toEqual([]);
    await fs.appendFile(path.join(dir, SPEC_FILE), 'justify: true\n');
    expect(await isStale(dir)).toBe(true);
  });

  it('refuses to generate from a spec with errors', async () => {
    const dir = path.join(root, '_extensions', 'bad');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, SPEC_FILE), 'page:\n  paper: b5\n');
    await expect(generateTemplate(dir, { base: fakeBase() })).rejects.toThrow(/page\.paper/);
    expect(fsSync.existsSync(path.join(dir, '_extension.yml'))).toBe(false);
  });

  it('copies a bundled template next to the document', async () => {
    const docDir = path.join(root, 'paper');
    const r = await installTemplate(docDir, 'article', BUNDLED_DIR, fakeBase());
    expect(r.copied).toBe(true);
    expect(r.dir).toBe(path.join(docDir, '_extensions', 'article'));
    expect(await isStale(r.dir)).toBe(false);
    // Again: the project copy is used, never overwritten.
    await fs.appendFile(path.join(r.dir, SPEC_FILE), '# mine\n');
    const again = await installTemplate(docDir, 'article', BUNDLED_DIR, fakeBase());
    expect(again.copied).toBe(false);
    expect(await fs.readFile(path.join(r.dir, SPEC_FILE), 'utf8')).toContain('# mine');
    await expect(installTemplate(docDir, 'plain', BUNDLED_DIR)).rejects.toThrow(/without a qwrite-template.yml/);
    await expect(installTemplate(docDir, '../x', BUNDLED_DIR)).rejects.toThrow(/bad template name/);
  });

  it('lists project templates before bundled ones of the same name', async () => {
    const list = await listTemplates(path.join(root, 'paper'), BUNDLED_DIR);
    expect(list.filter((t) => t.name === 'article').map((t) => t.source)).toEqual(['project']);
  });
});

describe('bundled templates', () => {
  it('have generated files that match their spec (run `qwrite template templates/<name>` after editing)', async () => {
    const names = [
      'article',
      'brief',
      'cv',
      'cv-modern',
      'letter',
      'letter-modern',
      'official-report',
      'preprint',
      'report',
      'slides',
      'talk',
      'talk-academic',
      'talk-dark',
      'talk-executive',
      'talk-field',
      'talk-studio',
      'working-paper',
    ];
    for (const name of names) {
      const dir = path.join(BUNDLED_DIR, name);
      const text = await fs.readFile(path.join(dir, SPEC_FILE), 'utf8');
      const parsed = parseTemplateYaml(text, name);
      expect(parsed.errors, name).toEqual([]);
      expect(parsed.warnings, name).toEqual([]);
      expect(await fs.readFile(path.join(dir, '_extension.yml'), 'utf8')).toContain(`# qwrite-template-hash: ${specHash(text)}`);
      expect(await isStale(dir)).toBe(false);
      const { spec } = parseTemplateYaml(text);
      expect(await fs.readFile(path.join(dir, 'page.typ'), 'utf8')).toBe(typstPagePartial(spec));
      expect(await fs.readFile(path.join(dir, 'qwrite-template.css'), 'utf8')).toBe(htmlCss(spec));
      expect(await fs.readFile(path.join(dir, 'qwrite-slides.scss'), 'utf8')).toBe(revealScss(spec));
    }
  });
});

describe('format: when switching templates', () => {
  it('goes back to plain formats when a template is no longer used', () => {
    const afl = { 'article-mine-html': { toc: false }, 'article-mine-docx': 'default', 'article-mine-typst': 'default', pdf: 'default' };
    expect(formatWithoutTemplate(afl, 'article-mine')).toEqual({ html: { toc: false }, docx: 'default', typst: 'default', pdf: 'default' });
    expect(Object.keys(formatWithoutTemplate(afl, 'article-mine') as object)).toEqual(['html', 'docx', 'typst', 'pdf']);
    // Another template's formats stay; a plain format already there wins.
    expect(formatWithoutTemplate({ 'jqas-docx': 'default', docx: { toc: true }, 'other-typst': 'default' }, 'jqas')).toEqual({ docx: { toc: true }, 'other-typst': 'default' });
    expect(formatWithoutTemplate('jqas-typst', 'jqas')).toBe('typst');
    expect(formatWithoutTemplate(['jqas-docx', { 'jqas-typst': { toc: true } }], 'jqas')).toEqual(['docx', { typst: { toc: true } }]);
    // Switching between templates and back round-trips.
    expect(formatWithTemplate(afl, 'jqas')).toEqual({ 'jqas-html': { toc: false }, 'jqas-docx': 'default', 'jqas-typst': 'default', pdf: 'default' });
  });

  it('renames docx/typst/html keys and keeps options and order', () => {
    expect(formatWithTemplate({ docx: { toc: true }, pdf: 'default', html: 'default' }, 'jqas')).toEqual({ 'jqas-docx': { toc: true }, pdf: 'default', 'jqas-html': 'default' });
    expect(formatWithTemplate({ 'article-typst': { toc: true } }, 'jqas')).toEqual({ 'jqas-typst': { toc: true } });
    expect(formatWithTemplate('typst', 'jqas')).toBe('jqas-typst');
    expect(formatWithTemplate(['docx', { typst: { toc: true } }], 'jqas')).toEqual(['jqas-docx', { 'jqas-typst': { toc: true } }]);
  });
  it('adds the template formats when the document has none of them', () => {
    expect(formatWithTemplate(undefined, 'jqas')).toEqual({ 'jqas-docx': 'default', 'jqas-typst': 'default', 'jqas-html': 'default' });
    expect(formatWithTemplate({ pdf: { toc: true } }, 'jqas')).toEqual({ pdf: { toc: true }, 'jqas-docx': 'default', 'jqas-typst': 'default', 'jqas-html': 'default' });
  });
  it('exports with the template format', () => {
    const meta = { format: { 'jqas-docx': 'default', 'jqas-typst': 'default' } };
    expect(exportFormatKey(meta, 'docx')).toBe('jqas-docx');
    expect(exportFormatKey(meta, 'pdf')).toBe('jqas-typst');
    expect(exportFormatKey(meta, 'html')).toBe('html');
    expect(exportFormatKey({ format: { pdf: {} } }, 'pdf')).toBe('pdf');
    expect(exportFormatKey({}, 'pdf')).toBe('typst');
  });
});

const hasQuarto = spawnSync('quarto', ['--version']).status === 0;

describe.skipIf(!hasQuarto)('quarto render with a generated template', () => {
  it(
    'renders the fixture to Word and Typst PDF with plain quarto render',
    async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-render-'));
      try {
        await fs.cp(path.join(BUNDLED_DIR, 'jqas'), path.join(dir, '_extensions', 'jqas'), { recursive: true });
        await fs.copyFile(path.join(import.meta.dirname, 'fixtures', 'template-paper.qmd'), path.join(dir, 'paper.qmd'));
        for (const to of ['jqas-docx', 'jqas-typst']) {
          const r = spawnSync('quarto', ['render', 'paper.qmd', '--to', to], { cwd: dir, encoding: 'utf8' });
          expect(r.status, `${to}: ${r.stderr}`).toBe(0);
        }
        const docx = readReferenceDoc(await fs.readFile(path.join(dir, 'paper.docx')));
        expect(docx.body.font).toBe('Times New Roman');
        near(docx.paper.widthMm, 210);
        expect(files(await fs.readFile(path.join(dir, 'paper.docx')))['word/footer1.xml']).toContain(' PAGE ');
        expect((await fs.stat(path.join(dir, 'paper.pdf'))).size).toBeGreaterThan(1000);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    },
    240_000,
  );
});

describe.skipIf(!hasQuarto)('template HTTP API', () => {
  it(
    'lists templates, uses a bundled one (format set through the front-matter PATCH) and regenerates',
    async () => {
      const r = await makeRepo();
      // jqas and article are in My templates now: give the app a home that has them.
      const oldHome = process.env.QWRITE_HOME;
      process.env.QWRITE_HOME = path.join(r.dir, 'qwhome');
      fsSync.cpSync(path.join(import.meta.dirname, 'fixtures', 'templates'), path.join(r.dir, 'qwhome', '.qwrite', 'templates'), { recursive: true });
      const qw = await createQwriteApp(r.docPath, { watch: false, webDist: path.join(r.dir, 'no-dist'), home: path.join(r.dir, 'home') });
      try {
        const port = await qw.listen(0);
        const call = async (method: string, url: string, body?: unknown) => {
          const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
          return { status: res.status, json: (await res.json()) as any };
        };
        let st = await call('GET', '/api/template');
        expect(st.json.used).toEqual([]);
        expect(st.json.available.map((t: any) => t.name)).toEqual(expect.arrayContaining(['jqas', 'article']));
        const use = await call('POST', '/api/template/use', { name: 'jqas' });
        expect(use.status).toBe(200);
        expect(use.json.copied).toBe(true);
        expect(use.json.format).toEqual({ 'jqas-html': { toc: true } });
        expect(fsSync.existsSync(path.join(r.dir, '_extensions', 'jqas', 'reference.docx'))).toBe(true);
        expect((await call('PATCH', '/api/doc/frontmatter', { set: { format: use.json.format } })).status).toBe(200);
        const text = await fs.readFile(r.docPath, 'utf8');
        expect(text).toContain('jqas-html:');
        expect(text).toContain('author: Me   # keep this comment');
        st = await call('GET', '/api/template');
        expect(st.json.used[0]).toMatchObject({ name: 'jqas', formats: ['jqas-html'], stale: false });
        const gen = await call('POST', '/api/template/generate', {});
        expect(gen.json.results[0].written).toEqual([]);
        expect((await call('POST', '/api/template/generate', { name: 'nope' })).status).toBe(404);

        // The template editor's routes.
        const spec = await call('GET', '/api/template/spec?name=jqas');
        expect(spec.json.raw).toMatchObject({ name: 'jqas', fonts: { body: 'Times New Roman' } });
        const bad = await call('PUT', '/api/template/spec', { name: 'jqas', spec: { ...spec.json.raw, page: { paper: 'b5' } } });
        expect(bad.status).toBe(400);
        const saved = await call('PUT', '/api/template/spec', { name: 'jqas', spec: { ...spec.json.raw, justify: true } });
        expect(saved.status).toBe(200);
        expect(saved.json.file.raw.justify).toBe(true);
        expect(saved.json.generated.written).toContain('_extension.yml');
        const made = await call('POST', '/api/template/new', { name: 'house', from: 'article', title: 'House style' });
        expect(made.status).toBe(200);
        expect((await call('POST', '/api/template/new', { name: 'house', from: 'article' })).status).toBe(409);
        expect((await call('GET', '/api/template')).json.available).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'house', source: 'project', title: 'House style' })]));
        const fonts = await call('GET', '/api/fonts');
        expect(['typst', 'system', 'none']).toContain(fonts.json.source);
        expect(Array.isArray(fonts.json.fonts)).toBe(true);
      } finally {
        if (oldHome === undefined) delete process.env.QWRITE_HOME;
        else process.env.QWRITE_HOME = oldHome;
        await qw.close();
        await rmDir(r.dir);
      }
    },
    120_000,
  );
});

describe('template editor: saving a spec', () => {
  const text = [
    '# My template: keep this header comment.',
    'name: mine',
    'title: Mine',
    '',
    'page:',
    '  paper: a4',
    '  margins: 2.54cm   # journal rule',
    '',
    'fonts:',
    '  body: Times New Roman',
    '',
    'headings:',
    '  style: [bold, bold, italic]',
    '',
  ].join('\n');

  it('changes only the edited keys and keeps comments', () => {
    const raw = YAML.parse(text);
    raw.page.margins = '2cm';
    raw.fonts.body = 'Georgia';
    raw.sizes = { body: 12 };
    raw.headings.style = ['bold', 'italic', 'italic', 'italic', 'italic', 'italic'];
    const out = updateSpecText(text, raw);
    expect(out).toContain('# My template: keep this header comment.');
    expect(out).toMatch(/margins: 2cm\s+# journal rule/);
    expect(out).toContain('body: Georgia');
    expect(out).toContain('style: [ bold, italic, italic, italic, italic, italic ]');
    expect(YAML.parse(out)).toEqual(raw);
  });

  it('removes keys set back to the default and drops emptied sections', () => {
    const raw = YAML.parse(text);
    delete raw.fonts.body;
    delete raw.page.margins;
    const out = updateSpecText(text, raw);
    expect(out).not.toContain('fonts:');
    expect(out).not.toContain('margins');
    expect(YAML.parse(out)).toEqual({ name: 'mine', title: 'Mine', page: { paper: 'a4' }, headings: { style: ['bold', 'bold', 'italic'] } });
  });

  it('quotes what YAML would misread (colours, {page})', () => {
    const out = updateSpecText(text, { ...YAML.parse(text), colors: { heading: '#1F3A5F' }, footer: { center: '{page} of {pages}' } });
    expect(YAML.parse(out).colors.heading).toBe('#1F3A5F');
    expect(YAML.parse(out).footer.center).toBe('{page} of {pages}');
  });

  describe('on disk', () => {
    let root: string;
    beforeAll(async () => {
      root = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-tpledit-'));
      await fs.mkdir(path.join(root, '.git'));
    });
    afterAll(() => rmDir(root));

    it('makes a new template from a bundled one, then saves edits and regenerates', async () => {
      const r = await createTemplate(root, 'mine', 'jqas', { title: 'My journal', bundledDir: BUNDLED_DIR, base: fakeBase() });
      expect(r.dir).toBe(path.join(root, '_extensions', 'mine'));
      expect(r.generated.written).toContain('_extension.yml');
      const f = await readSpecFile(r.dir);
      expect(f.raw).toMatchObject({ name: 'mine', title: 'My journal', fonts: { body: 'Times New Roman' } });
      expect(f.text).toContain('made from "jqas"');
      expect(f.errors).toEqual([]);

      const saved = await saveSpec(r.dir, { ...f.raw, name: 'renamed', fonts: { ...(f.raw!.fonts as object), body: 'Georgia' } }, { base: fakeBase() });
      expect(saved.file.raw).toMatchObject({ name: 'mine', fonts: { body: 'Georgia' } }); // the folder name wins
      expect(saved.generated.written).toContain('_extension.yml');
      expect(await isStale(r.dir)).toBe(false);
      expect(saved.file.text).toContain('made from "jqas"');

      await expect(saveSpec(r.dir, { ...f.raw, page: { paper: 'b5' } }, { base: fakeBase() })).rejects.toThrow(/page\.paper/);
      expect((await readSpecFile(r.dir)).raw).toMatchObject({ page: { paper: 'a4' } }); // nothing written
    });

    it('refuses a bad or taken name and an unknown source', async () => {
      await expect(createTemplate(root, 'mine', 'jqas', { bundledDir: BUNDLED_DIR, base: fakeBase() })).rejects.toThrow(/already/);
      await expect(createTemplate(root, 'a b', 'jqas', { bundledDir: BUNDLED_DIR })).rejects.toThrow(/cannot be a template name/);
      await expect(createTemplate(root, 'other', 'nope', { bundledDir: BUNDLED_DIR })).rejects.toThrow(/no template "nope"/);
    });

    it('copies from a project template too', async () => {
      const r = await createTemplate(root, 'mine2', 'mine', { bundledDir: BUNDLED_DIR, base: fakeBase() });
      expect((await readSpecFile(r.dir)).raw).toMatchObject({ name: 'mine2', title: 'mine2', fonts: { body: 'Georgia' } });
    });
  });
});

describe('font lists', () => {
  it('reads typst fonts output', () => {
    const CR = String.fromCharCode(13), LF = String.fromCharCode(10);
    expect(parseFontLines(['Arial' + CR, 'Cambria', '', 'Arial', '  Times New Roman ', ''].join(LF))).toEqual(['Arial', 'Cambria', 'Times New Roman']);
  });

  it('reads Windows registry font names as families', () => {
    const out = [
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
      '    Arial (TrueType)    REG_SZ    arial.ttf',
      '    Arial Bold Italic (TrueType)    REG_SZ    arialbi.ttf',
      '    Cambria & Cambria Math (TrueType)    REG_SZ    cambria.ttc',
      '    Segoe UI Semibold (TrueType)    REG_SZ    seguisb.ttf',
      '    Times New Roman Bold (TrueType)    REG_SZ    timesbd.ttf',
      '',
    ].join('\r\n');
    expect(parseWindowsFontNames(out)).toEqual(['Arial', 'Cambria', 'Cambria Math', 'Segoe UI', 'Times New Roman']);
  });
});

describe('slides (kind: slides)', () => {
  it('a deck spec has slide defaults, its size from the aspect, and slide-sized type', () => {
    const { spec, errors, warnings } = parseTemplateYaml('name: t\nkind: slides\n', 't');
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(spec.kind).toBe('slides');
    expect(spec.slides).toMatchObject({ aspect: '16:9', widthPx: 960, heightPx: 540, slideNumber: true, transition: 'none' });
    near(spec.page.widthMm, 338.67);
    near(spec.page.heightMm, 190.5);
    expect(spec.sizes.body).toBe(28);
    expect(spec.sizes.h2).toBeGreaterThan(spec.sizes.body);
    expect(spec.headings.levels[0]).toMatchObject({ bold: true, beforePt: 0 });
    const four = parseTemplateYaml('kind: slides\nslides:\n  aspect: "4:3"\n  transition: fade\n  title-slide: {background: "#123456"}\n').spec;
    expect([four.slides?.widthPx, four.slides?.heightPx, four.slides?.transition, four.slides?.titleSlide.background]).toEqual([720, 540, 'fade', '#123456']);
  });

  it('reports bad slide settings, and slide settings on a document', () => {
    expect(parseTemplateYaml('kind: slides\nslides:\n  transition: spin\n').errors.join()).toMatch(/slides.transition/);
    expect(parseTemplateYaml('kind: poster\n').errors.join()).toMatch(/"kind"/);
    expect(parseTemplateYaml('kind: slides\npage:\n  paper: a4\n').warnings.join()).toMatch(/do not apply to slides/);
    expect(parseTemplateYaml('slides:\n  aspect: "4:3"\n').warnings.join()).toMatch(/only with kind: slides/);
    expect(parseTemplateYaml('name: d\n').spec).toMatchObject({ kind: 'document', slides: null });
  });

  it('generates a Reveal.js theme and format from the spec', () => {
    const { spec } = parseTemplateYaml('name: deck\nkind: slides\nslides:\n  footer: Hello\n  title-slide: {background: "#1F3A5F", color: "#FFFFFF"}\nsizes: {body: 26, h2: 38}\ncolors: {heading: "#1F3A5F"}\n');
    const ext = YAML.parse(extensionYml(spec, 'h')) as { contributes: { formats: Record<string, Record<string, unknown>> } };
    expect(ext.contributes.formats.revealjs).toMatchObject({
      theme: ['default', 'qwrite-slides.scss'],
      width: 960,
      height: 540,
      'slide-number': true,
      footer: 'Hello',
      'title-slide-attributes': { 'data-background-color': '#1F3A5F' },
    });
    const scss = revealScss(spec);
    expect(scss).toContain('/*-- scss:defaults --*/');
    expect(scss).toContain('$presentation-font-size-root: 26px;');
    expect(scss).toContain('.reveal h2 { font-size: 38px;');
    expect(scss).toContain('$presentation-heading-color: #1F3A5F;');
    expect(scss).toMatch(/#title-slide[^{]*\{ color: #FFFFFF; \}/);
    expect(scss).toContain('.reveal:has(.slides section.present:is(#title-slide, .qw-cover-slide, .title-slide)) .footer');
  });

  it("renames slide formats with the template, and exports a deck's HTML as its slides", () => {
    expect(formatWithTemplate({ 'talk-revealjs': 'default' }, 'qwrite')).toEqual({ 'qwrite-revealjs': 'default' });
    expect(formatWithTemplate({ revealjs: { incremental: true }, pptx: 'default' }, 'talk')).toEqual({ 'talk-revealjs': { incremental: true }, 'talk-pptx': 'default' });
    expect(exportFormatKey({ format: { 'qwrite-revealjs': 'default' } }, 'html')).toBe('qwrite-revealjs');
    expect(exportFormatKey({ format: { 'qwrite-html': 'default', 'qwrite-revealjs': 'default' } }, 'html')).toBe('qwrite-html');
    expect(exportFormatKey({ format: { revealjs: 'default' } }, 'html')).toBe('revealjs');
  });

  it("draws a deck's title slide for its card", () => {
    const { spec } = parseTemplateYaml('kind: slides\nslides:\n  title-slide: {background: "#1F3A5F", color: "#FFFFFF"}\n');
    const typ = titleSlideTyp(spec, { title: 'A #1 talk', subtitle: 'Sub', author: [{ name: 'Ann' }], date: 'June 2026' });
    expect(typ).toContain('#set page(width: 960pt, height: 540pt');
    expect(typ).toContain('fill: rgb("#1F3A5F")');
    expect(typ).toContain(String.raw`[A \#1 talk]`);
    expect(typ).toContain('Ann · June 2026');
  });

  it("draws a deck's cover block, when it has one, for its card", () => {
    const { spec } = parseTemplateYaml('kind: slides\n');
    const body = '\n::: {.cover}\n[{{< meta title >}}]{.cover-title}\n\nFor the **board**\n\n[{{< meta author >}}]{.cover-note}\n:::\n\n# Next\n';
    const typ = titleSlideTyp(spec, { title: 'Talk', subtitle: 'Not on the cover', author: [{ name: 'Ann' }], date: 'June 2026' }, body);
    expect(typ).toContain('[Talk]');
    expect(typ).toContain('[For the board]');
    expect(typ).toContain('[Ann]');
    expect(typ).not.toContain('Not on the cover');
    expect(typ).not.toContain('June 2026');
  });

  it("a new document from the talk template is a deck on the document's own styles", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-deck-'));
    try {
      await newDocumentFromTemplate(path.join(dir, 'talk.qmd'), 'talk', BUNDLED_DIR, fakeBase());
      const text = await fs.readFile(path.join(dir, 'talk.qmd'), 'utf8');
      expect(text).toMatch(/qwrite-revealjs: default/);
      expect(text).not.toMatch(/talk-revealjs/);
      const ext = await fs.readFile(path.join(dir, '_extensions', 'qwrite', '_extension.yml'), 'utf8');
      expect(ext).toContain('revealjs:');
    } finally {
      await rmDir(dir);
    }
  });

  it('a new document from the blank slides template is a blank Reveal.js deck', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-blank-deck-'));
    try {
      await newDocumentFromTemplate(path.join(dir, 'deck.qmd'), 'slides', BUNDLED_DIR, fakeBase());
      const text = await fs.readFile(path.join(dir, 'deck.qmd'), 'utf8');
      expect(text).toMatch(/qwrite-revealjs: default/);
      expect(text).not.toMatch(/qwrite-docx/);
      const body = text.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
      expect(body.trim()).toBe('');
    } finally {
      await rmDir(dir);
    }
  });
});

describe('a deck cover block', () => {
  it('runs the cover filter after Quarto for Reveal.js and PowerPoint, and styles .qw-cover', () => {
    const { spec } = parseTemplateYaml('kind: slides\n', 'deck');
    expect(revealFormat(spec).filters).toContainEqual({ path: 'qwrite-cover.lua', at: 'post-quarto' });
    const formats = (YAML.parse(extensionYml(spec, 'h')) as { contributes: { formats: Record<string, { filters?: unknown[] }> } }).contributes.formats;
    expect(spec.kind).toBe('slides');
    expect(formats.pptx.filters).toContainEqual({ path: 'qwrite-cover.lua', at: 'post-quarto' });
    const css = revealScss(spec);
    expect(css).toContain('.reveal .qw-cover-slide > :is(h1, h2, h3):empty { display: none; }');
    expect(css).toContain('.reveal .qw-cover .cover-title');
    expect(css).toContain('justify-content: center;');
    const topCss = revealScss(parseTemplateYaml('name: t\nkind: slides\nslides: {section-align: top}\n').spec);
    expect(topCss).toContain('justify-content: flex-start;');
    const botCss = revealScss(parseTemplateYaml('name: t\nkind: slides\nslides: {section-align: bottom}\n').spec);
    expect(botCss).toContain('justify-content: flex-end;');
  });
});
