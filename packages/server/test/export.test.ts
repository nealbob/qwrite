import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { DocService } from '../src/doc.js';
import { ExportService } from '../src/export.js';
import { ReviewService } from '../src/review.js';
import { makeRepo, rmDir } from './helpers.js';
import YAML from 'yaml';
import { usesColumns } from '../src/columns.js';
import { alignParagraphsXml, usesAlignDivs, usesRightSpans } from '../src/rightAlign.js';
import { appendFilter, crc32, readZip, shrinkDocxTableNoteStyle, shrinkTableNoteStyleXml, usesTableNote, writeZip } from '../src/tableNote.js';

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

  it('adds the table-note filter after the user\'s own filters, only when a .table-note div is present', async () => {
    const { exp } = await setup('---\ntitle: x\n---\n\nText.\n');
    const doc = '---\ntitle: x\nfilters:\n  - mine.lua\n  - other.lua\n---\n\n| a |\n|---|\n| 1 |\n\n::: {.table-note}\nNote: n.\n:::\n';
    const r = exp.adjustForExport(doc, { title: 'x', filters: ['mine.lua', 'other.lua'] }, 'docx', '.x.qwrite-export-table-note.lua');
    expect(r.tableNote).toBe(true);
    const y = YAML.parse(r.source.split('---\n')[1]);
    expect(y.filters).toEqual(['mine.lua', 'other.lua', '.x.qwrite-export-table-note.lua']);
    expect(y.title).toBe('x');
    expect(r.source.endsWith('::: {.table-note}\nNote: n.\n:::\n')).toBe(true);
    // a single string filter, and no front matter at all
    expect(YAML.parse(appendFilter('---\nfilters: one.lua\n---\n\nx\n', 'f.lua').split('---\n')[1]).filters).toEqual(['one.lua', 'f.lua']);
    expect(YAML.parse(appendFilter('::: {.table-note}\nx\n:::\n', 'f.lua').split('---\n')[1]).filters).toEqual(['f.lua']);
    // no table note: untouched
    const none = exp.adjustForExport('---\nfilters: [a.lua]\n---\n\n::: {.note}\nx\n:::\n', {}, 'html', 'f.lua');
    expect(none.tableNote).toBe(false);
    expect(none.source).not.toContain('f.lua');
    expect(usesTableNote('::: {#n .table-note}\nx\n:::\n')).toBe(true);
    expect(usesTableNote('Text about .table-note here.\n')).toBe(false);
  });

  it('adds the table-header filter to Word and PDF exports of documents with tables, not HTML', async () => {
    const { exp } = await setup('---\ntitle: x\n---\n\nText.\n');
    const doc = '| a |\n|---|\n| 1 |\n';
    for (const f of ['docx', 'typst', 'pdf']) expect(exp.adjustForExport(doc, {}, f, undefined, undefined, 'h.lua').tableHeader).toBe(true);
    expect(exp.adjustForExport(doc, {}, 'html', undefined, undefined, 'h.lua').tableHeader).toBe(false);
    expect(exp.adjustForExport('No tables.\n', {}, 'docx', undefined, undefined, 'h.lua').tableHeader).toBe(false);
    expect(YAML.parse(exp.adjustForExport(doc, {}, 'docx', undefined, undefined, 'h.lua').source.split('---\n')[1]).filters).toEqual(['h.lua']);
  });

  it('adds the columns filter for non-HTML exports of documents with .columns divs', async () => {
    const { exp } = await setup('---\ntitle: x\n---\n\nText.\n');
    const doc = ':::: {.columns}\n::: {.column width="40%"}\nA\n:::\n::: {.column width="60%"}\nB\n:::\n::::\n';
    const adj = (d: string, f: string) => exp.adjustForExport(d, {}, f, undefined, undefined, undefined, undefined, 'c.lua');
    for (const f of ['docx', 'typst']) expect(adj(doc, f).columns).toBe(true);
    expect(adj(doc, 'html').columns).toBe(false);
    expect(adj(doc, 'revealjs').columns).toBe(false);
    expect(YAML.parse(adj(doc, 'docx').source.split('---\n')[1]).filters).toEqual(['c.lua']);
    expect(adj('Plain.\n', 'docx').columns).toBe(false);
    expect(usesColumns('::: {.columns}\n')).toBe(true);
    expect(usesColumns(':::: {#x .columns}\n')).toBe(true);
    expect(usesColumns('::: columns\n')).toBe(true);
    expect(usesColumns('::: {.column width="40%"}\n')).toBe(false);
    expect(usesColumns('the .columns class\n')).toBe(false);
  });

  it('adds the right-align filter only when the text has a .right span', async () => {
    const { exp } = await setup('---\ntitle: x\n---\n\nText.\n');
    const doc = '### Senior Economist [2015 – present]{.right}\n';
    for (const f of ['docx', 'typst', 'html']) expect(exp.adjustForExport(doc, {}, f, undefined, undefined, undefined, 'r.lua').right).toBe(true);
    expect(YAML.parse(exp.adjustForExport(doc, {}, 'docx', undefined, undefined, undefined, 'r.lua').source.split('---\n')[1]).filters).toEqual(['r.lua']);
    expect(exp.adjustForExport('Text [x]{.rightmost} and .right here.\n', {}, 'docx', undefined, undefined, undefined, 'r.lua').right).toBe(false);
    expect(usesRightSpans('[2015]{#d .right}')).toBe(true);
    expect(usesRightSpans('[2015]{.x .right .y}')).toBe(true);
  });

  it('puts [text]{.right} at the right margin in docx, typst (pdf) and html', async () => {
    // "(2004)" right after the Typst #h(1fr) must stay text, not become call arguments.
    const doc = '---\ntitle: T\n---\n\n### Senior Economist [2015 – present]{.right}\n\nGraduate [(2004 – 2005)]{.right}\n';
    const { exp } = await setup(doc);
    const docx = await exp.export({ format: 'docx' });
    expect(docx.ok, docx.log).toBe(true);
    const body = readZip(await fs.readFile(docx.outputPath!)).find((e) => e.name === 'word/document.xml')!.data().toString('utf8');
    expect(body).toMatch(/Senior Economist[\s\S]*?<w:tab\/>[\s\S]*?2015 – present/);
    const html = await exp.export({ format: 'html' });
    expect(html.ok, html.log).toBe(true);
    expect(await fs.readFile(html.outputPath!, 'utf8')).toContain('<span class="right" style="float: right;">2015 – present</span>');
    const pdf = await exp.export({ format: 'pdf' });
    expect(pdf.ok, pdf.log).toBe(true);
  }, 300_000);

  it('adds the alignment filter for ::: {.center} and ::: {.right} divs', async () => {
    const { exp } = await setup('---\ntitle: x\n---\n\nText.\n');
    for (const fence of ['::: {.center}', ':::{.right}', '::: {#x .center .y}', '::: center', ':::: {.right} ::::'])
      expect(usesAlignDivs(`Before.\n\n${fence}\nText.\n:::\n`), fence).toBe(true);
    for (const fence of ['::: {.centered}', '::: {.callout-note}', 'Text {.center}'])
      expect(usesAlignDivs(`${fence}\nText.\n:::\n`), fence).toBe(false);
    expect(exp.adjustForExport('::: {.center}\nHi.\n:::\n', {}, 'docx', undefined, undefined, undefined, 'r.lua').right).toBe(true);
  });

  it('sets Word paragraph alignment from the filter bookmarks, in pPr order', () => {
    const mark = (a: string, id = 1) => `<w:bookmarkStart w:id="${id}" w:name="_qwalign_${a}"/><w:bookmarkEnd w:id="${id}"/>`;
    const xml =
      `<w:body><w:p><w:pPr><w:pStyle w:val="Heading2" /><w:jc w:val="left" /><w:rPr><w:b /></w:rPr></w:pPr>${mark('center')}<w:r><w:t>H</w:t></w:r></w:p>` +
      `<w:p>${mark('right', 2)}<w:r><w:t>P</w:t></w:r></w:p><w:p><w:r><w:t>Plain</w:t></w:r></w:p></w:body>`;
    const out = alignParagraphsXml(xml)!;
    expect(out).toBe(
      '<w:body><w:p><w:pPr><w:pStyle w:val="Heading2" /><w:jc w:val="center" /><w:rPr><w:b /></w:rPr></w:pPr><w:r><w:t>H</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:jc w:val="right" /></w:pPr><w:r><w:t>P</w:t></w:r></w:p><w:p><w:r><w:t>Plain</w:t></w:r></w:p></w:body>',
    );
    expect(alignParagraphsXml('<w:p><w:r><w:t>x</w:t></w:r></w:p>')).toBeNull();
  });

  it('aligns ::: {.center} / {.right} paragraphs in docx, typst (pdf) and html', async () => {
    const doc = '---\ntitle: T\n---\n\n::: {.center}\n## Centred heading\n\nCentred text.\n:::\n\n::: {.right}\nRight text.\n:::\n\nLeft text.\n';
    const { exp } = await setup(doc);
    const docx = await exp.export({ format: 'docx' });
    expect(docx.ok, docx.log).toBe(true);
    const body = readZip(await fs.readFile(docx.outputPath!)).find((e) => e.name === 'word/document.xml')!.data().toString('utf8');
    expect(body).not.toContain('_qwalign_');
    const para = (text: string) => new RegExp(`<w:p>(?:(?!</w:p>)[\\s\\S])*${text}`).exec(body)?.[0] ?? '';
    expect(para('Centred heading')).toContain('<w:jc w:val="center" />');
    expect(para('Centred text')).toContain('<w:jc w:val="center" />');
    expect(para('Right text')).toContain('<w:jc w:val="right" />');
    expect(para('Left text')).not.toContain('<w:jc');
    const html = await exp.export({ format: 'html' });
    expect(html.ok, html.log).toBe(true);
    const page = await fs.readFile(html.outputPath!, 'utf8');
    // A div that starts with a heading becomes Pandoc's <section>; the alignment goes with it.
    expect(page).toMatch(/<section [^>]*class="level2 center" style="text-align: center;">/);
    expect(page).toMatch(/<div class="right" style="text-align: right;">/);
    const pdf = await exp.export({ format: 'pdf' });
    expect(pdf.ok, pdf.log).toBe(true);
  }, 300_000);

  it('makes a pandoc-created Table Note style small, leaving a user-defined one alone', () => {
    const styles = (tn: string) =>
      '<w:styles><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22" /></w:rPr></w:rPrDefault></w:docDefaults>' +
      '<w:style w:default="1" w:styleId="Normal" w:type="paragraph"><w:name w:val="Normal" /></w:style>' +
      tn +
      '</w:styles>';
    const made = '<w:style w:type="paragraph" w:customStyle="1" w:styleId="TableNote"><w:name w:val="Table Note" /><w:basedOn w:val="BodyText" /><w:qFormat /></w:style>';
    const out = shrinkTableNoteStyleXml(styles(made))!;
    expect(out).toContain('<w:qFormat /><w:pPr><w:spacing w:before="0"');
    expect(out).toContain('<w:sz w:val="19" />'); // 0.85 x 11 pt
    const own = '<w:style w:type="paragraph" w:styleId="TableNote"><w:name w:val="Table Note" /><w:rPr><w:i /></w:rPr></w:style>';
    expect(shrinkTableNoteStyleXml(styles(own))).toBeNull();
    expect(shrinkTableNoteStyleXml(styles(''))).toBeNull();
    // zip round trip: the rewritten entry is readable, the others are byte-identical
    const entries = [
      { name: 'a.txt', data: Buffer.from('hello hello hello') },
      { name: 'word/styles.xml', data: Buffer.from(styles(made)) },
    ];
    const zip = writeZip(
      entries.map((e) => {
        const z = { name: e.name, nameRaw: Buffer.from(e.name), method: 0, time: 0, date: 0, crc: crc32(e.data), usize: e.data.length, compressed: e.data, extAttr: 0, verMade: 20 } as any;
        return z;
      }),
    );
    const next = shrinkDocxTableNoteStyle(zip)!;
    const back = readZip(next);
    expect(back.map((e) => e.name)).toEqual(['a.txt', 'word/styles.xml']);
    expect(back[0].data().toString()).toBe('hello hello hello');
    expect(back[1].data().toString()).toContain('w:sz w:val="19"');
    expect(back[1].crc).toBe(crc32(back[1].data()));
  });

  it('renders .table-note divs small in docx, html and typst (pdf), keeping the user\'s filters', async () => {
    const doc =
      '---\ntitle: T\nfilters:\n  - mine.lua\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n: Caption {#tbl-x}\n\n::: {.table-note}\n*Note:* small text.\n:::\n\nAfter.\n';
    const { exp, dir } = await setup(doc);
    await fs.writeFile(path.join(dir, 'mine.lua'), "function Str(s) if s.text == 'After.' then return pandoc.Str('AfterMine.') end end\n");
    const docx = await exp.export({ format: 'docx' });
    expect(docx.ok, docx.log).toBe(true);
    const zip = readZip(await fs.readFile(docx.outputPath!));
    const styles = zip.find((e) => e.name === 'word/styles.xml')!.data().toString('utf8');
    expect(/w:styleId="TableNote"[\s\S]*?<w:sz w:val="\d+"/.test(styles)).toBe(true);
    const body = zip.find((e) => e.name === 'word/document.xml')!.data().toString('utf8');
    expect(body).toContain('w:val="TableNote"');
    expect(body).toContain('AfterMine.');
    const html = await exp.export({ format: 'html' });
    expect(html.ok, html.log).toBe(true);
    const h = await fs.readFile(html.outputPath!, 'utf8');
    expect(h).toContain('.table-note{font-size:.85em');
    expect(h).toContain('class="table-note"');
    const pdf = await exp.export({ format: 'pdf' }); // typst: the raw #block wrapper must compile
    expect(pdf.ok, pdf.log).toBe(true);
    expect((await fs.readdir(dir)).filter((f) => f.includes('qwrite-export'))).toEqual([]);
  }, 300_000);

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
