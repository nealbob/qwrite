import type { CommentEntry, CommentThread } from './types.js';
import { COMMENT_SPAN_ATTR, COMMENT_SPAN_CLASS } from './types.js';
import { overlapsAny, protectedRanges } from './scan.js';

/*
 * CriticMarkup comment threads:
 *   {==anchor==}{>>@author to @to (date) #id: body<<}{>>@author (date): reply<<}
 * The anchor is optional (point comment). Entries must be directly adjacent.
 */

const ENTRY_META_RE =
  /^[ \t]*@([^\n]+?)(?:[ \t]+to[ \t]+@([^\n]+?))?(?:[ \t]+\(([^()\n]*)\))?(?:[ \t]+#([A-Za-z0-9_-]+))?: ?([\s\S]*)$/;

interface RawEntry {
  entry: CommentEntry;
  id?: string;
}

function parseEntry(content: string): RawEntry {
  const m = ENTRY_META_RE.exec(content);
  if (!m) return { entry: { author: 'unknown', body: content } };
  const entry: CommentEntry = { author: m[1].trim(), body: m[5] };
  if (m[2] !== undefined) entry.to = m[2].trim();
  if (m[3] !== undefined) entry.date = m[3].trim();
  return { entry, id: m[4] };
}

function sanitizeBody(body: string): string {
  return body.replace(/\r\n|\r|\n/g, ' ').replace(/<<\}/g, '<< }');
}

function stripAt(name: string): string {
  return name.replace(/^@+/, '').replace(/[\r\n]+/g, ' ').trim() || 'unknown';
}

function formatEntry(e: CommentEntry, id?: string): string {
  let meta = '@' + stripAt(e.author);
  if (e.to) meta += ' to @' + stripAt(e.to);
  if (e.date) meta += ` (${e.date.replace(/[()\r\n]/g, '')})`;
  if (id) meta += ` #${id}`;
  return `{>>${meta}: ${sanitizeBody(e.body)}<<}`;
}

/** The CriticMarkup text for a thread. */
export function formatThread(thread: CommentThread): string {
  let s = thread.anchor !== '' ? `{==${thread.anchor.replace(/==\}/g, '== }')}==}` : '';
  thread.entries.forEach((e, i) => {
    s += formatEntry(e, i === 0 ? thread.id : undefined);
  });
  if (thread.entries.length === 0) s += formatEntry({ author: 'unknown', body: '' }, thread.id);
  return s;
}

