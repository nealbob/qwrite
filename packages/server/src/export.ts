import fs from 'node:fs/promises';
import path from 'node:path';
import {
  coverWithAttrs,
  defaultCover,
  isSlideFormat,
  parseComments,
  splitBlocks,
  stripComments,
  type ChangeSet,
  type ExportFormat,
  type ExportRequest,
  type ExportResponse,
} from '@qwrite/core';
import { patchYamlText, yamlParts, type DocService } from './doc.js';
import type { ReviewService } from './review.js';
import { HttpError, Mutex, run } from './util.js';
import { REFS_FILTER, usesReferenceList } from './refsList.js';
import { appendFilter, readZip, shrinkDocxTableNoteStyle, TABLE_NOTE_FILTER, usesTableNote, writeZip } from './tableNote.js';
import { isTypstFormat, TYPST_LABEL_FILTER, usesMathNegSpace, usesTables, usesUnnumberedIds } from './typstLabels.js';
import { addDefaultTableRules, unwrapDocxFloatTables } from './docxFloats.js';
import { referenceDocPath } from './refdoc.js';
import { TABLE_HEADER_FILTER, wantsTableHeaderFilter } from './tableHeader.js';
import { formatKeys, OUTPUTS, refreshUsedTemplates, stripTitleBlockXml, templateProvidesFilters, templateSpecFor } from './template.js';
import { applyDocxCover, coverDivAttrs, coverFirstPage, imprintSectionDocx, quietIndexedMetaWarnings, usesCover, usesImprint, usesTitleBlock } from './cover.js';
import { RIGHT_ALIGN_FILTER, usesAlignment } from './rightAlign.js';
import { COLUMNS_FILTER, usesColumns } from './columns.js';
import { CodeService, hasRunnableCode, pinKernel, quartoEnv } from './code.js';
import type { CodeInfo } from '@qwrite/core';
import { printDeck } from './deckPdf.js';

const PROSE_KINDS = new Set(['paragraph', 'heading', 'list', 'blockquote', 'div']);

