import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { DocService } from '../src/doc.js';
import { ExportService } from '../src/export.js';
import { ReviewService } from '../src/review.js';
import { makeRepo, rmDir } from './helpers.js';

const FIXTURES = path.resolve(import.meta.dirname, '../../../fixtures');
const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function setup(doc: string, extra: string[] = []) {
  const r = await makeRepo({ doc, bib: null });
  dirs.push(r.dir);
  for (const f of ['refs.bib', '_snippet.qmd', ...extra]) {
    await fs.cp(path.join(FIXTURES, f), path.join(r.dir, f), { recursive: true }).catch(() => {});
  }
  const svc = await DocService.open(r.docPath, { watch: false });
  open.push(svc);
  const review = new ReviewService(svc);
  return { ...r, svc, review, exp: new ExportService(svc, review) };
}

const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

describe('export', () => {
  it('adds number-sections to the export copy only, and notes it', async () => {
    const { svc, exp } = await setup('---\ntitle: x\n---\n\n# A {#sec-a}\n\nSee @sec-a.\n');
    const meta = await svc.getMeta();
    const r = exp.adjustForExport(await svc.currentText(), meta, 'typst');
    expect(r.source).toContain('number-sections: true');
    expect(r.notes.length).toBe(1);
    const own = exp.adjustForExport('---\nformat:\n  typst:\n    number-sections: false\n---\n\nSee @sec-a.\n', { format: { typst: { 'number-sections': false } } }, 'typst');
    expect(own.source).not.toContain('number-sections: true');
  });

  it('exports report-basic to pdf, docx and html, leaving no temp files and no change to the document', async () => {
    const text = await fs.readFile(path.join(FIXTURES, 'report-basic.qmd'), 'utf8');
    const { svc, exp, dir, docPath } = await setup(text, ['figures']);
    const before = await fs.readFile(docPath);
    // concurrent requests are queued, not interleaved
    const results = await Promise.all((['pdf', 'docx', 'html'] as const).map((format) => exp.export({ format })));
    for (const r of results) expect(r.ok, r.log.slice(-1500)).toBe(true);
    expect(results[0].log).toContain('number-sections');
    expect(Buffer.compare(await fs.readFile(docPath), before)).toBe(0);
    const left = (await fs.readdir(dir)).filter((f) => f.includes('qwrite-export') || f.includes('qwrite-check'));
    expect(left).toEqual([]);
    void svc;
  }, 300_000);

  it('cleans up after a failed render', async () => {
    const { exp, dir } = await setup('---\ntitle: x\n---\n\n```{python}\n1/0\n```\n\n::: {.bad\n');
    const r = await exp.export({ format: 'html' }).catch((e) => ({ ok: false, log: String(e) }));
    void r;
    expect((await fs.readdir(dir)).filter((f) => f.includes('qwrite-export'))).toEqual([]);
  }, 120_000);

  it('emits tracked changes after and inside divs in docx', async () => {
    const doc =
      '---\ntitle: T\n---\n\nIntro paragraph here.\n\n::: {.callout-note}\nInside the callout text.\n:::\n\nAfter the div paragraph.\n\n::: {.callout-tip}\nAnother callout.\n:::\n\nFinal words.\n';
    const { svc, exp, dir } = await setup(doc);
    await svc.applyText(
      (t) => t.replace('After the div paragraph', 'After the big div paragraph').replace('Inside the callout text', 'Inside the nice callout text').replace('Final words', 'Final remarks'),
      { actor: svc.aiActor(), message: 'edits', source: 'mcp' },
    );
    const r = await exp.export({ format: 'docx', trackChanges: true });
    expect(r.ok, r.log).toBe(true);
    const out = path.join(dir, 'x');
        const t = spawnSync('powershell', ['-NoProfile', '-Command', 'Copy-Item -LiteralPath ' + JSON.stringify(r.outputPath!) + ' -Destination x.zip; Expand-Archive -LiteralPath x.zip -DestinationPath x -Force'], { cwd: dir, encoding: 'utf8' });
    expect(t.status, String(t.stderr)).toBe(0);
    const xml = await fs.readFile(path.join(out, 'word', 'document.xml'), 'utf8');
    expect(count(xml, /<w:ins /g)).toBeGreaterThanOrEqual(3);
    expect(count(xml, /<w:del /g)).toBeGreaterThanOrEqual(1);
    void os;
  }, 180_000);
});