/** Next free id of the form c<n>. */
export function newCommentId(existing: Iterable<string>): string {
  let max = 0;
  const seen = new Set<string>();
  for (const id of existing) {
    seen.add(id);
    const m = /^c(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  let n = max + 1;
  while (seen.has(`c${n}`)) n++;
  return `c${n}`;
}

function nextUnprotected(
  text: string,
  needle: string,
  from: number,
  prot: Array<[number, number]>,
): number {
  let p = from;
  for (;;) {
    p = text.indexOf(needle, p);
    if (p < 0) return -1;
    if (!overlapsAny(prot, p, p + needle.length)) return p;
    p++;
  }
}

/** Parse all comment threads (ignoring code, inline code and front matter). */
export function parseComments(text: string): CommentThread[] {
  const prot = protectedRanges(text);
  const threads: CommentThread[] = [];
  const pendingIds: Array<{ t: CommentThread; id?: string }> = [];
  let pos = 0;
  for (;;) {
    const a = nextUnprotected(text, '{==', pos, prot);
    const c = nextUnprotected(text, '{>>', pos, prot);
    if (a < 0 && c < 0) break;
    let start: number;
    let anchor = '';
    let entriesFrom: number;
    if (a >= 0 && (c < 0 || a < c)) {
      const close = nextUnprotected(text, '==}', a + 3, prot);
      if (close < 0 || !text.startsWith('{>>', close + 3)) {
        pos = a + 3;
        continue;
      }
      start = a;
      anchor = text.slice(a + 3, close);
      entriesFrom = close + 3;
    } else {
      start = c;
      entriesFrom = c;
    }
    const raws: RawEntry[] = [];
    let p = entriesFrom;
    while (text.startsWith('{>>', p)) {
      const close = text.indexOf('<<}', p + 3);
      if (close < 0) break;
      raws.push(parseEntry(text.slice(p + 3, close)));
      p = close + 3;
    }
    if (raws.length === 0) {
      pos = start + 3;
      continue;
    }
    const t: CommentThread = { id: '', anchor, entries: raws.map((r) => r.entry), start, end: p };
    threads.push(t);
    pendingIds.push({ t, id: raws[0].id });
    pos = p;
  }
  // Assign ids: explicit first, then generated for missing or duplicate ones.
  const used = new Set<string>();
  const needs: CommentThread[] = [];
  for (const { t, id } of pendingIds) {
    if (id && !used.has(id)) {
      t.id = id;
      used.add(id);
    } else needs.push(t);
  }
  for (const t of needs) {
    t.id = newCommentId(used);
    used.add(t.id);
  }
  return threads;
}

function spanFor(t: CommentThread): string {
  return `[${t.anchor}]{.${COMMENT_SPAN_CLASS} ${COMMENT_SPAN_ATTR}="${t.id}"}`;
}

/** Replace comment markup with Pandoc spans (see ARCHITECTURE.md). */
export function commentsToSpans(text: string): { text: string; threads: CommentThread[] } {
  const threads = parseComments(text);
  let out = '';
  let pos = 0;
  for (const t of threads) {
    out += text.slice(pos, t.start) + spanFor(t);
    pos = t.end;
  }
  out += text.slice(pos);
  return { text: out, threads };
}

// --- span scanning ---------------------------------------------------------

/** Index of the ']' matching the '[' at `open`, or -1. Skips escapes and code. */
function matchBracket(text: string, open: number, codeEnds: Map<number, number>): number {
  let depth = 0;
  for (let p = open; p < text.length; p++) {
    const ch = text[p];
    if (ch === '\\') {
      p++;
      continue;
    }
    const ce = codeEnds.get(p);
    if (ce !== undefined && p !== open) {
      p = ce - 1;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      // a blank line ends the paragraph
      let k = p + (ch === '\r' && text[p + 1] === '\n' ? 2 : 1);
      while (text[k] === ' ' || text[k] === '\t') k++;
      if (k >= text.length || text[k] === '\n' || text[k] === '\r') return -1;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return p;
    }
  }
  return -1;
}

/** Index of the '}' closing an attribute block starting at `open` ('{'), or -1. */
function matchBrace(text: string, open: number): number {
  let quote = '';
  for (let p = open + 1; p < text.length; p++) {
    const ch = text[p];
    if (quote) {
      if (ch === '\\') p++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '}') return p;
    else if (ch === '{' || ch === '\n' || ch === '\r') return -1;
  }
  return -1;
}

interface Attrs {
  id: string;
  classes: string[];
  kv: Record<string, string>;
}

function parseAttrs(s: string): Attrs {
  const res: Attrs = { id: '', classes: [], kv: {} };
  const re = /\s*(?:\.([^\s}"'=]+)|#([^\s}"'=]+)|([^\s=}"']+)=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s}"']*))|(\S+))/gy;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null && m[0] !== '') {
    if (m[1]) res.classes.push(m[1]);
    else if (m[2]) res.id = m[2];
    else if (m[3]) {
      const v = m[4] ?? m[5] ?? m[6] ?? '';
      res.kv[m[3]] = v.replace(/\\(.)/g, '$1');
    }
  }
  return res;
}

/**
 * Inverse of commentsToSpans, applied to Pandoc's markdown output: each
 * `[anchor]{.qw-comment cid="cN"}` becomes the thread's CriticMarkup with the
 * span content as the anchor; an empty span becomes a point comment. A span
 * whose cid has no thread is unwrapped.
 */
