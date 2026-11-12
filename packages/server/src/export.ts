import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseComments,
  splitBlocks,
  stripComments,
  type ChangeSet,
  type ExportRequest,
  type ExportResponse,
} from '@qwrite/core';
import type { DocService } from './doc.js';
import type { ReviewService } from './review.js';
import { HttpError, run } from './util.js';

const PROSE_KINDS = new Set(['paragraph', 'heading', 'list', 'blockquote']);

function attr(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

function balanced(s: string): boolean {
  let d = 0;
  for (const ch of s) {
    if (ch === '[') d++;
    else if (ch === ']') {
      d--;
      if (d < 0) return false;
    }
  }
  return d === 0;
}

function esc(s: string): string {
  return s.replace(/([[\]\\])/g, '\\$1');
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/**
 * Build the markdown used for a tracked-changes Word export: pending changes inside prose become
 * `.insertion` / `.deletion` spans and comments become `.comment-start` / `.comment-end` spans.
 */
export function buildTrackedMarkdown(text: string, set: ChangeSet): string {
  const threads = parseComments(text);
  const blocks = splitBlocks(text);
  const edits: Edit[] = [];
  let nextId = 1;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  for (const c of set.changes) {
    const block = blocks.find((b) => c.curStart >= b.start && c.curStart < b.end) ?? blocks[blocks.length - 1];
    if (!block || !PROSE_KINDS.has(block.kind) || c.curEnd > block.end) continue;
    if (threads.some((t) => c.curStart < t.end && c.curEnd > t.start && !(c.curStart === c.curEnd && c.curStart === t.start))) continue;
    if (threads.some((t) => c.curStart > t.start && c.curStart < t.end)) continue;
    const texts = [c.deleted, c.inserted];
    if (texts.some((t) => /\n[ \t]*\n/.test(t) || !balanced(t) || /\{[=>]|[=<]\}/.test(t))) continue;
    if ((block.kind === 'list' || block.kind === 'blockquote') && texts.some((t) => t.includes('\n'))) continue;
    const date = (c.date ?? now).replace(/\.\d+Z$/, 'Z');
    const attrs = (id: number) => `{.%CLS% id="${id}" author="${attr(c.author)}" date="${attr(date)}"}`;
    let out = '';
    const prev = text.slice(Math.max(0, c.curStart - 1), c.curStart);
    if (c.deleted.trim()) {
      const lead = /^\s*/.exec(c.deleted)![0];
      out += (lead && !/\s$/.test(prev) ? lead : '') + `[${c.deleted.trim()}]` + attrs(nextId++).replace('%CLS%', 'deletion');
    }
    if (c.inserted.trim()) {
      const lead = /^\s*/.exec(c.inserted)![0];
      const trail = /\s*$/.exec(c.inserted)![0];
      out += lead + `[${c.inserted.trim()}]` + attrs(nextId++).replace('%CLS%', 'insertion') + trail;
    } else {
      out += c.inserted;
    }
    edits.push({ start: c.curStart, end: c.curEnd, text: out });
  }

  let cid = 1000;
  for (const t of threads) {
    const first = t.entries[0];
    const body = t.entries.map((e, i) => (i === 0 ? e.body : `${e.author}: ${e.body}`)).join('\n\n');
    const id = cid++;
    edits.push({
      start: t.start,
      end: t.end,
      text:
        `[${esc(body)}]{.comment-start id="${id}" author="${attr(first?.author ?? 'unknown')}" date="${attr(first?.date ?? now)}"}` +
        t.anchor +
        `[]{.comment-end id="${id}"}`,
    });
  }

  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

export function parseRenderLog(log: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^ERROR|\bERROR\b|^Error|Execution halted|Traceback|YAMLError/.test(line)) errors.push(line);
    else if (/WARN|Unable to resolve|not found|Citeproc|unresolved/i.test(line)) warnings.push(line);
  }
  return { errors, warnings };
}

export class ExportService {
  constructor(
    private doc: DocService,
    private review: ReviewService,
  ) {}

  private async quarto(args: string[]): Promise<{ code: number; log: string }> {
    try {
      const r = await run('quarto', args, { cwd: this.doc.dir, timeoutMs: 10 * 60_000 });
      return { code: r.code, log: (r.stdout.toString('utf8') + '\n' + r.stderr).trim() };
    } catch (e) {
      throw new HttpError(500, `could not run quarto: ${(e as Error).message}`);
    }
  }

  private stem(): string {
    return this.doc.name.replace(/\.[^.]+$/, '');
  }

  private async sourceFor(req: ExportRequest): Promise<string> {
    const text = await this.doc.currentText();
    if (req.format === 'docx' && req.trackChanges) {
      const c = await this.review.compute();
      return buildTrackedMarkdown(text, c.set);
    }
    return stripComments(text);
  }

  async export(req: ExportRequest): Promise<ExportResponse> {
    if (!['pdf', 'docx', 'html'].includes(req.format)) throw new HttpError(400, 'format must be pdf, docx or html');
    const meta = await this.doc.getMeta();
    const ext = req.format;
    const source = await this.sourceFor(req);
    const tmp = path.join(this.doc.dir, `.${this.stem()}.qwrite-export.qmd`);
    const outName = `${this.stem()}.${ext}`;
    const outPath = path.join(this.doc.dir, outName);
    const args = ['render', path.basename(tmp)];
    if (ext === 'pdf') {
      const fmt = meta.format;
      const keys = typeof fmt === 'string' ? [fmt] : fmt && typeof fmt === 'object' ? Object.keys(fmt) : [];
      const own = keys.find((k) => k === 'pdf' || k.startsWith('pdf') || k === 'typst' || k.startsWith('typst'));
      args.push('--to', own ?? 'typst');
    } else {
      args.push('--to', ext);
      if (ext === 'html') args.push('-M', 'embed-resources:true');
    }
    args.push('--output', outName);
    await fs.writeFile(tmp, source, 'utf8');
    let res: { code: number; log: string };
    try {
      res = await this.quarto(args);
    } finally {
      await fs.rm(tmp, { force: true });
      const prefix = `.${this.stem()}.qwrite-export`;
      for (const f of await fs.readdir(this.doc.dir)) {
        if (f.startsWith(prefix)) await fs.rm(path.join(this.doc.dir, f), { recursive: true, force: true });
      }
    }
    let ok = res.code === 0;
    if (ok) {
      try {
        await fs.access(outPath);
      } catch {
        ok = false;
      }
    }
    return ok
      ? { ok: true, outputPath: outPath, url: `/exports/${encodeURIComponent(outName)}`, log: res.log }
      : { ok: false, log: res.log };
  }

  /** Render to HTML in a temp dir and report problems. */
  async checkRender(): Promise<{ ok: boolean; errors: string[]; warnings: string[]; log: string }> {
    const text = stripComments(await this.doc.currentText());
    const tmp = path.join(this.doc.dir, `.${this.stem()}.qwrite-check.qmd`);
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-check-'));
    await fs.writeFile(tmp, text, 'utf8');
    try {
      const r = await this.quarto(['render', path.basename(tmp), '--to', 'html', '--output-dir', outDir]);
      const { errors, warnings } = parseRenderLog(r.log);
      return { ok: r.code === 0 && errors.length === 0, errors, warnings, log: r.log };
    } finally {
      await fs.rm(tmp, { force: true });
      await fs.rm(path.join(this.doc.dir, `.${this.stem()}.qwrite-check_files`), { recursive: true, force: true });
      await fs.rm(outDir, { recursive: true, force: true });
    }
  }
}
