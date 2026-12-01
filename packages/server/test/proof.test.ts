import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openServices } from '../src/app.js';
import { findDocxConverter, WORD_TO_PDF_PS1 } from '../src/proof.js';
import { makeRepo, rmDir } from './helpers.js';

describe('proof pane renders', () => {
  let dir = '';
  afterAll(() => dir && rmDir(dir));

  it('renders the PDF outside the document folder, never over the user\'s own export, and serves only its own files', async () => {
    const repo = await makeRepo({ bib: null, doc: '---\ntitle: Proof test\nformat: typst\n---\n\n# One\n\nSome text.\n' });
    dir = repo.dir;
    const doc = repo.docPath;
    await fs.writeFile(path.join(dir, 'paper.pdf'), 'MY OWN EXPORT');
    const s = await openServices(doc, { watch: false });
    const r = await s.proof.render('pdf');
    expect(r.ok, r.error ?? r.log).toBe(true);
    expect(r).toMatchObject({ format: 'pdf', engine: 'typst', label: 'PDF proof (Typst, as exported)' });
    const file = s.proof.file(r.name!);
    expect(path.dirname(file)).toBe(s.proof.dir);
    expect(path.dirname(file).startsWith(dir)).toBe(false);
    expect((await fs.readFile(file)).subarray(0, 4).toString()).toBe('%PDF');
    // The user's export is untouched, and nothing is left in the document's folder.
    expect(await fs.readFile(path.join(dir, 'paper.pdf'), 'utf8')).toBe('MY OWN EXPORT');
    expect((await fs.readdir(dir)).filter((f) => /qwrite-(proof|export)/.test(f))).toEqual([]);
    // A second render replaces the first.
    const r2 = await s.proof.render('pdf');
    expect(r2.ok).toBe(true);
    expect(() => s.proof.file(r.name!)).toThrow(/replaced/);
    expect(() => s.proof.file('../paper.qmd')).toThrow(/not a proof file/);
    await expect(s.proof.render('xls' as never)).rejects.toThrow(/format must be/);
  }, 180_000);

  it('Word automation: quits only a Word it started itself, and passes by-reference arguments', () => {
    expect(WORD_TO_PDF_PS1).toContain('$before = @(Get-Process WINWORD');
    expect(WORD_TO_PDF_PS1).toContain('if ($ours) { $word.Visible = $false }');
    expect(WORD_TO_PDF_PS1).toContain('$word.Quit([ref]0)');
    expect(WORD_TO_PDF_PS1).toContain('$doc.Close([ref]0)');
    expect(WORD_TO_PDF_PS1).toContain('$doc.ExportAsFixedFormat($Out, 17)');
    expect(WORD_TO_PDF_PS1).toContain('foreach ($toc in $doc.TablesOfContents) { $null = $toc.Update() }');
  });

  it('finds a converter for Word proofs, or says there is none', async () => {
    const c = await findDocxConverter(true);
    if (c) expect(['word', 'libreoffice']).toContain(c.kind);
  }, 60_000);
});
