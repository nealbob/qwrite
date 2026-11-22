/**
 * An editable view of a Pandoc citation: one style for the whole citation and,
 * per reference, a prefix and a suffix (the suffix holds the locator, e.g.
 * "p. 33"). Pure; converts to and from the `cite` node's data.
 *
 *   paren   [see @a, p. 3; @b]   (see A 2020, p. 3; B 2019)
 *   intext  @a [p. 3; @b]        A (2020, p. 3; B 2019)
 *   year    [-@a, p. 3]          (2020, p. 3)
 */
import type { PandocInline } from '@qwrite/core/types';
import { stringify, textToInlines } from '../pandoc/text';

export type CiteStyle = 'paren' | 'intext' | 'year';

export const CITE_STYLES: Array<{ id: CiteStyle; label: string; hint: string }> = [
  { id: 'paren', label: '(Author Year)', hint: 'In brackets: [@key]' },
  { id: 'intext', label: 'Author (Year)', hint: 'Author in the text: @key' },
  { id: 'year', label: '(Year)', hint: 'Year only: [-@key]' },
];

export interface CiteItem {
  key: string;
  /** Text before the reference, e.g. "see". Not shown for the first reference of an Author (Year) citation. */
  prefix: string;
  /** Text after the reference, without the leading comma, e.g. "p. 33" or "chap. 2, emphasis added". */
  suffix: string;
  /** The original inlines, kept (with any formatting) while the text is unchanged. */
  orig?: { prefix: PandocInline[]; suffix: PandocInline[] };
}

export interface CiteModel {
  style: CiteStyle;
  items: CiteItem[];
}

export interface PandocCitation {
  citationId: string;
  citationPrefix: PandocInline[];
  citationSuffix: PandocInline[];
  citationMode: { t: 'NormalCitation' | 'AuthorInText' | 'SuppressAuthor' };
  citationNoteNum: number;
  citationHash: number;
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
const stripComma = (s: string) => s.replace(/^\s*,\s*/, '');

export function parseCite(data: unknown): CiteModel {
  // (not derived.ts's citeData: schema.ts imports this module, and derived.ts imports schema.ts)
  const cs = ((data as unknown[] | undefined)?.[0] ?? []) as PandocCitation[];
  const modes = cs.map((c) => c.citationMode?.t);
  const style: CiteStyle = modes[0] === 'AuthorInText' ? 'intext' : modes.length && modes.every((m) => m === 'SuppressAuthor') ? 'year' : 'paren';
  return {
    style,
    items: cs.map((c) => ({
      key: c.citationId,
      prefix: tidy(stringify(c.citationPrefix)),
      suffix: stripComma(tidy(stringify(c.citationSuffix))),
      orig: { prefix: c.citationPrefix ?? [], suffix: c.citationSuffix ?? [] },
    })),
  };
}

/** Is the reference written right after `@key`, outside brackets (Author (Year))? */
const isInText = (m: CiteModel, i: number) => m.style === 'intext' && i === 0;

/** The suffix text as Pandoc keeps it: ", p. 33" inside brackets, "p. 33" after an in-text key. */
function suffixText(m: CiteModel, i: number): string {
  const s = tidy(m.items[i].suffix);
  if (!s) return '';
  if (isInText(m, i)) return s;
  return s.startsWith(',') ? s : `, ${s}`;
}

function prefixText(m: CiteModel, i: number): string {
  return isInText(m, i) ? '' : tidy(m.items[i].prefix);
}

/** Inlines for some text, reusing the original ones (and their formatting) when the text is the same. */
function inlinesFor(text: string, orig: PandocInline[] | undefined): PandocInline[] {
  if (!text) return [];
  if (orig && tidy(stringify(orig)) === text) return orig;
  return textToInlines(text);
}

export function buildCitations(m: CiteModel): PandocCitation[] {
  return m.items.map((it, i) => ({
    citationId: it.key,
    citationPrefix: inlinesFor(prefixText(m, i), it.orig?.prefix),
    citationSuffix: inlinesFor(suffixText(m, i), it.orig?.suffix),
    citationMode: { t: isInText(m, i) ? 'AuthorInText' : m.style === 'year' ? 'SuppressAuthor' : 'NormalCitation' },
    citationNoteNum: 0,
    citationHash: 0,
  }));
}

/** `@key`, or `@{key}` when the key has characters a bare key cannot end with or contain. */
export function keyRef(key: string): string {
  return /^[\w][\w:.#$%&\-+?<>~/]*$/.test(key) && /[\w/]$/.test(key) ? `@${key}` : `@{${key}}`;
}

/**
 * The citation as Pandoc markdown (as Pandoc's writer has it, for plain prefixes and suffixes).
 * Used for the preview and as the node's source text; on apply the editor asks Pandoc itself.
 */
export function citeMarkdown(m: CiteModel): string {
  const one = (i: number) => {
    const p = prefixText(m, i);
    const s = suffixText(m, i);
    const k = (m.style === 'year' ? '-' : '') + keyRef(m.items[i].key);
    return [p, k + (s ? (s.startsWith(',') ? s : ' ' + s) : '')].filter(Boolean).join(' ');
  };
  if (!m.items.length) return '';
  if (m.style === 'intext') {
    const inside = [suffixText(m, 0), ...m.items.slice(1).map((_, j) => one(j + 1))].filter(Boolean).join('; ');
    return keyRef(m.items[0].key) + (inside ? ` [${inside}]` : '');
  }
  return `[${m.items.map((_, i) => one(i)).join('; ')}]`;
}

const PART_KEY = /(^|\s)(-?)@(\{[^}]+\}|[\w](?:[\w:.#$%&\-+?<>~/]*[\w/])?)/g;

/**
 * Read the inside of a bracketed citation as typed, e.g. `see @a, p. 3; -@b`. Every `;`-separated
 * part needs exactly one key. Null if it is not a citation, or mixes year-only and other references.
 */
export function parseBracketCitation(inner: string): CiteModel | null {
  const parts = inner.split(';').map((p) => p.trim());
  if (!parts.length || parts.some((p) => !p)) return null;
  const items: CiteItem[] = [];
  const dashes: boolean[] = [];
  for (const p of parts) {
    const ms = [...p.matchAll(PART_KEY)];
    if (ms.length !== 1) return null;
    const m = ms[0];
    const at = m.index! + m[1].length;
    const key = m[3].startsWith('{') ? m[3].slice(1, -1) : m[3];
    items.push({ key, prefix: tidy(p.slice(0, at)), suffix: stripComma(tidy(p.slice(at + m[0].length - m[1].length))) });
    dashes.push(m[2] === '-');
  }
  if (dashes.some(Boolean) && !dashes.every(Boolean)) return null;
  return { style: dashes[0] ? 'year' : 'paren', items };
}

/** The next style in the cycle (Author Year) → Author (Year) → (Year). */
export function nextStyle(s: CiteStyle): CiteStyle {
  return s === 'paren' ? 'intext' : s === 'intext' ? 'year' : 'paren';
}

/** Data for a `cite` node: the citations and their source text as inlines. */
export function citeNodeData(m: CiteModel, markdown = citeMarkdown(m)): [PandocCitation[], PandocInline[]] {
  return [buildCitations(m), textToInlines(markdown.replace(/\s+/g, ' ').trim())];
}
