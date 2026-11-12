import { diffRuns, Interner } from './diff.js';

/**
 * Token pattern, in priority order:
 *  - a run of line breaks (CRLF, CR or LF): its own token
 *  - a run of horizontal whitespace
 *  - a word: letters, digits and combining marks
 *  - any other single code point (punctuation, markup characters, symbols)
 */
const TOKEN_RE = /(?:\r\n|\r|\n)+|[^\S\r\n]+|[\p{L}\p{N}\p{M}]+|[\s\S]/gu;

/** Lossless tokenisation: tokenize(text).join('') === text. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(text)) !== null) out.push(m[0]);
  return out;
}

/**
 * Myers diff of two token arrays. Consecutive ops of the same kind are
 * merged; within a changed stretch the 'del' comes before the 'ins'.
 */
export function diffTokens(
  a: string[],
  b: string[],
): Array<{ op: 'same' | 'del' | 'ins'; tokens: string[] }> {
  const intern = new Interner();
  const ai = intern.ids(a);
  const bi = intern.ids(b);
  return diffRuns(ai, bi).map((r) =>
    r.op === 'ins'
      ? { op: r.op, tokens: b.slice(r.bStart, r.bEnd) }
      : { op: r.op, tokens: a.slice(r.aStart, r.aEnd) },
  );
}

/** True if the token is entirely whitespace (including line breaks). */
export function isWhitespaceToken(t: string): boolean {
  return /^\s+$/.test(t);
}

/**
 * Internal: tokens for diffing. Like tokenize(), but adjacent whitespace
 * tokens are coalesced ("\n" + "  " -> "\n  "), so a line break plus
 * indentation is one unit.
 */
export function tokenizeForDiff(text: string): string[] {
  const out: string[] = [];
  for (const t of tokenize(text)) {
    const last = out.length - 1;
    if (last >= 0 && isWhitespaceToken(t) && isWhitespaceToken(out[last])) out[last] += t;
    else out.push(t);
  }
  return out;
}

/**
 * Internal: comparison key of a diff token. All whitespace that does not
 * contain a blank line compares equal ("soft" space: a space, a line break,
 * indentation); whitespace containing a blank line is a paragraph break.
 * This makes the diff align words rather than line breaks, so re-wrapped
 * text lines up word for word.
 */
export function diffKey(t: string): string {
  if (!isWhitespaceToken(t)) return t;
  return (t.match(/\r\n|\r|\n/g)?.length ?? 0) >= 2 ? '\u0000PARA' : '\u0000WS';
}
