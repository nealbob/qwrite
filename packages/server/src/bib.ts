import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import type { BibEntry, RenderCitationsRequest, RenderCitationsResponse } from '@qwrite/core';
import type { PandocService } from './pandoc.js';
import { HttpError, normalizeEol } from './util.js';

export interface BibHost {
  docDir: string;
  getMeta(): Promise<Record<string, unknown>>;
  /** Patch the document's front matter (used to add `bibliography:`). */
  setFrontMatter(set: Record<string, unknown>): Promise<void>;
  onBibChanged(): void;
}

export interface BibtexSpan {
  type: string;
  key: string;
  start: number;
  end: number;
}

const UA = 'qwrite/0.1';
const fwd = (p: string): string => p.split('\\').join('/');

/** Find top-level @type{key, ...} entries with brace matching. @comment/@string/@preamble are skipped. */
export function scanBibtex(text: string): BibtexSpan[] {
  const out: BibtexSpan[] = [];
  const re = /@([A-Za-z]+)\s*([{(])/g;
  let m: RegExpExecArray | null;
  let from = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index < from) continue;
    const open = m[2];
    const close = open === '{' ? '}' : ')';
    let depth = 0;
    let i = m.index + m[0].length - 1;
    let end = -1;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end < 0) end = text.length;
    from = end;
    const type = m[1].toLowerCase();
    if (type === 'comment' || type === 'string' || type === 'preamble') continue;
    const body = text.slice(m.index + m[0].length, end);
    const km = /^\s*([^,\s]+)\s*,/.exec(body);
    if (!km) continue;
    out.push({ type, key: km[1], start: m.index, end });
  }
  return out;
}

const CROSSREF_TYPES: Record<string, [string, string]> = {
  'journal-article': ['article', 'journal'],
  'book-chapter': ['incollection', 'booktitle'],
  'proceedings-article': ['inproceedings', 'booktitle'],
  book: ['book', 'series'],
  monograph: ['book', 'series'],
  report: ['techreport', 'institution'],
  dissertation: ['phdthesis', 'school'],
};

function ascii(s: string): string {
  return s.normalize('NFKD').replace(/[^\x00-\x7f]/g, '').replace(/[^A-Za-z0-9]/g, '');
}

function crossrefToBibtex(item: any): string {
  const [type, containerField] = CROSSREF_TYPES[item.type] ?? ['misc', 'howpublished'];
  const title: string = (item.title?.[0] ?? '').replace(/\s+/g, ' ');
  const authors: any[] = item.author ?? [];
  const year = item.issued?.['date-parts']?.[0]?.[0] ?? item.published?.['date-parts']?.[0]?.[0] ?? '';
  const first = ascii(authors[0]?.family ?? authors[0]?.name ?? 'anon').toLowerCase();
  const word = ascii(title.split(/\s+/).find((w) => w.length > 3) ?? 'untitled').toLowerCase();
  const key = `${first}${year}${word}`;
  const fields: [string, string | undefined][] = [
    ['title', title],
    [
      'author',
      authors.map((a) => (a.family ? `${a.family}, ${a.given ?? ''}`.replace(/, $/, '') : (a.name ?? ''))).join(' and '),
    ],
    ['year', String(year)],
    [containerField, item['container-title']?.[0]],
    ['volume', item.volume],
    ['number', item.issue],
    ['pages', item.page?.replace(/-/g, '--')],
    ['publisher', item.publisher],
    ['doi', item.DOI],
    ['url', item.URL],
  ];
  const body = fields
    .filter(([, v]) => v)
    .map(([k, v]) => `  ${k} = {${v}}`)
    .join(',\n');
  return `@${type}{${key},\n${body}\n}\n`;
}

export interface SearchResult {
  title: string;
  authors: string[];
  year: number | null;
  doi: string;
  container: string;
  bibtex: string;
}

export class BibService {
  private fileCache = new Map<string, { mtime: number; entries: BibEntry[] }>();
  private renderCache = new Map<string, RenderCitationsResponse>();

  constructor(
    private host: BibHost,
    private pandoc: PandocService,
  ) {}

  /** Bibliography files from front matter, absolute. */
  filesFromMeta(meta: Record<string, unknown>): string[] {
    const b = meta.bibliography;
    const list = Array.isArray(b) ? b : typeof b === 'string' ? [b] : [];
    return list.filter((x): x is string => typeof x === 'string').map((f) => path.resolve(this.host.docDir, f));
  }

  async files(): Promise<string[]> {
    return this.filesFromMeta(await this.host.getMeta());
  }

