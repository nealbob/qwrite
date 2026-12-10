import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { coverWithAttrs, defaultCover, defaultTemplateSpec, normalizeTemplateSpec } from '@qwrite/core';
import { headingsOnly, referencedFiles, saveDocumentAsTemplate, settingsFromMeta, stripCoverAttrs } from '../src/saveTemplate.js';
import { listTemplates, newDocumentFromTemplate, SPEC_FILE, STARTER_FILE } from '../src/template.js';
import { writeZip, zipEntry } from '../src/tableNote.js';
import { BUNDLED_DIR, rmDir } from './helpers.js';

const fakeBase = () =>
  writeZip([
    zipEntry('[Content_Types].xml', Buffer.from('<Types></Types>')),
    zipEntry('word/document.xml', Buffer.from('<w:document xmlns:w="w"><w:body><w:sectPr /></w:body></w:document>')),
    zipEntry('word/styles.xml', Buffer.from('<w:styles><w:docDefaults /></w:styles>')),
    zipEntry('word/_rels/document.xml.rels', Buffer.from('<Relationships></Relationships>')),
  ]);

describe('cover overrides (core)', () => {
  const base = defaultCover(defaultTemplateSpec());
  it('applies valid attributes and reports bad ones', () => {
    const r = coverWithAttrs(base, { image: 'full-bleed', background: '7a1f1f', color: '#fff', align: 'center', top: '8cm', 'title-size': '40', 'note-size': '9pt', id: 'x' });
    expect(r.overridden).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.cover).toMatchObject({ image: 'full-bleed', background: '#7A1F1F', color: '#FFFFFF', align: 'center', topPt: 226.77, sizes: { title: 40, note: 9 } });
    const bad = coverWithAttrs(base, { image: 'tiled', top: '8', align: 'middle', background: 'red' });
    expect(bad.errors).toHaveLength(4);
    expect(bad.cover).toEqual(base);
    expect(coverWithAttrs(base, { background: 'none' }).cover.background).toBeNull();
    expect(coverWithAttrs(base, {}).overridden).toBe(false);
  });
});

describe('save as template: the parts', () => {
  it('reads page and font settings from the front matter, top level or under the template formats', () => {
    const meta = { mainfont: 'Georgia', format: { 'report-typst': { fontsize: '12pt', margin: { x: '2cm', y: '3cm' } }, 'other-docx': { mainfont: 'Arial' } }, papersize: 'us-letter', linestretch: 1.4, 'number-sections': false };
    const r = settingsFromMeta(meta, 'report');
    expect(r.patch).toEqual({ page: { paper: 'letter', margins: { x: '2cm', y: '3cm' } }, fonts: { body: 'Georgia' }, sizes: { body: 12 }, spacing: { line: 1.4 }, headings: { numbered: false } });
    expect(r.keys.sort()).toEqual(['fontsize', 'linestretch', 'mainfont', 'margin', 'number-sections', 'papersize']);
  });

  it('takes the cover settings off the cover fence, keeping its id and classes', () => {
    expect(stripCoverAttrs('x\n\n::: {#c .cover background="#7A1F1F" image=full-width data-x="1"}\nT\n:::\n')).toBe('x\n\n::: {#c .cover data-x="1"}\nT\n:::\n');
    expect(stripCoverAttrs('::: {.note background="red"}\n:::\n')).toBe('::: {.note background="red"}\n:::\n');
  });

  it('keeps only the structure when asked', () => {
    const body = '::: {.cover}\n[T]{.cover-title}\n:::\n\nIntro text.\n\n# One\n\nText one.\n\n- a\n- b\n\n{{< pagebreak >}}\n\n## Two\n\nText two.\n\n::: {.callout-note}\nNote\n:::\n\n::: {#refs}\n:::\n';
    expect(headingsOnly(body)).toBe(
      '::: {.cover}\n[T]{.cover-title}\n:::\n\n# One\n\nWrite this section here.\n\n{{< pagebreak >}}\n\n## Two\n\nWrite this section here.\n\n::: {#refs}\n:::\n',
    );
  });

  it('finds the files a document refers to', () => {
    const md = '![A](assets/a.png) and ![B](<pics/b c.jpg> "t") and ![W](https://x.org/w.png)';
    expect(referencedFiles(md, { bibliography: ['refs.bib', 'more.bib'], csl: 'style.csl' }).sort()).toEqual(['assets/a.png', 'more.bib', 'pics/b c.jpg', 'refs.bib', 'style.csl'].sort());
  });
});

