/**
 * Quarto shortcodes (`{{< meta title >}}`, `{{< pagebreak >}}`, ...).
 *
 * Pandoc has no notion of them: they arrive as plain `Str` runs
 * (`{{<`, `meta`, `title`, `>}}`, with trailing punctuation glued to the last
 * one). The editor recognises such a run and keeps the original inlines in the
 * node, so converting back yields exactly what Pandoc produced.
 */
import type { PandocInline } from '@qwrite/core/types';

export interface ShortcodeMatch {
  /** Number of input inlines the match consumed (from the start index). */
  consumed: number;
  /** Text of the first Str before `{{<`. */
  prefix: string;
  /** Text of the last Str after `>}}`. */
  suffix: string;
  /** The shortcode as written, e.g. `{{< meta title >}}` (runs of spaces collapsed). */
  text: string;
  /** The original inlines, trimmed to the shortcode itself. */
  orig: PandocInline[];
}

const MAX_TOKENS = 80;

/** Recognise a shortcode starting in `inlines[i]` (which must be a Str containing `{{<`). */
export function matchShortcode(inlines: PandocInline[], i: number): ShortcodeMatch | null {
  const first = inlines[i];
  if (!first || first.t !== 'Str') return null;
  const at = first.c.indexOf('{{<');
  if (at < 0 || first.c[at - 1] === '{') return null; // `{{{<` is Quarto's escape
  let text = '';
  const orig: PandocInline[] = [];
  for (let j = i; j < inlines.length && j < i + MAX_TOKENS; j++) {
    const x = inlines[j];
    let piece: string;
    if (x.t === 'Str') piece = j === i ? x.c.slice(at) : x.c;
    else if (x.t === 'Space' || x.t === 'SoftBreak') piece = ' ';
    else return null;
    const before = text.length;
    text += piece;
    const end = text.indexOf('>}}', 3);
    if (end < 0) {
      orig.push(x.t === 'Str' && j === i ? { t: 'Str', c: piece } : x);
      continue;
    }
    const stop = end + 3;
    const suffix = text.slice(stop);
    if (suffix.startsWith('}')) return null; // `>}}}`: escaped
    const keep = piece.slice(0, stop - before);
    orig.push(x.t === 'Str' ? { t: 'Str', c: keep } : x);
    return { consumed: j - i + 1, prefix: first.c.slice(0, at), suffix, text: text.slice(0, stop), orig };
  }
  return null;
}

/** Parse `{{< name args >}}`. */
export function parseShortcode(text: string): { name: string; args: string[] } {
  const inner = text.replace(/^\{\{<\s*/, '').replace(/\s*>\}\}$/, '');
  const args: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner))) args.push(m[1] ?? m[2] ?? m[3]);
  return { name: args.shift() ?? '', args };
}

/** The metadata key of a `{{< meta key >}}` shortcode, or null for any other shortcode. */
export function metaKeyOf(text: string): string | null {
  const { name, args } = parseShortcode(text);
  return name === 'meta' && args.length >= 1 ? args[0] : null;
}

// ---------------------------------------------------------------------------
// Metadata lookup

function scalarString(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(scalarString).filter(Boolean).join(', ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (o.name !== undefined) return scalarString(o.name);
    if (o.literal !== undefined) return scalarString(o.literal);
    if (o.family !== undefined || o.given !== undefined) return [o.given, o.family].map(scalarString).filter(Boolean).join(' ');
    if (o.text !== undefined) return scalarString(o.text);
  }
  return '';
}

/** Resolve a dotted key (`title`, `author.name`, `author.1.name`) in the front matter; null when unset. */
export function lookupMeta(meta: Record<string, unknown> | undefined | null, key: string): string | null {
  let cur: unknown = meta;
  for (const part of key.split('.')) {
    if (cur == null) return null;
    if (Array.isArray(cur)) {
      const idx = /^\d+$/.test(part) ? Number(part) - 1 : -1;
      if (idx >= 0) cur = cur[idx];
      else if (cur.length && typeof cur[0] === 'object') {
        // `author.name` over a list of authors: every author's value.
        const vals = cur.map((x) => scalarString((x as Record<string, unknown>)?.[part])).filter(Boolean);
        return vals.length ? vals.join(', ') : null;
      } else return null;
    } else if (typeof cur === 'object') cur = (cur as Record<string, unknown>)[part];
    else return null;
  }
  const s = scalarString(cur);
  return s === '' ? null : s;
}

