import type { PandocInline } from '@qwrite/core/types';

/** Plain text -> [Str, Space, Str, ...]. Runs of spaces become one Space. */
export function textToInlines(s: string): PandocInline[] {
  const out: PandocInline[] = [];
  for (const part of s.split(/( +)/)) {
    if (!part) continue;
    if (part[0] === ' ') out.push({ t: 'Space' });
    else out.push({ t: 'Str', c: part });
  }
  return out;
}

/** Pandoc's `stringify` (approximately): the plain text of some inlines. */
export function stringify(inlines: PandocInline[] | undefined, opts: { notes?: boolean } = {}): string {
  let s = '';
  for (const x of inlines ?? []) {
    switch (x.t) {
      case 'Str':
        s += x.c;
        break;
      case 'Space':
      case 'SoftBreak':
      case 'LineBreak':
        s += ' ';
        break;
      case 'Code':
        s += x.c[1];
        break;
      case 'Math':
        s += x.c[1];
        break;
      case 'RawInline':
        break;
      case 'Emph':
      case 'Strong':
      case 'Strikeout':
      case 'Underline':
      case 'Superscript':
      case 'Subscript':
      case 'SmallCaps':
        s += stringify(x.c, opts);
        break;
      case 'Span':
        s += stringify(x.c[1], opts);
        break;
      case 'Link':
      case 'Image':
        s += stringify(x.c[1], opts);
        break;
      case 'Quoted':
        s += (x.c[0].t === 'DoubleQuote' ? '"' : "'") + stringify(x.c[1], opts) + (x.c[0].t === 'DoubleQuote' ? '"' : "'");
        break;
      case 'Cite':
        s += stringify(x.c[1], opts);
        break;
      case 'Note':
        break;
      default:
        break;
    }
  }
  return s;
}

/**
 * Pandoc's default auto identifier for a heading (extension auto_identifiers,
 * not gfm): lowercase; keep alphanumerics, '_', '-', '.', and whitespace;
 * words joined by '-'; drop everything before the first letter;
 * 'section' if nothing is left.
 */
export function autoIdentifier(inlines: PandocInline[]): string {
  const s = stringify(inlines).toLowerCase();
  const filtered = Array.from(s)
    .filter((ch) => /[\p{L}\p{N}_.\-\s]/u.test(ch))
    .join('');
  const joined = filtered.split(/\s+/).filter(Boolean).join('-');
  const idx = joined.search(/\p{L}/u);
  const id = idx < 0 ? '' : joined.slice(idx);
  return id || 'section';
}