export function spansToComments(text: string, threads: Record<string, CommentThread>): string {
  const prot = protectedRanges(text);
  const codeEnds = new Map<number, number>();
  for (const [s, e] of prot) codeEnds.set(s, e);
  return convert(text, 0, text.length, threads, codeEnds);
}

function convert(
  text: string,
  from: number,
  to: number,
  threads: Record<string, CommentThread>,
  codeEnds: Map<number, number>,
): string {
  let out = '';
  let p = from;
  let copyFrom = from;
  while (p < to) {
    const ce = codeEnds.get(p);
    if (ce !== undefined) {
      p = Math.max(ce, p + 1);
      continue;
    }
    const ch = text[p];
    if (ch === '\\') {
      p += 2;
      continue;
    }
    if (ch === '[') {
      const close = matchBracket(text, p, codeEnds);
      if (close > 0 && close < to && text[close + 1] === '{') {
        const braceEnd = matchBrace(text, close + 1);
        if (braceEnd > 0 && braceEnd < to) {
          const attrs = parseAttrs(text.slice(close + 2, braceEnd));
          if (attrs.classes.includes(COMMENT_SPAN_CLASS)) {
            const cid = attrs.kv[COMMENT_SPAN_ATTR] ?? '';
            const inner = convert(text, p + 1, close, threads, codeEnds);
            out += text.slice(copyFrom, p);
            const t = cid ? threads[cid] : undefined;
            out += t ? formatThread({ ...t, id: cid, anchor: inner }) : inner;
            p = braceEnd + 1;
            copyFrom = p;
            continue;
          }
        }
      }
    }
    p++;
  }
  out += text.slice(copyFrom, Math.min(to, text.length));
  return out;
}

// --- editing ---------------------------------------------------------------

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Wrap the nth occurrence (1-based; default and values < 1 mean the first)
 * of `anchorText` in comment markup. Occurrences in code, front matter or
 * existing comment markup are skipped. If the exact text is not found, a
 * match that differs only in whitespace (e.g. a line wrap) is accepted.
 */
export function addComment(
  text: string,
  opts: { anchorText: string; occurrence?: number; author: string; to?: string; body: string; date?: string },
): { text: string; id: string } {
  if (!opts.anchorText) throw new Error('addComment: anchorText must not be empty');
  const threads = parseComments(text);
  const blocked: Array<[number, number]> = [...protectedRanges(text), ...threads.map((t) => [t.start, t.end] as [number, number])].sort(
    (a, b) => a[0] - b[0],
  );
  const wanted = Math.max(1, Math.floor(opts.occurrence ?? 1));
  const find = (re: RegExp): [number, number] | null => {
    let count = 0;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const s = m.index;
      const e = s + m[0].length;
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      if (!overlapsAnySlow(blocked, s, e)) {
        count++;
        if (count === wanted) return [s, e];
      }
      re.lastIndex = s + 1;
    }
    return null;
  };
  let hit = find(new RegExp(escapeRe(opts.anchorText), 'g'));
  if (!hit) {
    const parts = opts.anchorText.trim().split(/\s+/).map(escapeRe);
    if (parts.length > 1 || parts[0] !== escapeRe(opts.anchorText)) {
      hit = find(new RegExp(parts.join('(?:[ \\t]+|[ \\t]*(?:\\r\\n|\\r|\\n)[ \\t]*)'), 'g'));
    }
  }
  if (!hit) throw new Error(`addComment: anchor text not found: ${JSON.stringify(opts.anchorText)}`);
  const id = newCommentId(threads.map((t) => t.id));
  const entry: CommentEntry = {
    author: opts.author,
    body: opts.body,
    date: opts.date ?? new Date().toISOString().slice(0, 16),
  };
  if (opts.to) entry.to = opts.to;
  const markup = formatThread({ id, anchor: text.slice(hit[0], hit[1]), entries: [entry], start: 0, end: 0 });
  return { text: text.slice(0, hit[0]) + markup + text.slice(hit[1]), id };
}