  private async readEntries(file: string): Promise<BibEntry[]> {
    let st;
    try {
      st = await fs.stat(file);
    } catch {
      return [];
    }
    const cached = this.fileCache.get(file);
    if (cached && cached.mtime === st.mtimeMs) return cached.entries;
    const text = normalizeEol(await fs.readFile(file, 'utf8'));
    const ext = path.extname(file).toLowerCase();
    let entries: BibEntry[] = [];
    try {
      if (ext === '.json') {
        const j = JSON.parse(text);
        entries = Array.isArray(j) ? j : (j.references ?? []);
      } else if (ext === '.yaml' || ext === '.yml') {
        const y = YAML.parse(text);
        entries = Array.isArray(y) ? y : (y?.references ?? []);
      } else if (text.trim()) {
        entries = JSON.parse(await this.pandoc.exec(['-f', 'bibtex', '-t', 'csljson'], text));
      }
    } catch (e) {
      throw new HttpError(500, `cannot read bibliography ${path.basename(file)}: ${(e as Error).message}`);
    }
    this.fileCache.set(file, { mtime: st.mtimeMs, entries });
    return entries;
  }

  async entries(): Promise<BibEntry[]> {
    const all: BibEntry[] = [];
    const seen = new Set<string>();
    for (const f of await this.files()) {
      for (const e of await this.readEntries(f)) {
        if (!seen.has(e.id)) {
          seen.add(e.id);
          all.push(e);
        }
      }
    }
    return all;
  }

  async list(): Promise<{ files: string[]; entries: BibEntry[] }> {
    return { files: await this.files(), entries: await this.entries() };
  }

  private async checkBibtex(bibtex: string): Promise<BibtexSpan[]> {
    const spans = scanBibtex(bibtex);
    if (spans.length === 0) throw new HttpError(400, 'no BibTeX entry found in `bibtex`');
    try {
      await this.pandoc.exec(['-f', 'bibtex', '-t', 'csljson'], bibtex);
    } catch (e) {
      throw new HttpError(400, `invalid BibTeX: ${(e as Error).message}`);
    }
    return spans;
  }

  /** The .bib file to write to; creates refs.bib and a `bibliography:` key if none is set. */
  private async writableFile(): Promise<string> {
    const files = await this.files();
    if (files.length === 0) {
      const f = path.join(this.host.docDir, 'refs.bib');
      try {
        await fs.access(f);
      } catch {
        await fs.writeFile(f, '', 'utf8');
      }
      await this.host.setFrontMatter({ bibliography: 'refs.bib' });
      return f;
    }
    const bib = files.find((f) => /\.(bib|bibtex|biblatex)$/i.test(f));
    if (!bib) throw new HttpError(400, 'the document bibliography is not a BibTeX file; it is read-only here');
    return bib;
  }

  private async readText(file: string): Promise<string> {
    try {
      return await fs.readFile(file, 'utf8');
    } catch {
      return '';
    }
  }

  private async locate(key: string): Promise<{ file: string; text: string; span: BibtexSpan } | null> {
    for (const f of await this.files()) {
      if (!/\.(bib|bibtex|biblatex)$/i.test(f)) continue;
      const text = await this.readText(f);
      const span = scanBibtex(text.replace(/\r\n/g, '\n')).find((s) => s.key === key);
      if (span) return { file: f, text, span };
    }
    return null;
  }

  async add(bibtex: string): Promise<BibEntry[]> {
    const spans = await this.checkBibtex(bibtex);
    for (const s of spans) {
      if (await this.locate(s.key)) throw new HttpError(409, `reference "${s.key}" already exists`);
    }
    const file = await this.writableFile();
    const eol = (await this.readText(file)).includes('\r\n') ? '\r\n' : '\n';
    let cur = await this.readText(file);
    if (cur && !cur.endsWith('\n')) cur += eol;
    if (cur.trim()) cur += eol;
    const add = normalizeEol(bibtex).trim().replace(/\n/g, eol) + eol;
    await fs.writeFile(file, cur + add, 'utf8');
    this.host.onBibChanged();
    return this.entries();
  }

  async update(key: string, bibtex: string): Promise<BibEntry[]> {
    const spans = await this.checkBibtex(bibtex);
    const found = await this.locate(key);
    if (!found) throw new HttpError(404, `reference "${key}" not found`);
    const newKey = spans[0].key;
    if (newKey !== key && (await this.locate(newKey))) throw new HttpError(409, `reference "${newKey}" already exists`);
    const crlf = found.text.includes('\r\n');
    const text = normalizeEol(found.text);
    const entry = normalizeEol(bibtex).trim();
    let out = text.slice(0, found.span.start) + entry + text.slice(found.span.end);
    if (crlf) out = out.replace(/\n/g, '\r\n');
    await fs.writeFile(found.file, out, 'utf8');
    this.host.onBibChanged();
    return this.entries();
  }

