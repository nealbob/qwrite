/**
 * Display-math (`$$ ... $$`) ranges found from the whole document, so the
 * highlighting does not depend on what is scrolled into view. `$$` inside
 * fenced code blocks and YAML front matter is ignored; an unbalanced `$$` is
 * not a range.
 */
export interface Range {
  from: number;
  to: number;
}

/** Blank out front matter and fenced code (same length, newlines kept) so `$$` there is never seen. */
function maskCode(text: string): string {
  const lines = text.split('\n');
  let fence: { ch: string; len: number } | null = null;
  let i = 0;
  if (/^---[ \t]*$/.test(lines[0] ?? '')) {
    for (let j = 1; j < lines.length; j++) {
      if (/^(---|\.\.\.)[ \t]*$/.test(lines[j])) {
        for (let k = 0; k <= j; k++) lines[k] = ' '.repeat(lines[k].length);
        i = j + 1;
        break;
      }
    }
  }
  for (; i < lines.length; i++) {
    const m = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (!fence) {
      if (m && !(m[1][0] === '`' && m[2].includes('`'))) fence = { ch: m[1][0], len: m[1].length };
      if (fence) lines[i] = ' '.repeat(lines[i].length);
    } else {
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len && !m[2].trim()) fence = null;
      lines[i] = ' '.repeat(lines[i].length);
    }
  }
  return lines.join('\n');
}

export function findMathRanges(text: string): Range[] {
  if (!text.includes('$$')) return [];
  const masked = maskCode(text);
  const out: Range[] = [];
  const re = /\$\$[\s\S]+?\$\$/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) out.push({ from: m.index, to: m.index + m[0].length });
  return out;
}
