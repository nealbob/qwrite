/**
 * AST equivalence for the post-save safety check: after a block has been
 * written (reconciled with the original, or by the table writer) it is parsed
 * again and compared with the AST the editor asked for. Differences that
 * never matter for a document are normalised away:
 * - runs of Str/Space/SoftBreak are compared as text with single spaces
 *   (Pandoc's tokenisation and soft line breaks are formatting);
 * - leading/trailing spaces of a Plain/Para/Header;
 * - citation note numbers and hashes (assigned by position);
 * - table ColSpec widths (in markdown they are derived from dash counts:
 *   formatting, not content; explicit widths live in `tbl-colwidths`).
 */
import type { PandocBlock } from '@qwrite/core';

type Json = unknown;

function canonInlines(xs: any[]): Json[] {
  const out: Json[] = [];
  let text: string | null = null;
  const flush = () => {
    if (text !== null) out.push({ t: 'Text', c: text });
    text = null;
  };
  for (const x of xs) {
    if (x && (x.t === 'Str' || x.t === 'Space' || x.t === 'SoftBreak')) {
      const s = x.t === 'Str' ? x.c : ' ';
      text = (text ?? '') + s;
      continue;
    }
    flush();
    out.push(canon(x));
  }
  flush();
  // collapse whitespace runs inside text items
  return out.map((o: any) => (o.t === 'Text' ? { t: 'Text', c: o.c.replace(/ {2,}/g, ' ') } : o));
}

function trimEdges(xs: Json[]): Json[] {
  const arr = xs.slice();
  const first = arr[0] as any;
  if (first?.t === 'Text') {
    const c = first.c.replace(/^ +/, '');
    if (c) arr[0] = { t: 'Text', c };
    else arr.shift();
  }
  const last = arr[arr.length - 1] as any;
  if (last?.t === 'Text') {
    const c = last.c.replace(/ +$/, '');
    if (c) arr[arr.length - 1] = { t: 'Text', c };
    else arr.pop();
  }
  return arr;
}

const INLINE_LIST_HOLDERS = new Set(['Emph', 'Strong', 'Strikeout', 'Underline', 'Superscript', 'Subscript', 'SmallCaps']);

export function canon(x: any): Json {
  if (Array.isArray(x)) {
    if (x.length && x.every((y) => y && typeof y === 'object' && typeof y.t === 'string') && x.some((y) => y.t === 'Str' || y.t === 'Space' || y.t === 'SoftBreak'))
      return canonInlines(x);
    return x.map(canon);
  }
  if (!x || typeof x !== 'object') return x;
  if ('citationId' in x)
    return { ...x, citationNoteNum: 0, citationHash: 0, citationPrefix: canon(x.citationPrefix), citationSuffix: canon(x.citationSuffix) };
  switch (x.t) {
    case 'Plain':
    case 'Para':
      return { t: x.t, c: trimEdges(canonInlines(x.c)) };
    case 'Header':
      return { t: 'Header', c: [x.c[0], x.c[1], trimEdges(canonInlines(x.c[2]))] };
    case 'Table': {
      const c = x.c.slice();
      c[2] = c[2].map((cs: any) => [cs[0], { t: 'ColWidthDefault' }]);
      return { t: 'Table', c: canon(c) };
    }
    default:
      if (INLINE_LIST_HOLDERS.has(x.t)) return { t: x.t, c: canonInlines(x.c) };
  }
  const out: Record<string, Json> = {};
  for (const k of Object.keys(x)) out[k] = canon(x[k]);
  return out;
}

export function canonJson(x: unknown): string {
  return JSON.stringify(canon(x));
}

export function astEquivalent(a: PandocBlock[], b: PandocBlock[]): boolean {
  return canonJson(a) === canonJson(b);
}

/** All Table blocks in document order (nested ones included). */
export function tablesIn(x: unknown, out: PandocBlock[] = []): PandocBlock[] {
  if (Array.isArray(x)) for (const y of x) tablesIn(y, out);
  else if (x && typeof x === 'object') {
    const o = x as PandocBlock;
    if (o.t === 'Table') {
      out.push(o);
      return out;
    }
    for (const v of Object.values(o)) tablesIn(v, out);
  }
  return out;
}

/** Replace Table blocks (document order) with the blocks `f` returns. */
export function mapTables(x: any, f: (t: PandocBlock, i: number) => PandocBlock, counter = { i: 0 }): any {
  if (Array.isArray(x)) return x.map((y) => mapTables(y, f, counter));
  if (x && typeof x === 'object') {
    if (x.t === 'Table') return f(x, counter.i++);
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(x)) out[k] = mapTables(x[k], f, counter);
    return out;
  }
  return x;
}

/** Remove qw-comment spans (keeping their content) so ASTs compare without comment ids. */
export function unwrapComments(x: any): any {
  if (Array.isArray(x)) {
    const out: any[] = [];
    for (const y of x) {
      if (y && y.t === 'Span' && Array.isArray(y.c?.[0]?.[1]) && y.c[0][1].includes('qw-comment')) out.push(...unwrapComments(y.c[1]));
      else out.push(unwrapComments(y));
    }
    return out;
  }
  if (x && typeof x === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(x)) o[k] = unwrapComments(x[k]);
    return o;
  }
  return x;
}