  async remove(key: string): Promise<BibEntry[]> {
    const found = await this.locate(key);
    if (!found) throw new HttpError(404, `reference "${key}" not found`);
    const crlf = found.text.includes('\r\n');
    const text = normalizeEol(found.text);
    let { start, end } = found.span;
    // Swallow the rest of the line and at most one following blank line.
    const rest = /^[ \t]*\n(?:[ \t]*\n)?/.exec(text.slice(end));
    if (rest) end += rest[0].length;
    let out = text.slice(0, start) + text.slice(end);
    if (text.slice(end).trim() === '') out = text.slice(0, start).replace(/\n{2,}$/, '\n');
    if (crlf) out = out.replace(/\n/g, '\r\n');
    await fs.writeFile(found.file, out, 'utf8');
    this.host.onBibChanged();
    return this.entries();
  }

  // ------------------------------------------------------------------ network

  async search(q: string): Promise<{ results: SearchResult[] }> {
    if (!q.trim()) return { results: [] };
    let data: any;
    try {
      const res = await fetch(`https://api.crossref.org/works?query=${encodeURIComponent(q)}&rows=8`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Crossref returned ${res.status}`);
      data = await res.json();
    } catch (e) {
      throw new HttpError(502, `Crossref search failed (offline?): ${(e as Error).message}`);
    }
    const items: any[] = data?.message?.items ?? [];
    return {
      results: items.map((it) => ({
        title: (it.title?.[0] ?? '').replace(/\s+/g, ' '),
        authors: (it.author ?? []).map((a: any) => [a.given, a.family].filter(Boolean).join(' ') || a.name || ''),
        year: it.issued?.['date-parts']?.[0]?.[0] ?? null,
        doi: it.DOI ?? '',
        container: it['container-title']?.[0] ?? '',
        bibtex: crossrefToBibtex(it),
      })),
    };
  }

  async bibtexFromDoi(doi: string): Promise<string> {
    const clean = doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
    try {
      const res = await fetch(`https://doi.org/${encodeURI(clean)}`, {
        headers: { 'User-Agent': UA, Accept: 'application/x-bibtex' },
        redirect: 'follow',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`doi.org returned ${res.status}`);
      const text = (await res.text()).trim();
      if (!text.startsWith('@')) throw new Error('response was not BibTeX');
      return text + '\n';
    } catch (e) {
      throw new HttpError(502, `DOI lookup failed (offline?): ${(e as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ citations

  async renderCitations(req: RenderCitationsRequest): Promise<RenderCitationsResponse> {
    const cites = req.cites ?? [];
    const meta = await this.host.getMeta();
    const files = (await this.files()).filter((f) => existsSync(f));
    const mtimes = await Promise.all(files.map(async (f) => (await fs.stat(f)).mtimeMs));
    const csl = typeof meta.csl === 'string' ? (/^https?:/.test(meta.csl) ? meta.csl : path.resolve(this.host.docDir, meta.csl)) : '';
    const cacheKey = JSON.stringify([files, mtimes, csl, cites]);
    const hit = this.renderCache.get(cacheKey);
    if (hit) return hit;

    const entries = await this.entries();
    const ids = new Set(entries.map((e) => e.id));
    const missing = new Set<string>();
    for (const c of cites) {
      for (const m of c.matchAll(/@([A-Za-z0-9_][A-Za-z0-9_:.#$%&\-+?<>~/]*)/g)) {
        const key = m[1].replace(/[.:]+$/, '');
        if (/^(fig|tbl|eq|sec|lst|thm|lem|cor|prp|cnj|def|exm|exr|nte)-/.test(key)) continue;
        if (!ids.has(key)) missing.add(key);
      }
    }

    const header = [
      '---',
      `bibliography: ${JSON.stringify(files.map(fwd))}`,
      ...(csl ? [`csl: ${JSON.stringify(fwd(csl))}`] : []),
      'link-citations: false',
      '---',
    ].join('\n');
    const body = cites.map((c) => (c.trim() ? c.replace(/\n+/g, ' ') : '.')).join('\n\n');
    const doc = `${header}\n\n${body}\n\n::: {#refs}\n:::\n`;

    const [plain, html] = await Promise.all([
      this.pandoc.exec(['-f', 'markdown-smart', '--citeproc', '-t', 'plain', '--wrap=none'], doc),
      this.pandoc.exec(['-f', 'markdown-smart', '--citeproc', '-t', 'html'], doc),
    ]);
    const paras = normalizeEol(plain)
      .split(/\n{2,}/)
      .map((p) => p.trim());
    const rendered = cites.map((c, i) => (c.trim() ? (paras[i] ?? '') : ''));
    const m = /<div id="refs"[\s\S]*<\/div>\s*$/.exec(html.trim());
    const res: RenderCitationsResponse = {
      rendered,
      bibliographyHtml: m ? m[0] : '',
      missing: [...missing],
    };
    if (this.renderCache.size > 200) this.renderCache.clear();
    this.renderCache.set(cacheKey, res);
    return res;
  }
}

import { existsSync } from 'node:fs';