/** `text` with each `{{< meta key >}}` replaced by its value; unset fields and other shortcodes stay as written. */
export function resolveMetaFields(text: string, meta: Record<string, unknown> | undefined | null): string {
  return text.replace(/\{\{<[\s\S]*?>\}\}/g, (sc) => {
    const key = metaKeyOf(sc);
    return (key !== null ? lookupMeta(meta, key) : null) ?? sc;
  });
}

const NOISE =new Set(['format', 'execute', 'jupyter', 'filters', 'crossref', 'editor', 'engine', 'knitr', 'bibliography', 'csl', 'cite-method', 'toc', 'number-sections', 'from', 'to']);

/** Metadata keys worth offering in "Insert > Document field" (those with a printable value). */
export function metaKeys(meta: Record<string, unknown> | undefined | null): string[] {
  const out: string[] = [];
  const walk = (obj: Record<string, unknown>, prefix: string, depth: number) => {
    for (const [k, v] of Object.entries(obj)) {
      if (depth === 0 && NOISE.has(k)) continue;
      const key = prefix + k;
      if (lookupMeta(obj, k) !== null) out.push(key);
      if (depth < 1 && v && typeof v === 'object' && !Array.isArray(v)) walk(v as Record<string, unknown>, key + '.', depth + 1);
      else if (depth < 1 && Array.isArray(v) && v.length && typeof v[0] === 'object') {
        const sub = new Set<string>();
        for (const item of v) for (const sk of Object.keys((item as object) ?? {})) if (lookupMeta({ x: v }, `x.${sk}`) !== null) sub.add(sk);
        for (const sk of sub) out.push(`${key}.${sk}`);
      }
    }
  };
  if (meta) walk(meta, '', 0);
  return out;
}

// ---------------------------------------------------------------------------
// Editing a field in place

const pathParts = (key: string) => key.split('.').filter(Boolean);

/**
 * The front-matter text a `{{< meta key >}}` field can be edited as, or null when it cannot be edited as
 * text (a list, a mapping, or a path through something that is not one). `key` may index lists, 1-based
 * (`author.1.name`, `author.2.affiliations.1.name`). '' when the field is not set yet but could be.
 */
export function editableMetaValue(meta: Record<string, unknown> | undefined | null, key: string): string | null {
  let cur: unknown = meta ?? {};
  const parts = pathParts(key);
  if (!parts.length) return null;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const last = i === parts.length - 1;
    let next: unknown;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(p) || Number(p) < 1) return null;
      next = cur[Number(p) - 1];
    } else if (cur && typeof cur === 'object') next = (cur as Record<string, unknown>)[p];
    else return null;
    if (next == null) return last || i === 0 ? '' : null;
    if (last) return typeof next === 'string' || typeof next === 'number' ? String(next) : null;
    cur = next;
  }
  return null;
}

/**
 * The new value of the top-level key after setting field `key` to `value` (null removes a top-level key),
 * leaving the rest of that key's value as it was. Null when the path cannot be set.
 */
export function setMetaField(meta: Record<string, unknown> | undefined | null, key: string, value: string | null): { top: string; value: unknown } | null {
  const parts = pathParts(key);
  if (!parts.length) return null;
  const top = parts[0];
  if (parts.length === 1) return { top, value };
  const clone = (v: unknown): unknown => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const root: unknown = clone(meta?.[top]);
  if (root == null || typeof root !== 'object') return null;
  let cur: unknown = root;
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    const last = i === parts.length - 1;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(p) || Number(p) < 1 || Number(p) > cur.length) return null;
      const idx = Number(p) - 1;
      if (last) cur[idx] = value ?? '';
      else cur = cur[idx];
    } else if (cur && typeof cur === 'object') {
      const o = cur as Record<string, unknown>;
      if (last) {
        if (value === null) delete o[p];
        else o[p] = value;
      } else cur = o[p];
    } else return null;
  }
  return { top, value: root };
}
