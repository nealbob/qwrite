/**
 * Quarto executable chunks (```{r}, ```{python}, ```{r, echo=FALSE}, ```{ojs}, ```{mermaid} ...) use a brace
 * group that is not valid Pandoc attribute syntax, so Pandoc's markdown reader turns them into inline code.
 * Before parsing, the opening fence is rewritten to a valid attribute form that keeps the original info
 * string; after Pandoc writes markdown the original fence is restored. See "Document pipeline" in
 * docs/ARCHITECTURE.md.
 */

export const CHUNK_CLASS = 'qw-chunk';
export const CHUNK_INFO_ATTR = 'qw-info';

const OPEN = /^([ \t>]*)(`{3,}|~{3,})(.*)$/;

/**
 * Walk the lines of `text`, tracking fenced code so that fence-like lines inside a fence are never touched.
 * `onOpen` sees each opening fence line and may return a replacement line.
 */
function mapFences(text: string, onOpen: (prefix: string, fence: string, info: string) => string | null): string {
  const lines = text.split('\n');
  let open: { ch: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (open) {
      const m = /^[ \t>]*(`+|~+)[ \t]*$/.exec(line);
      if (m && m[1][0] === open.ch && m[1].length >= open.len) open = null;
      continue;
    }
    const m = OPEN.exec(line);
    if (!m) continue;
    const [, prefix, fence, info] = m;
    if (fence[0] === '`' && info.includes('`')) continue;
    open = { ch: fence[0], len: fence.length };
    const repl = onOpen(prefix, fence, info);
    if (repl !== null) lines[i] = repl;
  }
  return lines.join('\n');
}

const quote = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** Rewrite executable-chunk opening fences into `{.lang .qw-chunk qw-info="{original}"}`. */
export function protectChunks(text: string): string {
  if (!text.includes('{')) return text;
  return mapFences(text, (prefix, fence, info) => {
    const t = info.trim();
    if (!t.startsWith('{') || !t.endsWith('}')) return null;
    const inner = t.slice(1, -1);
    const m = /^\s*([A-Za-z][A-Za-z0-9_-]*)(?=[\s,]|$)/.exec(inner);
    if (!m) return null;
    return `${prefix}${fence}{.${m[1]} .${CHUNK_CLASS} ${CHUNK_INFO_ATTR}="${quote(t)}"}`;
  });
}

/** Inverse of protectChunks, applied to Pandoc's markdown output. */
export function restoreChunks(text: string): string {
  if (!text.includes(CHUNK_CLASS)) return text;
  return mapFences(text, (prefix, fence, info) => {
    const t = info.trim();
    if (!t.startsWith('{') || !t.endsWith('}') || !/[{\s]\.qw-chunk(?=[\s}])/.test(t)) return null;
    const m = /qw-info="((?:[^"\\]|\\.)*)"/.exec(t);
    let orig: string;
    if (m) orig = m[1].replace(/\\(.)/g, '$1');
    else {
      // No qw-info (e.g. a chunk created in the editor): build `{lang}` from the first other class.
      const lang = [...t.matchAll(/\.([^\s.#}="']+)/g)].map((x) => x[1]).find((c) => c !== CHUNK_CLASS);
      if (!lang) return null;
      orig = `{${lang}}`;
    }
    return `${prefix}${fence}${orig}`;
  });
}