describe('save as template', () => {
  const tmp = fsSync.mkdtempSync(path.join(os.tmpdir(), 'qw-saveas-'));
  const lib = path.join(tmp, 'library');
  const docDir = path.join(tmp, 'work');
  afterAll(() => rmDir(tmp));

  it('makes a template in My templates from a document, which new documents then start from', async () => {
    fsSync.mkdirSync(path.join(docDir, 'pics'), { recursive: true });
    fsSync.writeFileSync(path.join(docDir, '.git'), '');
    await newDocumentFromTemplate(path.join(docDir, 'annual.qmd'), 'report', BUNDLED_DIR, fakeBase(), lib);
    fsSync.writeFileSync(path.join(docDir, 'pics', 'map.png'), 'PNG');
    fsSync.writeFileSync(path.join(docDir, 'refs.bib'), '@misc{a, title={A}}');
    let text = await fs.readFile(path.join(docDir, 'annual.qmd'), 'utf8');
    text = text
      .replace('format:\n  qwrite-docx: default', 'mainfont: Palatino Linotype\nbibliography: refs.bib\nformat:\n  qwrite-docx: default')
      .replace('::: {.cover}', '::: {.cover background="#7A1F1F" title-size="40"}')
      .replace('# Summary', '# Summary\n\n![Map](pics/map.png)\n\nA {>>comment<<}word.');
    const meta = YAML.parse(text.split('---')[1]);
    const r = await saveDocumentAsTemplate({ docPath: path.join(docDir, 'annual.qmd'), text, meta, req: { name: 'annual', title: 'Annual report', description: 'Ours.', keepText: true }, libDir: lib, bundledDir: BUNDLED_DIR });
    expect(r.assets.sort()).toEqual(['assets/cover_alt.jpg', 'assets/map.png', 'assets/refs.bib']);

    const specText = await fs.readFile(path.join(lib, 'annual', SPEC_FILE), 'utf8');
    // The report's comment on its background described the old value; others stay.
    expect(specText).toMatch(/^ {2}background: "#7A1F1F"$/m);
    expect(specText).toMatch(/^ {2}image: full-bleed +# the picture fills the page behind the text$/m);
    const spec = normalizeTemplateSpec(YAML.parse(specText), 'annual');
    expect(spec.errors).toEqual([]);
    expect(spec.spec).toMatchObject({ name: 'annual', title: 'Annual report', description: 'Ours.', fonts: { body: 'Palatino Linotype' } });
    // The report's cover, with the document's settings folded in.
    expect(spec.spec.cover).toMatchObject({ image: 'full-bleed', background: '#7A1F1F', color: '#FFFFFF', sizes: { title: 40 } });

    const starter = await fs.readFile(path.join(lib, 'annual', STARTER_FILE), 'utf8');
    expect(starter).toContain('annual-docx: default');
    expect(starter).not.toContain('qwrite-docx');
    expect(starter).not.toContain('mainfont');
    expect(starter).toContain('bibliography: assets/refs.bib');
    expect(starter).toContain('![Map](assets/map.png)');
    expect(starter).toContain('::: {.cover}');
    expect(starter).not.toContain('{>>');

    // Offered in any folder, and a new document starts from it.
    const list = await listTemplates(path.join(tmp, 'elsewhere'), BUNDLED_DIR, lib);
    expect(list.find((t) => t.name === 'annual')).toMatchObject({ source: 'library', starter: true, title: 'Annual report' });
    const other = path.join(tmp, 'elsewhere');
    fsSync.mkdirSync(other);
    fsSync.writeFileSync(path.join(other, '.git'), '');
    const made = await newDocumentFromTemplate(path.join(other, 'next.qmd'), 'annual', BUNDLED_DIR, fakeBase(), lib);
    expect(made.copiedAssets.sort()).toEqual([path.join('assets', 'cover_alt.jpg'), path.join('assets', 'map.png'), path.join('assets', 'refs.bib')].sort());
    expect(fsSync.existsSync(path.join(other, '_extensions', 'qwrite', 'qwrite-cover.lua'))).toBe(true);

    // The source document did not change.
    expect(await fs.readFile(path.join(docDir, 'annual.qmd'), 'utf8')).toContain('qwrite-docx');
  });

  it('refuses a name in use unless replacing, and never a bundled name', async () => {
    const text = '---\nformat: docx\n---\n\n# A\n\nText.\n';
    const go = (name: string, replace = false, keepText = true) =>
      saveDocumentAsTemplate({ docPath: path.join(docDir, 'x.qmd'), text, meta: { format: 'docx' }, req: { name, title: name, keepText, replace }, libDir: lib, bundledDir: BUNDLED_DIR });
    await expect(go('annual')).rejects.toThrow(/already has/);
    await expect(go('report')).rejects.toThrow(/bundled/);
    await expect(go('a b')).rejects.toThrow(/cannot be a template name/);
    const r = await go('annual', true, false);
    expect(r.name).toBe('annual');
    const starter = await fs.readFile(path.join(lib, 'annual', STARTER_FILE), 'utf8');
    expect(starter).toContain('# A\n\nWrite this section here.');
    // A document with one format keeps it as a plain name, renamed.
    expect(YAML.parse(starter.split('---')[1]).format).toBe('annual-docx');
    // A document on no qwrite template: the default look.
    expect(normalizeTemplateSpec(YAML.parse(await fs.readFile(path.join(lib, 'annual', SPEC_FILE), 'utf8'))).errors).toEqual([]);
  });
});
