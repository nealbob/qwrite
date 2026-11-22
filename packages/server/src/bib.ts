import fs from 'node:fs/promises';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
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

/** Next free key: `base`, then `base`+a, b, c ... z, then +aa, ab ... */
export function uniqueKey(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (let i = 0; i < 26; i++) if (!taken.has(base + letters[i])) return base + letters[i];
  for (let n = 0; ; n++) {
    const k = base + letters[Math.floor(n / 26) % 26] + letters[n % 26];
    if (!taken.has(k)) return k;
  }
}

/** Plain text for a BibTeX field value: no markup tags, no unbalanced braces. */
function clean(v: unknown): string {
  return String(v ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The authorYEAR base key (ASCII, lower case) for a Crossref item. */
function crossrefKeyBase(item: any): string {
  const a = item.author?.[0] ?? item.editor?.[0];
  const year = item.issued?.['date-parts']?.[0]?.[0] ?? item.published?.['date-parts']?.[0]?.[0] ?? '';
  return `${ascii(a?.family ?? a?.name ?? 'anon').toLowerCase() || 'anon'}${year}`;
}

function crossrefToBibtex(item: any, key: string): string {
  const [type, containerField] = CROSSREF_TYPES[item.type] ?? ['misc', 'howpublished'];
  const authors: any[] = item.author ?? [];
  const year = item.issued?.['date-parts']?.[0]?.[0] ?? item.published?.['date-parts']?.[0]?.[0] ?? '';
  const url = typeof item.URL === 'string' && !/^https?:\/\/(dx\.)?doi\.org\//i.test(item.URL) ? item.URL : '';
  const fields: [string, string | undefined][] = [
    ['title', clean(item.title?.[0])],
    ['author', authors.map((a) => (a.family ? `${clean(a.family)}, ${clean(a.given)}`.replace(/, $/, '') : clean(a.name))).filter(Boolean).join(' and ')],
    ['year', String(year)],
    [containerField, clean(item['container-title']?.[0])],
    ['volume', clean(item.volume)],
    ['number', clean(item.issue)],
    ['pages', clean(item.page).replace(/-+/g, '--')],
    ['publisher', clean(item.publisher)],
    ['doi', clean(item.DOI)],
    ['url', url],
  ];
  const body = fields
    .filter(([, v]) => v)
    .map(([k, v]) => `  ${k} = {${v}}`)
    .join(',\n');
  return `@${type}{${key},\n${body}\n}\n`;
}

/** authorYEAR (ASCII, lower case) from a BibTeX entry's author and year, else `fallback`. */
export function keyBase(entry: string, fallback: string): string {
  const author = rawValue(entry, 'author') || rawValue(entry, 'editor');
  const year = /\d{4}/.exec(rawValue(entry, 'year') || rawValue(entry, 'date'))?.[0] ?? '';
  const firstRaw = author.split(/\s+and\s+/)[0]?.trim() ?? '';
  const first = cleanTex(firstRaw);
  // {World Bank}: a name kept whole; else "Family, Given" or "Given Family".
  const family = /^\{[^{}]*\}$/.test(firstRaw) ? first : first.includes(',') ? first.split(',')[0] : (first.split(/\s+/).pop() ?? '');
  const base = ascii(family).toLowerCase();
  return base && year ? `${base}${year}` : fallback;
}

/** A field's value as written (inside its outer braces or quotes; inner braces kept), or ''. */
export function rawValue(entry: string, field: string): string {
  const m = new RegExp(`[,\\s]${field}\\s*=\\s*`, 'i').exec(entry);
  if (!m) return '';
  let i = m.index + m[0].length;
  let raw = '';
  if (entry[i] === '{') {
    let depth = 0;
    for (; i < entry.length; i++) {
      const c = entry[i];
      if (c === '\\') {
        raw += c + (entry[i + 1] ?? '');
        i++;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}' && --depth === 0) break;
      raw += c;
    }
    raw = raw.slice(1);
  } else if (entry[i] === '"') {
    const end = entry.indexOf('"', i + 1);
    raw = entry.slice(i + 1, end < 0 ? undefined : end);
  } else {
    raw = /^[^,}\n]*/.exec(entry.slice(i))?.[0] ?? '';
  }
  return raw.trim();
}

/**
 * A field's value in a BibTeX entry, as plain text: braces that protect case dropped, simple
 * LaTeX accents and escapes undone. '' when absent.
 */
export function fieldValue(entry: string, field: string): string {
  return cleanTex(rawValue(entry, field));
}

/** BibTeX text as plain text: simple accents and escapes undone, braces dropped. */
function cleanTex(raw: string): string {
  const ACCENT: Record<string, string> = { "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', c: '̧', '=': '̄', '.': '̇', u: '̆', v: '̌' };
  return raw
    .replace(/\\([`'^"~=.]|[cuv](?=[\s{]))\s*\{?([A-Za-z])\}?/g, (_m, a: string, ch: string) => (ch + (ACCENT[a] ?? '')).normalize('NFC'))
    .replace(/\\([&%$#_{}])/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The entry with its key replaced (the first occurrence, right after `@type{`). */
export function rekey(entry: string, from: string, to: string): string {
  const i = entry.indexOf(from, entry.search(/[{(]/));
  return i < 0 ? entry : entry.slice(0, i) + to + entry.slice(i + from.length);
}

/** The entry with `field = {value}` set (replacing an existing one), as its last field. */
export function tagEntry(entry: string, field: string, value: string): string {
  const re = new RegExp(`,?\\s*\\b${field}\\s*=\\s*\\{[^}]*\\}`, 'i');
  const body = normalizeEol(entry).trim().replace(re, '');
  const close = body.slice(-1);
  // Indented like the entry's own fields (Zotero uses tabs).
  const indent = /\n([ \t]+)[A-Za-z][\w-]*\s*=/.exec(body)?.[1] ?? '  ';
  return `${body.slice(0, -1).replace(/[\s,]*$/, '')},\n${indent}${field} = {${value}}\n${close}`;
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
  private watcher?: FSWatcher;
  private watched = new Set<string>();
  /** mtime of each file as last written by this service, so our own writes do not echo as outside edits. */
  private selfWrites = new Map<string, number>();
  private refreshing: Promise<void> = Promise.resolve();

  constructor(
    private host: BibHost,
    private pandoc: PandocService,
  ) {}

  /** Watch the resolved bibliography files; an edit made outside the app drops the caches and fires bib-changed. */
  startWatching(): void {
    if (this.watcher) return;
    this.watcher = chokidar.watch([], { ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 } });
    const handler = (file: string) => {
      void (async () => {
        const abs = path.resolve(file);
        try {
          const st = await fs.stat(abs);
          if (this.selfWrites.get(abs) === st.mtimeMs) return;
        } catch {
          /* deleted: still a change */
        }
        this.invalidate(abs);
        this.host.onBibChanged();
      })();
    };
    this.watcher.on('change', handler).on('add', handler).on('unlink', handler);
    void this.refreshWatch();
  }

  /** Re-resolve the watched set from front matter (call when the document changes). */
  refreshWatch(): Promise<void> {
    if (!this.watcher) return Promise.resolve();
    this.refreshing = this.refreshing.then(async () => {
      let want: string[];
      try {
        want = await this.files();
      } catch {
        return;
      }
      const set = new Set(want);
      const w = this.watcher;
      if (!w) return;
      for (const f of this.watched) if (!set.has(f)) w.unwatch(f);
      for (const f of set) if (!this.watched.has(f)) w.add(f);
      this.watched = set;
    });
    return this.refreshing;
  }

  async close(): Promise<void> {
    const w = this.watcher;
    this.watcher = undefined;
    await this.refreshing.catch(() => {});
    await w?.close();
  }

  private invalidate(file?: string): void {
    if (file) this.fileCache.delete(file);
    else this.fileCache.clear();
    this.renderCache.clear();
  }

  private async noteWrite(file: string): Promise<void> {
    try {
      this.selfWrites.set(path.resolve(file), (await fs.stat(file)).mtimeMs);
    } catch {
      /* ignore */
    }
  }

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
    await this.noteWrite(file);
    this.invalidate();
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
    await this.noteWrite(found.file);
    this.invalidate();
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
    await this.noteWrite(found.file);
    this.invalidate();
    this.host.onBibChanged();
    return this.entries();
  }

  // ------------------------------------------------------------------ network

  /** Every key already used in the bibliography files (parsed entries plus a raw scan of the .bib text). */
  private async takenKeys(): Promise<Set<string>> {
    const keys = new Set<string>();
    try {
      for (const e of await this.entries()) keys.add(e.id);
    } catch {
      /* unreadable file: fall back to the raw scan */
    }
    for (const f of await this.files()) {
      if (!/\.(bib|bibtex|biblatex)$/i.test(f)) continue;
      for (const s of scanBibtex(normalizeEol(await this.readText(f)))) keys.add(s.key);
    }
    return keys;
  }

  /** Crossref search. Never throws for network problems: returns `{ results: [], error }` instead. */
  async search(q: string): Promise<{ results: SearchResult[]; error?: string }> {
    if (!q.trim()) return { results: [] };
    let data: any;
    try {
      const url =
        'https://api.crossref.org/works?rows=8&select=DOI,title,author,editor,issued,container-title,type,volume,issue,page,publisher,URL&query=' +
        encodeURIComponent(q.trim());
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Crossref returned ${res.status}`);
      data = await res.json();
    } catch (e) {
      const err = e as Error;
      const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError';
      return { results: [], error: `Crossref search failed (${timedOut ? 'timed out' : 'offline?'}): ${err.message}` };
    }
    const items: any[] = Array.isArray(data?.message?.items) ? data.message.items : [];
    const taken = await this.takenKeys();
    return {
      results: items.map((it) => {
        const key = uniqueKey(crossrefKeyBase(it), taken);
        taken.add(key); // results are unique among themselves as well
        return {
          title: clean(it.title?.[0]),
          authors: (it.author ?? []).map((a: any) => [a.given, a.family].filter(Boolean).join(' ') || a.name || ''),
          year: it.issued?.['date-parts']?.[0]?.[0] ?? null,
          doi: it.DOI ?? '',
          container: clean(it['container-title']?.[0]),
          bibtex: crossrefToBibtex(it, key),
        };
      }),
    };
  }

  /** BibTeX for a DOI (doi.org content negotiation), re-keyed to a unique authorYEAR key. */
  async bibtexFromDoi(doi: string): Promise<string> {
    const id = doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:/i, '');
    let text: string;
    try {
      const res = await fetch(`https://doi.org/${encodeURI(id)}`, {
        headers: { 'User-Agent': UA, Accept: 'application/x-bibtex' },
        redirect: 'follow',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`doi.org returned ${res.status}`);
      text = (await res.text()).trim();
      if (!text.startsWith('@')) throw new Error('response was not BibTeX');
    } catch (e) {
      throw new HttpError(502, `DOI lookup failed (offline?): ${(e as Error).message}`);
    }
    const span = scanBibtex(text)[0];
    if (!span) return text + '\n';
    const entry = text.slice(span.start, span.end);
    const key = uniqueKey(keyBase(entry, span.key), await this.takenKeys());
    return rekey(entry, span.key, key) + '\n';
  }

  // ------------------------------------------------------------------ entries from a reference library

  /** Entries that came from a library: source id (e.g. `users/1/items/ABCD1234`) → citation key. */
  async sourcedKeys(field = 'zotero'): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const re = new RegExp(`\\b${field}\\s*=\\s*[{"]\\s*([^}"\\s]+)`, 'i');
    for (const f of await this.files()) {
      if (!/\.(bib|bibtex|biblatex)$/i.test(f)) continue;
      const text = normalizeEol(await this.readText(f));
      for (const s of scanBibtex(text)) {
        const m = re.exec(text.slice(s.start, s.end));
        if (m) out.set(m[1], s.key);
      }
    }
    return out;
  }

  /**
   * Add a library item's BibTeX under a new unique key (its own `citationKey` if it has one, else
   * authorYEAR), tagged with `field = {source}` so it is found again. An item already imported, or
   * an entry with the same DOI, is reused instead.
   */
  async importEntry(bibtex: string, opts: { source: string; field?: string; citationKey?: string; doi?: string }): Promise<{ key: string; added: boolean }> {
    const field = opts.field ?? 'zotero';
    const known = (await this.sourcedKeys(field)).get(opts.source);
    if (known) return { key: known, added: false };
    const doi = opts.doi?.trim().toLowerCase();
    if (doi) {
      const same = (await this.entries()).find((e) => String(e.DOI ?? '').trim().toLowerCase() === doi);
      if (same) return { key: same.id, added: false };
    }
    const span = scanBibtex(bibtex)[0];
    if (!span) throw new HttpError(502, 'the library returned no BibTeX entry');
    const own = opts.citationKey && /^[\w][\w:.#$%&\-+?<>~/]*$/.test(opts.citationKey) ? opts.citationKey : '';
    const key = uniqueKey(own || keyBase(bibtex.slice(span.start, span.end), span.key), await this.takenKeys());
    await this.add(tagEntry(rekey(bibtex.slice(span.start, span.end), span.key, key), field, opts.source));
    return { key, added: true };
  }

  /** A field of an entry as written in the .bib (outer braces / quotes removed), or '' . */
  async rawField(key: string, field: string): Promise<string> {
    const found = await this.locate(key);
    if (!found) return '';
    return fieldValue(normalizeEol(found.text).slice(found.span.start, found.span.end), field);
  }

  /** Tag an entry with `field = {source}` (it now has a copy in a library). */
  async tagSource(key: string, source: string, field = 'zotero'): Promise<void> {
    const found = await this.locate(key);
    if (!found) throw new HttpError(404, `reference "${key}" not found`);
    await this.update(key, tagEntry(normalizeEol(found.text).slice(found.span.start, found.span.end), field, source));
  }

  /** Replace an imported entry with the library's current BibTeX, keeping its key and tag. False if unchanged. */
  async refreshEntry(key: string, bibtex: string, source: string, field = 'zotero'): Promise<boolean> {
    const span = scanBibtex(bibtex)[0];
    const found = await this.locate(key);
    if (!span || !found) return false;
    const next = tagEntry(rekey(bibtex.slice(span.start, span.end), span.key, key), field, source);
    const cur = normalizeEol(found.text).slice(found.span.start, found.span.end);
    if (cur.trim() === normalizeEol(next).trim()) return false;
    await this.update(key, next);
    return true;
  }

  // ------------------------------------------------------------------ citations

  async renderCitations(req: RenderCitationsRequest): Promise<RenderCitationsResponse> {
    const cites = req.cites ?? [];
    const meta = await this.host.getMeta();
    const files = (await this.files()).filter((f) => existsSync(f));
    const mtimes = await Promise.all(files.map(async (f) => (await fs.stat(f)).mtimeMs));
    const csl = typeof meta.csl === 'string' ? (/^https?:/.test(meta.csl) ? meta.csl : path.resolve(this.host.docDir, meta.csl)) : '';
    // `nocite` (e.g. '@*') adds uncited entries to the list, as in the export.
    const nocite = typeof meta.nocite === 'string' ? meta.nocite.replace(/\s+/g, ' ').trim() : '';
    const cacheKey = JSON.stringify([files, mtimes, csl, nocite, cites]);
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
      ...(nocite ? [`nocite: ${JSON.stringify(nocite)}`] : []),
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
