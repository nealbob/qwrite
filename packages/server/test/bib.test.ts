import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BibService, scanBibtex } from '../src/bib.js';
import { PandocService } from '../src/pandoc.js';
import { BIB, makeRepo, rmDir } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function setup(meta: Record<string, unknown> = { bibliography: 'refs.bib' }, bib: string | null = BIB) {
  const { dir } = await makeRepo({ bib, init: false });
  dirs.push(dir);
  const patches: Record<string, unknown>[] = [];
  const events: number[] = [];
  const svc = new BibService(
    {
      docDir: dir,
      getMeta: async () => meta,
      setFrontMatter: async (set) => {
        patches.push(set);
        Object.assign(meta, set);
      },
      onBibChanged: () => events.push(1),
    },
    new PandocService(),
  );
  return { dir, svc, patches, events, meta };
}

describe('scanBibtex', () => {
  it('finds entries with nested braces and skips comments', () => {
    const spans = scanBibtex(BIB + '\n@comment{ignored}\n@string{x = "y"}\n');
    expect(spans.map((s) => s.key)).toEqual(['smith2020', 'doe2019']);
    expect(BIB.slice(spans[1].start, spans[1].end)).toContain('Braces {Everywhere}');
  });
});

describe('bibliography', () => {
  it('lists entries via pandoc csljson', async () => {
    const { svc } = await setup();
    const { files, entries } = await svc.list();
    expect(files).toHaveLength(1);
    expect(entries.map((e) => e.id)).toEqual(['smith2020', 'doe2019']);
    expect(String(entries[0].title)).toMatch(/study of things/i);
  });

  it('adds, updates and deletes by text manipulation, preserving the rest', async () => {
    const { dir, svc, events } = await setup();
    const file = path.join(dir, 'refs.bib');
    const entries = await svc.add('@misc{new2024,\n  title = {Brand New},\n  author = {Roe, Rick},\n  year = {2024}\n}');
    expect(entries.map((e) => e.id)).toContain('new2024');
    let text = await fs.readFile(file, 'utf8');
    expect(text.startsWith(BIB)).toBe(true); // everything before is verbatim
    await expect(svc.add('@misc{new2024, title={dup}}')).rejects.toThrow(/already exists/);

    await svc.update('new2024', '@misc{new2024,\n  title = {Renamed},\n  year = {2025}\n}');
    text = await fs.readFile(file, 'utf8');
    expect(text).toContain('Renamed');
    expect(text).not.toContain('Brand New');
    expect(text.startsWith(BIB)).toBe(true);

    await svc.remove('new2024');
    text = await fs.readFile(file, 'utf8');
    expect(text).toBe(BIB);

    await svc.remove('doe2019');
    text = await fs.readFile(file, 'utf8');
    expect(text).toContain('smith2020');
    expect(text).toContain('% a comment that must survive');
    expect(text).not.toContain('doe2019');
    expect(events.length).toBe(4);
    await expect(svc.remove('nope')).rejects.toThrow(/not found/);
  });

  it('rejects invalid bibtex', async () => {
    const { svc } = await setup();
    await expect(svc.add('not bibtex')).rejects.toThrow(/BibTeX/);
  });

  it('creates refs.bib and patches the front matter when none is set', async () => {
    const { dir, svc, patches } = await setup({}, null);
    await svc.add('@misc{a1, title={T}, year={2020}}');
    expect(patches).toEqual([{ bibliography: 'refs.bib' }]);
    expect(await fs.readFile(path.join(dir, 'refs.bib'), 'utf8')).toContain('@misc{a1');
  });

  it('renders citations with citeproc and reports missing keys', async () => {
    const { svc } = await setup();
    const r = await svc.renderCitations({ cites: ['[@smith2020]', '@doe2019', '[@ghost2000]'] });
    expect(r.rendered[0]).toMatch(/Smith/);
    expect(r.rendered[0]).toMatch(/2020/);
    expect(r.rendered[1]).toMatch(/Doe/);
    expect(r.missing).toEqual(['ghost2000']);
    expect(r.bibliographyHtml).toContain('Smith, Jane');
    const again = await svc.renderCitations({ cites: ['[@smith2020]', '@doe2019', '[@ghost2000]'] });
    expect(again).toBe(r); // cached
  });
});
