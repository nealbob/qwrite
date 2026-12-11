/** Words to spell-check in a run of prose, and the ranking of spelling suggestions. */

export interface Tok {
  from: number;
  to: number;
  word: string;
}

const WORD = /[\p{L}\p{M}](?:[\p{L}\p{M}]|['’](?=[\p{L}]))*/gu;
/** A word touching one of these is a name, path, address, command or number, not prose. */
const GLUE = /[\p{N}_\\/@#&$%=+<>~^|]/u;
const LETTER = /\p{L}/u;

/**
 * The words of `text` worth checking, with their offsets. Skips single letters, words in capitals
 * (acronyms), words with a capital inside (product names, camelCase) and words glued to digits,
 * symbols or a dotted name (`e.g.` stays out; `report.qmd`, `example.com`, `\textbf`, `&amp;` too).
 */
export function words(text: string): Tok[] {
  const out: Tok[] = [];
  WORD.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = WORD.exec(text)); ) {
    const w = m[0];
    const from = m.index;
    const to = from + w.length;
    if (w.length < 2) continue;
    const before = text[from - 1] ?? '';
    const after = text[to] ?? '';
    if (GLUE.test(before) || GLUE.test(after)) continue;
    if (before === '.' && LETTER.test(text[from - 2] ?? '')) continue;
    if (after === '.' && LETTER.test(text[to + 1] ?? '')) continue;
    if (/\p{Lu}/u.test(w.slice(1))) continue;
    out.push({ from, to, word: w.replace(/’/g, "'") });
  }
  return out;
}

/** Optimal-string-alignment distance; an adjacent swap (the commonest typo) counts a little less than one edit. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 0.6);
    }
  return d[a.length][b.length];
}

/** Closest first (case ignored), the checker's own order breaking ties; in the word's case (Capitalised, CAPS). */
export function rankSuggestions(word: string, list: string[]): string[] {
  const lw = word.toLowerCase();
  const cased = (s: string) =>
    word === word.toUpperCase() && word.length > 1 ? s.toUpperCase() : /^\p{Lu}/u.test(word) ? s[0].toUpperCase() + s.slice(1) : s;
  const seen = new Set<string>();
  return list
    .map((s, i) => ({ s: cased(s), d: editDistance(lw, s.toLowerCase()) + (s[0]?.toLowerCase() === lw[0] ? 0 : 0.5), i }))
    .sort((x, y) => x.d - y.d || x.i - y.i)
    .map((x) => x.s)
    .filter((s) => !seen.has(s) && (seen.add(s), true));
}

/** The red wavy underline both editors draw under a misspelling (a background, so it sits with tracked-change underlines). */
export const SQUIGGLE = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="6" height="3"><path d="M0 2.5 L1.5 0.5 L3 2.5 L4.5 0.5 L6 2.5" fill="none" stroke="#e5484d" stroke-width="1"/></svg>')}")`;