function overlapsAnySlow(ranges: Array<[number, number]>, s: number, e: number): boolean {
  for (const [rs, re] of ranges) if (rs < e && re > s) return true;
  return false;
}

function findThread(text: string, id: string): CommentThread {
  const t = parseComments(text).find((x) => x.id === id);
  if (!t) throw new Error(`comment thread not found: ${id}`);
  return t;
}

/** Append a reply entry to thread `id`. Throws if it does not exist. */
export function replyComment(text: string, id: string, entry: CommentEntry): string {
  const t = findThread(text, id);
  const e: CommentEntry = { ...entry, date: entry.date ?? new Date().toISOString().slice(0, 16) };
  return text.slice(0, t.end) + formatEntry(e) + text.slice(t.end);
}

/** Remove thread `id`'s markup, keeping its anchor text. Throws if missing. */
export function resolveComment(text: string, id: string): string {
  const t = findThread(text, id);
  return text.slice(0, t.start) + t.anchor + text.slice(t.end);
}

/** Resolve every comment (keeps anchor text). */
export function stripComments(text: string): string {
  const threads = parseComments(text);
  let out = '';
  let pos = 0;
  for (const t of threads) {
    out += text.slice(pos, t.start) + t.anchor;
    pos = t.end;
  }
  return out + text.slice(pos);
}

// --- stripping with an offset map ------------------------------------------

interface Piece {
  /** Start and end offsets in the stripped text. */
  s: number;
  e: number;
  /** Offset of the piece start in the original text. */
  o: number;
}

/**
 * Like stripComments (all comment markup removed, anchor text kept, nested
 * markup inside an anchor removed too), but also returns a map from offsets
 * in the stripped text back to the original text.
 *
 * `toOriginal(offset, bias)` is exact for every offset that falls inside
 * prose or inside an anchor. At a boundary where markup was removed the
 * stripped offset has several original positions (before `{==`, inside the
 * anchor, after the closing `==}` and the entries): `bias: 'start'` (default)
 * picks the LAST of them, i.e. just after markup that precedes the offset,
 * for use as the start of a range; `bias: 'end'` picks the FIRST, i.e. just
 * before markup that follows, for use as the end of a range. Mapping a
 * range [s, e) as [toOriginal(s,'start'), toOriginal(e,'end')) therefore never
 * swallows markup adjacent to the range, while a range wholly inside an
 * anchor stays inside the `{==...==}`. Offsets are clamped to the text.
 */
export function stripCommentsWithMap(text: string): {
  text: string;
  toOriginal(offset: number, bias?: 'start' | 'end'): number;
} {
  const pieces: Piece[] = [];
  let out = '';
  const walk = (src: string, base: number): void => {
    let pos = 0;
    const plain = (from: number, to: number) => {
      pieces.push({ s: out.length, e: out.length + (to - from), o: base + from });
      out += src.slice(from, to);
    };
    for (const t of parseComments(src)) {
      plain(pos, t.start);
      if (t.anchor !== '') walk(t.anchor, base + t.start + 3);
      pos = t.end;
    }
    plain(pos, src.length);
  };
  walk(text, 0);
  const total = out.length;
  const toOriginal = (offset: number, bias: 'start' | 'end' = 'start'): number => {
    const x = Math.max(0, Math.min(total, offset));
    let lo = 0;
    let hi = pieces.length - 1;
    let first = pieces.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pieces[mid].e >= x) {
        first = mid;
        hi = mid - 1;
      } else lo = mid + 1;
    }
    let best = -1;
    for (let k = first; k < pieces.length && pieces[k].s <= x; k++) {
      const c = pieces[k].o + (x - pieces[k].s);
      if (best < 0 || (bias === 'start' ? c > best : c < best)) best = c;
    }
    return best < 0 ? text.length : best;
  };
  return { text: out, toOriginal };
}
