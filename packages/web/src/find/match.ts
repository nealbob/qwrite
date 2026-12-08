/**
 * Find / replace: the match finding shared by the visual (ProseMirror) and source (CodeMirror) editors.
 * Pure functions; the editors' plugins (./pmFind.ts, ./cmFind.ts) keep the matches and draw them.
 */
import type { Node as PMNode } from '@tiptap/pm/model';

export interface FindOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
}

export interface FindQuery extends FindOptions {
  text: string;
}

export interface MatchRange {
  from: number;
  to: number;
}

/** What the find bar shows: the number of matches and the current one (-1: none). */
export interface FindStatus {
  count: number;
  index: number;
}

/** Stands in for an inline atom (math, citation, shortcode...) in the searched text: never matches, not a word character. */
export const ATOM_CHAR = '￼';

const WORD = /[\p{L}\p{N}\p{M}_]/u;
const isWordChar = (ch: string | undefined) => !!ch && WORD.test(ch);

/** The query as a literal pattern (only the characters that are syntax in a `u` regex are escaped). */
export const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The query's pattern; null for an empty query. Case-insensitive matching uses simple case folding, so offsets stay exact. */
export function queryRegExp(q: FindQuery): RegExp | null {
  if (!q.text) return null;
  return new RegExp(escapeRegExp(q.text), q.caseSensitive ? 'gu' : 'giu');
}

/** Every (non-overlapping) match of `q` in `text`, as offsets into it, plus `base`. */
export function findInText(text: string, q: FindQuery, base = 0): MatchRange[] {
  const re = queryRegExp(q);
  if (!re) return [];
  const out: MatchRange[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const from = m.index;
    const to = from + m[0].length;
    if (q.wholeWord) {
      // A word match: no word character right before or after (surrogate pairs: look at the code point).
      const low = from >= 2 && /[\uDC00-\uDFFF]/.test(text[from - 1]);
      const before = from > 0 ? text.slice(low ? from - 2 : from - 1, from) : undefined;
      const after = to < text.length ? String.fromCodePoint(text.codePointAt(to)!) : undefined;
      if (isWordChar(before) || isWordChar(after)) {
        re.lastIndex = from + 1;
        continue;
      }
    }
    out.push({ from: from + base, to: to + base });
  }
  return out;
}

/**
 * The searchable text of a ProseMirror document: one run per textblock (paragraphs, headings, list items'
 * paragraphs, table cells, code blocks...). Inline atoms (math, citations, shortcodes, footnotes, images,
 * raw inline) become ATOM_CHAR, so a match never runs into or through one; block atoms (equations, raw and
 * locked blocks, the references block) hold no textblock and are skipped. `start` is the document position
 * of the run's first character.
 */
export function textRuns(doc: PMNode): Array<{ start: number; text: string }> {
  const runs: Array<{ start: number; text: string }> = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return !node.isAtom;
    let text = '';
    node.forEach((child) => {
      text += child.isText ? child.text! : ATOM_CHAR.repeat(child.nodeSize);
    });
    runs.push({ start: pos + 1, text });
    return false;
  });
  return runs;
}

/** Every match of `q` in a ProseMirror document, as document positions. Matches never cross textblocks. */
export function findInDoc(doc: PMNode, q: FindQuery): MatchRange[] {
  if (!q.text) return [];
  const out: MatchRange[] = [];
  for (const r of textRuns(doc)) out.push(...findInText(r.text, q, r.start));
  return out;
}

/** The first match starting at or after `pos` (wrapping to the first); -1 when there are none. */
export function matchAtOrAfter(matches: MatchRange[], pos: number): number {
  if (!matches.length) return -1;
  const i = matches.findIndex((m) => m.from >= pos);
  return i < 0 ? 0 : i;
}

/** The next (dir 1) or previous (dir -1) match index, wrapping around. */
export function stepMatch(count: number, index: number, dir: 1 | -1): number {
  if (!count) return -1;
  if (index < 0) return dir > 0 ? 0 : count - 1;
  return (index + dir + count) % count;
}

/** Matches as the find bar counts them: "3 of 12", "No results", or '' for an empty query. */
export function statusText(s: FindStatus, query: string): string {
  if (!query) return '';
  if (!s.count) return 'No results';
  return s.index >= 0 ? `${s.index + 1} of ${s.count}` : `${s.count} found`;
}

/** Apply a replace-all to plain text (the source editor's changes, and the tests' reference). */
export function replaceAllInText(text: string, q: FindQuery, replacement: string): { text: string; count: number } {
  const ms = findInText(text, q);
  let out = '';
  let at = 0;
  for (const m of ms) {
    out += text.slice(at, m.from) + replacement;
    at = m.to;
  }
  return { text: out + text.slice(at), count: ms.length };
}