/** True when [from, to) of a div block lies on a prose line: not a ::: fence line and not inside fenced code. */
function proseInDiv(source: string, from: number, to: number): boolean {
  let open: { ch: string; len: number } | null = null;
  let pos = 0;
  const lo = from;
  const hi = Math.max(from, to - 1);
  let seen = 0;
  for (const line of source.split('\n')) {
    const end = pos + line.length;
    let bad = false;
    if (open) {
      const m = /^[ \t>]*(`+|~+)[ \t]*$/.exec(line);
      if (m && m[1][0] === open.ch && m[1].length >= open.len) open = null;
      bad = true;
    } else {
      const m = /^[ \t>]*(`{3,}|~{3,})/.exec(line);
      if (m) {
        open = { ch: m[1][0], len: m[1].length };
        bad = true;
      } else if (/^[ \t]*:{3,}/.test(line)) bad = true;
    }
    if (bad && lo <= end && hi >= pos) return false;
    if (lo <= end && hi >= pos) seen++;
    pos = end + 1;
    if (pos > hi) break;
  }
  return seen === 1;
}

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
export function buildTrackedMarkdown(text: string, set: ChangeSet, /** comment handle -> display name (e.g. claude-code -> Claude Code) */ names: Map<string, string> = new Map()): string {
  const who = (h: string | undefined) => (h ? (names.get(h) ?? h) : 'unknown');
  const threads = parseComments(text);
  const blocks = splitBlocks(text);
  const edits: Edit[] = [];
  let nextId = 1;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  for (const c of set.changes) {
    const block = blocks.find((b) => c.curStart >= b.start && c.curStart < b.end) ?? blocks[blocks.length - 1];
    if (!block || !PROSE_KINDS.has(block.kind) || c.curEnd > block.end) continue;
    if (block.kind === 'div' && !proseInDiv(block.source, c.curStart - block.start, c.curEnd - block.start)) continue;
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
    const body = t.entries.map((e, i) => (i === 0 ? e.body : `${who(e.author)}: ${e.body}`)).join('\n\n');
    const id = cid++;
    edits.push({
      start: t.start,
      end: t.end,
      text:
        `[${esc(body)}]{.comment-start id="${id}" author="${attr(who(first?.author))}" date="${attr(first?.date ?? now)}"}` +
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

/**
 * The format to render for an export: the document's own format for that output when it lists one
 * (`typst` / `pdf*` / a template's `<name>-typst` for PDF, `docx` / `<name>-docx`, `html` / `<name>-html`),
 * else the plain format (Typst for PDF).
 */
export function exportFormatKey(meta: Record<string, unknown>, ext: ExportFormat): string {
  const keys = formatKeys(meta);
  const reveal = keys.find((k) => k === 'revealjs' || k.endsWith('-revealjs'));
  if (ext === 'pptx') {
    // The document's own PowerPoint format, else its deck template's (which every deck template defines).
    const own = keys.find((k) => k === 'pptx' || k.endsWith('-pptx'));
    return own ?? (reveal && reveal !== 'revealjs' ? reveal.replace(/-revealjs$/, '-pptx') : 'pptx');
  }
  if (ext === 'pdf' && isDeckMeta(meta)) {
    // A deck's PDF: Beamer when it lists Beamer, else its Reveal.js slides, printed (deckPdf.ts).
    return keys.find((k) => k === 'beamer' || k.endsWith('-beamer')) ?? reveal ?? 'revealjs';
  }
  if (ext === 'pdf') return keys.find((k) => k === 'pdf' || k.startsWith('pdf') || k === 'typst' || k.startsWith('typst') || k.endsWith('-typst') || k.endsWith('-pdf')) ?? 'typst';
  const own = keys.find((k) => k === ext || k.endsWith(`-${ext}`));
  // A deck's web output is its Reveal.js slides (docs/SLIDES_PLAN.md).
  if (!own && ext === 'html') return reveal ?? ext;
  return own ?? ext;
}

/** A deck: the document's first format is a slide format (docs/SLIDES_PLAN.md). */
export function isDeckMeta(meta: Record<string, unknown>): boolean {
  const first = formatKeys(meta)[0];
  return !!first && isSlideFormat(first);
}

/** One line for the export log saying whether the document's code ran, and with what; null when it has none. */
export function codeNote(info: CodeInfo, executed: boolean): string | null {
  if (!hasRunnableCode(info)) return null;
  const langs = info.languages.map((l) => (l === 'r' ? 'R' : l === 'python' ? 'Python' : l)).join(', ');
  if (!executed) return `QWrite: the document's ${langs} code was not run, so its results are left out (Settings > Code).`;
  const chosen = info.interpreter ? info.settings[info.interpreter] : null;
  return `QWrite: ran the document's ${langs} code with ${chosen ?? "Quarto's default interpreter"}.`;
}

export class ExportService {
  readonly code: CodeService;

  constructor(
    private doc: DocService,
    private review: ReviewService,
  ) {
    this.code = new CodeService(doc);
  }

  private async quarto(args: string[], env?: NodeJS.ProcessEnv): Promise<{ code: number; log: string }> {
    try {
      const r = await run('quarto', args, { cwd: this.doc.dir, env, timeoutMs: 10 * 60_000 });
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
      return buildTrackedMarkdown(text, c.set, new Map(c.authors.map((a) => [a.handle, a.name])));
    }
    return stripComments(text);
  }

  /** Exports and render checks run one at a time: they share temp names and Quarto's working files. */
  private lock = new Mutex();

  /**
   * Adjust the front matter of the export copy for the chosen format. Typst (PDF) and others refuse to
   * resolve `@sec-` cross-references to headings that are not numbered, so when the document uses them and
   * does not set `number-sections` itself (top level or in the chosen format), the copy gets
   * `number-sections: true`. The user's document is never touched.
   */
  adjustForExport(
    source: string,
    meta: Record<string, unknown>,
    formatKey: string,
    /** File name of the table-note Lua filter, appended to `filters:` when the text has `.table-note` divs. */
    tableNoteFilter?: string,
    /** File name of the Typst heading-label Lua filter, appended when a Typst export has unnumbered headings with ids. */
    typstLabelFilter?: string,
    /** File name of the table-header Lua filter, appended for Word/PDF exports of documents with tables. */
    tableHeaderFilter?: string,
    /** File name of the alignment Lua filter, appended when the text has `[text]{.right}` spans or `::: {.center}`/`{.right}` divs. */
    rightFilter?: string,
    /** File name of the columns Lua filter, appended for non-HTML exports of documents with `::: {.columns}`. */
    columnsFilter?: string,
    /** File name of the reference-list Lua filter (refsList.ts), appended when the document has a bibliography. */
    refsFilter?: string,
  ): { source: string; notes: string[]; tableNote: boolean; typstLabels: boolean; tableHeader: boolean; right: boolean; columns: boolean; refs: boolean } {
    const notes: string[] = [];
    const tableNote = !!tableNoteFilter && usesTableNote(source);
    if (tableNote) source = appendFilter(source, tableNoteFilter!);
    const typstLabels = !!typstLabelFilter && isTypstFormat(formatKey) && (usesUnnumberedIds(source) || usesTables(source) || usesMathNegSpace(source));
    if (typstLabels) source = appendFilter(source, typstLabelFilter!);
    const tableHeader = !!tableHeaderFilter && wantsTableHeaderFilter(formatKey) && usesTables(source);
    if (tableHeader) source = appendFilter(source, tableHeaderFilter!);
    const right = !!rightFilter && usesAlignment(source);
    if (right) source = appendFilter(source, rightFilter!);
    const columns = !!columnsFilter && !/(^|-)(html|revealjs|pptx)$/.test(formatKey) && usesColumns(source);
    if (columns) source = appendFilter(source, columnsFilter!);
    const refs = !!refsFilter && usesReferenceList(source, meta, formatKey);
    if (refs) source = appendFilter(source, { path: refsFilter!, at: 'post-quarto' });
    const fmt = meta.format && typeof meta.format === 'object' ? (meta.format as Record<string, unknown>)[formatKey] : undefined;
    const own = fmt && typeof fmt === 'object' && 'number-sections' in (fmt as object);
    if (/@sec-[A-Za-z0-9_-]+/.test(source) && !('number-sections' in meta) && !own) {
      const y = yamlParts(source);
      if (y) source = y.open + patchYamlText(y.inner, { 'number-sections': true }, []) + y.close + y.rest;
      else source = `---
number-sections: true
---

${source}`;
      notes.push('QWrite: the document has @sec- cross-references but does not set number-sections; added "number-sections: true" to the temporary export copy only (your document is unchanged).');
    }
    return { source, notes, tableNote, typstLabels, tableHeader, right, columns, refs };
  }

  /** `outName`: write the output under another name in the document's folder (the proof pane's renders). */
  export(req: ExportRequest, opts: { outName?: string } = {}): Promise<ExportResponse> {
    return this.lock.run(() => this.exportNow(req, opts));
  }

  private async exportNow(req: ExportRequest, opts: { outName?: string } = {}): Promise<ExportResponse> {
    if (!req || !['pdf', 'docx', 'html', 'pptx'].includes(req.format)) throw new HttpError(400, 'format must be pdf, docx, html or pptx');
    const meta = await this.doc.getMeta();
    const ext = req.format;
    const raw = await this.sourceFor(req);
    const tmp = path.join(this.doc.dir, `.${this.stem()}.qwrite-export.qmd`);
    const outName = opts.outName ?? `${this.stem()}.${ext}`;
    const outPath = path.join(this.doc.dir, outName);
    const args = ['render', path.basename(tmp)];
    const code = await this.code.info();
    const execute = typeof req.execute === 'boolean' ? req.execute : code.settings.exportRunsCode;
    if (!execute) args.push('--no-execute');
    const formatKey = exportFormatKey(meta, ext);
    // A deck's PDF is its Reveal.js slides printed by a browser: Quarto writes the slides, then deckPdf prints them.
    const printSlides = ext === 'pdf' && /(^|-)revealjs$/.test(formatKey);
    const slidesName = `.${this.stem()}.qwrite-print.html`;
    args.push('--to', formatKey);
    if (ext === 'html' || printSlides) args.push('-M', 'embed-resources:true');
    // The cover filter then keeps the title in the metadata (for Word's TITLE/AUTHOR fields); Pandoc's title block is stripped from document.xml below.
    if (ext === 'docx') args.push('-M', 'qwrite-export:true');
    // A template's generated files (reference.docx, Typst partials, CSS) are rebuilt when its spec changed.
    const templateNotes = await refreshUsedTemplates(meta, this.doc.dir);
    // On a qwrite template the table of contents is a ::: {.toc-here} div in the text, never Quarto's own (toc: true).
    if (!/(^|-)(revealjs|pptx)$/.test(formatKey) && (await templateSpecFor(this.doc.dir, formatKey))) args.push('-M', 'toc:false');
    args.push('--output', printSlides ? slidesName : outName);
    // Same prefix as the temp copy, so cleanup removes it too.
    const filterName = `.${this.stem()}.qwrite-export-table-note.lua`;
    const labelFilterName = `.${this.stem()}.qwrite-export-typst-labels.lua`;
    const headerFilterName = `.${this.stem()}.qwrite-export-table-header.lua`;
    const rightFilterName = `.${this.stem()}.qwrite-export-right.lua`;
    const columnsFilterName = `.${this.stem()}.qwrite-export-columns.lua`;
    const refsFilterName = `.${this.stem()}.qwrite-export-refs.lua`;
    // A qwrite template's extension runs the Typst-label and table-header filters itself.
    const own = templateProvidesFilters(this.doc.dir, formatKey);
    const ownRight = templateProvidesFilters(this.doc.dir, formatKey, OUTPUTS.rightFilter);
    const adjusted = this.adjustForExport(
      raw,
      meta,
      formatKey,
      filterName,
      own ? undefined : labelFilterName,
      own ? undefined : headerFilterName,
      ownRight ? undefined : rightFilterName,
      columnsFilterName,
      templateProvidesFilters(this.doc.dir, formatKey, OUTPUTS.coverFilter) ? undefined : refsFilterName,
    );
    const { notes, tableNote, typstLabels, tableHeader, right, columns, refs } = adjusted;
    let source = adjusted.source;
    if (execute && hasRunnableCode(code)) {
      const pinned = pinKernel(source, meta, code);
      source = pinned.source;
      if (pinned.note) notes.push(pinned.note);
    }
    const ran = codeNote(code, execute);
    if (ran) notes.push(ran);
    notes.unshift(...templateNotes);
    let res: { code: number; log: string };
    try {
      if (tableNote) await fs.writeFile(path.join(this.doc.dir, filterName), TABLE_NOTE_FILTER, 'utf8');
      if (typstLabels) await fs.writeFile(path.join(this.doc.dir, labelFilterName), TYPST_LABEL_FILTER, 'utf8');
      if (tableHeader) await fs.writeFile(path.join(this.doc.dir, headerFilterName), TABLE_HEADER_FILTER, 'utf8');
      if (right) await fs.writeFile(path.join(this.doc.dir, rightFilterName), RIGHT_ALIGN_FILTER, 'utf8');
      if (columns) await fs.writeFile(path.join(this.doc.dir, columnsFilterName), COLUMNS_FILTER, 'utf8');
      if (refs) await fs.writeFile(path.join(this.doc.dir, refsFilterName), REFS_FILTER, 'utf8');
      await fs.writeFile(tmp, source, 'utf8');
      res = await this.quarto(args, await quartoEnv(code.settings));
      res = { ...res, log: quietIndexedMetaWarnings(res.log) };
    } finally {
      await this.cleanup(`.${this.stem()}.qwrite-export`);
    }
    let ok = res.code === 0;
    if (ok && printSlides) {
      const html = path.join(this.doc.dir, slidesName);
      try {
        await printDeck(html, outPath);
        notes.push('QWrite: printed the Reveal.js slides to PDF.');
      } catch (e) {
        ok = false;
        notes.push(`QWrite: ${(e as Error).message}.`);
      } finally {
        await fs.rm(html, { force: true }).catch(() => {});
      }
    }
    if (ok) {
      try {
        await fs.access(outPath);
      } catch {
        ok = false;
      }
    }
    if (ok && tableNote && ext === 'docx') {
      try {
        const next = shrinkDocxTableNoteStyle(await fs.readFile(outPath));
        if (next) await fs.writeFile(outPath, next);
      } catch (e) {
        notes.push(`QWrite: could not set the size of the "Table Note" style in the Word file (${(e as Error).message}); table notes use the style as Word defines it.`);
      }
    }
    if (ok && ext === 'docx' && formatKey === 'docx' && !referenceDocPath(meta)) {
      // Pandoc's own reference document (no qwrite template, no user reference-doc): add booktabs rules.
      try {
        const next = addDefaultTableRules(await fs.readFile(outPath));
        if (next) await fs.writeFile(outPath, next);
      } catch (e) {
        notes.push(`QWrite: could not add table rules to the Word file (${(e as Error).message}).`);
      }
    }
    if (ok && ext === 'docx') {
      try {
        const spec = await templateSpecFor(this.doc.dir, formatKey);
        const next = unwrapDocxFloatTables(await fs.readFile(outPath), { captionLabel: spec?.captions.label ?? 'bold' });
        if (next) await fs.writeFile(outPath, next);
      } catch (e) {
        notes.push(`QWrite: could not take figures and tables out of Quarto's wrapper tables (${(e as Error).message}); the Word file is as Quarto wrote it.`);
      }
    }
    if (ok && ext === 'docx' && (usesTitleBlock(source) || usesCover(source) || (await templateSpecFor(this.doc.dir, formatKey)))) {
      // On a qwrite template (or a document with its own cover / ::: {.title-block}) the title shows only
      // where the document writes it: strip Pandoc's leading title-block paragraphs from document.xml while
      // keeping docProps/core.xml intact for Word's TITLE/AUTHOR fields and file properties.
      try {
        const entries = readZip(await fs.readFile(outPath));
        const docXml = entries.find((e) => e.name === 'word/document.xml');
        if (docXml) {
          const prev = docXml.data().toString('utf8');
          const next = stripTitleBlockXml(prev);
          if (next !== prev) {
            docXml.replace(Buffer.from(next, 'utf8'));
            await fs.writeFile(outPath, writeZip(entries));
          }
        }
      } catch (e) {
        notes.push(`QWrite: could not remove Word's automatic title block (${(e as Error).message}); the title may show twice.`);
      }
    }
    if (ok && ext === 'docx' && usesCover(source)) {
      // The cover's full-bleed picture, background and text colour: what a reference document cannot give.
      try {
        const spec = await templateSpecFor(this.doc.dir, formatKey);
        if (spec) {
          // The template's cover, with this document's cover block overrides.
          const eff = coverWithAttrs(spec.cover ?? defaultCover(spec), coverDivAttrs(source) ?? {}, (spec.page.heightMm / 25.4) * 72);
          if (eff.errors.length) notes.push(`QWrite: cover settings ignored: ${eff.errors.join('; ')}.`);
          let next = applyDocxCover(await fs.readFile(outPath), spec, eff.cover);
          next = coverFirstPage(next ?? (await fs.readFile(outPath))) ?? next;
          if (next) await fs.writeFile(outPath, next);
        }
      } catch (e) {
        notes.push(`QWrite: could not draw the cover picture and background in the Word file (${(e as Error).message}); the cover is as Quarto wrote it.`);
      }
    }
    if (ok && ext === 'docx' && usesImprint(source)) {
      // No header or footer on the imprint page (nor the cover before it), as in the PDF and the page view.
      try {
        const next = imprintSectionDocx(await fs.readFile(outPath));
        if (next) await fs.writeFile(outPath, next);
      } catch (e) {
        notes.push(`QWrite: could not take the header and footer off the imprint page in the Word file (${(e as Error).message}).`);
      }
    }
    const log = [...notes, res.log].filter(Boolean).join('\n');
    return ok ? { ok: true, outputPath: outPath, url: `/exports/${encodeURIComponent(outName)}`, log } : { ok: false, log };
  }

  /** Remove every temp file or folder in the document folder that starts with `prefix`. */
  private async cleanup(prefix: string): Promise<void> {
    let names: string[] = [];
    try {
      names = await fs.readdir(this.doc.dir);
    } catch {
      return;
    }
    for (const f of names) {
      if (f.startsWith(prefix)) await fs.rm(path.join(this.doc.dir, f), { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Render to HTML and report problems; the output is deleted. This is what the MCP check_render tool
   * runs, so by default it runs the document's code only when the `agentRunsCode` code setting allows it.
   * Written beside the document under the temp prefix with `--output`: `--output-dir` makes Quarto treat
   * the folder as a project and delete its `.quarto` folder, which on Windows fails while the Jupyter
   * kernel still holds it (so a check of any document with Python code failed).
   */
  checkRender(opts: { execute?: boolean } = {}): Promise<{ ok: boolean; errors: string[]; warnings: string[]; log: string; code: string | null }> {
    return this.lock.run(async () => {
      let text = stripComments(await this.doc.currentText());
      const code = await this.code.info();
      const execute = opts.execute ?? code.settings.agentRunsCode;
      const tmp = path.join(this.doc.dir, `.${this.stem()}.qwrite-check.qmd`);
      try {
        if (execute && hasRunnableCode(code)) text = pinKernel(text, await this.doc.getMeta(), code).source;
        await fs.writeFile(tmp, text, 'utf8');
        const args = ['render', path.basename(tmp), '--to', 'html', '--output', `.${this.stem()}.qwrite-check.html`];
        if (!execute) args.push('--no-execute');
        const r = await this.quarto(args, await quartoEnv(code.settings));
        const { errors, warnings } = parseRenderLog(r.log);
        const note = hasRunnableCode(code)
          ? execute
            ? codeNote(code, true)
            : 'The code chunks were not run, so errors in the code are not reported (the user can allow it in Settings > Code > "Let AI agents run code").'
          : null;
        return { ok: r.code === 0 && errors.length === 0, errors, warnings, log: r.log, code: note };
      } finally {
        await this.cleanup(`.${this.stem()}.qwrite-check`);
      }
    });
  }
}
