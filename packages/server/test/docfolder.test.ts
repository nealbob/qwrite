import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { ensureRepository, filesNamedBy, gatherDocument, placeNewDocument, replaceLink } from '../src/docfolder.js';
import { SPEC_FILE } from '../src/template.js';
import { git, rmDir, tmpDir } from './helpers.js';

let dir: string;
beforeEach(async () => {
  dir = await tmpDir();
  await fs.writeFile(path.join(dir, 'other.qmd'), 'x\n');
});
afterEach(() => rmDir(dir));

describe('where a new document goes', () => {
  it('a folder of its own, named after it', () => {
    expect(placeNewDocument(path.join(dir, 'Crop report'))).toEqual({ path: path.join(dir, 'Crop report', 'Crop report.qmd'), folder: path.join(dir, 'Crop report') });
    expect(placeNewDocument(path.join(dir, 'notes.md')).path).toBe(path.join(dir, 'notes', 'notes.md'));
    expect(placeNewDocument(path.join(dir, 'Report v1.2')).path).toBe(path.join(dir, 'Report v1.2', 'Report v1.2.qmd'));
  });

  it('an empty folder is used; a Quarto project or a document folder only gets the file', async () => {
    const at = async (name: string, ...files: string[]) => {
      const d = path.join(dir, name);
      await fs.mkdir(d, { recursive: true });
      for (const f of files) {
        await fs.mkdir(path.dirname(path.join(d, f)), { recursive: true });
        await fs.writeFile(path.join(d, f), '');
      }
      return d;
    };
    const empty = await at('empty');
    expect(placeNewDocument(path.join(empty, 'a.qmd'))).toEqual({ path: path.join(empty, 'a.qmd'), folder: empty });
    expect(placeNewDocument(empty)).toEqual({ path: path.join(empty, 'empty.qmd'), folder: empty });
    const book = await at('book', '_quarto.yml');
    expect(placeNewDocument(path.join(book, 'a'))).toEqual({ path: path.join(book, 'a.qmd'), folder: null });
    const own = await at('own', `_extensions/qwrite/${SPEC_FILE}`);
    expect(placeNewDocument(path.join(own, 'a'))).toEqual({ path: path.join(own, 'a.qmd'), folder: null });
    const full = await at('full', 'data.csv');
    expect(() => placeNewDocument(full)).toThrow(/already exists/);
    expect(() => placeNewDocument(path.join(dir, 'other'))).toThrow(/already exists/);
    expect(() => placeNewDocument(path.join(dir, 'a.docx'))).toThrow(/Only .qmd/);
    expect(() => placeNewDocument(path.join(dir, 'nope', 'a'))).toThrow(/does not exist/);
  });
});

describe('the history of a new document folder', () => {
  const top = (d: string) => fsSync.existsSync(path.join(d, '.git'));
  it('is its own, unless the repository around it has commits or a remote', async () => {
    const a = path.join(dir, 'a');
    await fs.mkdir(a);
    git(dir, 'init', '-q');
    await ensureRepository(a);
    expect(top(a)).toBe(true);
    git(dir, 'remote', 'add', 'origin', 'https://example.org/x.git');
    const b = path.join(dir, 'b');
    await fs.mkdir(b);
    await ensureRepository(b);
    expect(top(b)).toBe(false);
  });
});

describe('gathering a document that shares its folder', () => {
  it('takes its styles, pictures, references and linked files, and changes the links', async () => {
    const shared = path.join(dir, 'shared');
    const put = async (p: string, text: string) => {
      await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true });
      await fs.writeFile(path.join(dir, p), text);
    };
    await put('shared/assets/a.png', 'A');
    await put('figs/a.png', 'outside');
    await put('figs/b c.png', 'space');
    await put('shared/refs.bib', '@a{b}');
    await put('shared/_extensions/mine/qwrite-template.yml', 'title: Mine\nsizes:\n  body: 10\n');
    const text = '---\ntitle: T\nbibliography: refs.bib\nformat:\n  mine-docx: default\n---\n\n![](assets/a.png)\n\n![Cap](../figs/a.png){#fig-a}\n\n![](<../figs/b c.png>)\n\n![](gone.png)\n';
    const doc = path.join(shared, 'doc.qmd');
    await fs.writeFile(doc, text);
    const target = path.join(dir, 'Doc');
    const g = await gatherDocument(doc, text, YAML.parse(text.split('---')[1]), target, 'Doc.qmd');
    expect(g.files.sort()).toEqual(['assets/a-2.png', 'assets/a.png', 'assets/b c.png', 'refs.bib']);
    expect(g.text).toContain('![](assets/a.png)');
    expect(g.text).toContain('![Cap](assets/a-2.png){#fig-a}');
    expect(g.text).toContain('![](<assets/b c.png>)');
    expect(g.text).toContain('qwrite-docx: default');
    expect(await fs.readFile(path.join(target, 'assets', 'a-2.png'), 'utf8')).toBe('outside');
    const spec = YAML.parse(await fs.readFile(path.join(target, '_extensions', 'qwrite', SPEC_FILE), 'utf8'));
    expect(spec).toMatchObject({ name: 'qwrite', title: 'Mine', sizes: { body: 10 } });
    expect(YAML.parse(await fs.readFile(path.join(target, '_extensions', 'qwrite', 'original.yml'), 'utf8')).name).toBe('mine');
    expect(await fs.readFile(doc, 'utf8')).toBe(text);
  });

  it('finds files named in the text and front matter, not URLs', () => {
    expect(filesNamedBy('![](a.png) [d](data/x.csv) [w](https://x.org/a.html) {{< include part.qmd >}}', { csl: 'apa.csl', bibliography: ['r.bib'], title: 'On 3.5' }).sort()).toEqual(['a.png', 'apa.csl', 'data/x.csv', 'part.qmd', 'r.bib']);
    expect(replaceLink('---\nbibliography: r.bib\n---\n[a](r.bib) xr.bib', 'r.bib', 'assets/r.bib')).toBe('---\nbibliography: assets/r.bib\n---\n[a](assets/r.bib) xr.bib');
  });
});
