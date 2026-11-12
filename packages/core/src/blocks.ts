import type { BlockKind, SourceBlock } from './types.js';
import { fenceOpen, frontMatterClose, isBlank, isFenceClose, splitLines, type Line } from './scan.js';

/**
 * Short stable hash (16 hex chars) of a string: cyrb53-style 2x32-bit mix.
 * Synchronous, no Node crypto, same result in every JS engine.
 */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

// ---------------------------------------------------------------------------
// Line classifiers
// ---------------------------------------------------------------------------

const HTML_BLOCK_TAGS = new Set(
  (
    'address article aside blockquote center details dialog dir div dl fieldset figcaption figure ' +
    'footer form header hgroup main menu nav ol p pre section summary table ul script style iframe ' +
    'video audio canvas svg noscript template'
  ).split(' '),
);

const ATX_RE = /^#{1,6}(?:[ \t]|$)/;
const LIST_RE =
  /^[ \t]{0,3}(?:[-+*]|\d{1,9}[.)]|#[.)]|[a-zA-Z][.)]|\(\d{1,9}\)|\([a-zA-Z]\)|[ivxlcdmIVXLCDM]+[.)]|\(@[\w-]*\))(?:[ \t]+|$)/;
const HR_RE = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const DASH_LINE_RE = /^[ \t]*-{3,}[ \t]*$/;
const SIMPLE_SEP_RE = /^[ \t]*-+(?:[ \t]+-+)+[ \t]*$/;
const PIPE_SEP_RE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const GRID_RE = /^[ \t]*\+(?:[-=:]+\+)+[ \t]*$/;
const CAPTION_RE = /^(?:[Tt]able)?:[ \t]/;

function isListItem(content: string): boolean {
  return LIST_RE.test(content) && !HR_RE.test(content);
}

function isIndented(content: string): boolean {
  return /^[ \t]/.test(content);
}

function isDefinition(content: string): boolean {
  return /^[ \t]{0,3}[:~][ \t]/.test(content) && !/^[ \t]*:::/.test(content);
}

/** Strip inline code spans (roughly) so `$$` inside code is ignored. */
function stripInlineCode(s: string): string {
  return s.replace(/(`+)[\s\S]*?\1/g, '');
}

function dollarCount(content: string): number {
  const s = stripInlineCode(content).replace(/\\\$/g, '');
  let n = 0;
  let p = 0;
  while ((p = s.indexOf('$$', p)) >= 0) {
    n++;
    p += 2;
  }
  return n;
}

function divFence(content: string): 'open' | 'close' | null {
  const m = /^[ \t]*:{3,}(.*)$/.exec(content);
  if (!m) return null;
  return m[1].trim() === '' ? 'close' : 'open';
}

function htmlTagOpen(content: string): string | null {
  const m = /^[ \t]{0,3}<([A-Za-z][A-Za-z0-9-]*)(?=[\s>/]|$)/.exec(content);
  if (!m) return null;
  const tag = m[1].toLowerCase();
  return HTML_BLOCK_TAGS.has(tag) ? tag : null;
}

function tagBalance(content: string, tag: string): number {
  const open = content.match(new RegExp(`<${tag}(?=[\\s>/]|$)`, 'gi'))?.length ?? 0;
  const selfClose = content.match(new RegExp(`<${tag}\\b[^>]*/>`, 'gi'))?.length ?? 0;
  const close = content.match(new RegExp(`</${tag}\\s*>`, 'gi'))?.length ?? 0;
  return open - selfClose - close;
}

function commentOpens(content: string): boolean {
  const o = content.lastIndexOf('<!--');
  return o >= 0 && content.indexOf('-->', o + 4) < 0;
}

// ---------------------------------------------------------------------------
// Construct scanner
// ---------------------------------------------------------------------------

class Scanner {
  private memo = new Map<string, number>();
  constructor(private lines: Line[]) {}

  /**
   * If line i opens a multi-line construct that is properly closed, returns
   * the index of its last line; otherwise -1 (the line is then treated as
   * plain text). `chunkStart` enables openers only valid at a block start.
   */
  constructEnd(i: number, chunkStart: boolean): number {
    const key = `${i}:${chunkStart ? 1 : 0}`;
    const cached = this.memo.get(key);
    if (cached !== undefined) return cached;
    const r = this.compute(i, chunkStart);
    this.memo.set(key, r);
    return r;
  }

  private compute(i: number, chunkStart: boolean): number {
    const lines = this.lines;
    const c = lines[i].content;
    const n = lines.length;

    const f = fenceOpen(c);
    if (f) {
      for (let j = i + 1; j < n; j++) if (isFenceClose(lines[j].content, f)) return j;
      return -1;
    }

    if (divFence(c) === 'open') {
      let j = i + 1;
      while (j < n) {
        const cj = lines[j].content;
        const d = divFence(cj);
        if (d === 'close') return j;
        const k = this.constructEnd(j, false);
        j = k >= 0 ? k + 1 : j + 1;
      }
      return -1;
    }

    if (dollarCount(c) % 2 === 1) {
      for (let j = i + 1; j < n; j++) if (dollarCount(lines[j].content) > 0) return j;
      return -1;
    }

    if (commentOpens(c)) {
      for (let j = i + 1; j < n; j++) if (lines[j].content.includes('-->')) return j;
      return -1;
    }

    const tag = htmlTagOpen(c);
    if (tag) {
      let depth = tagBalance(c, tag);
      if (depth > 0) {
        for (let j = i + 1; j < n; j++) {
          depth += tagBalance(lines[j].content, tag);
          if (depth <= 0) return j;
        }
        return -1;
      }
    }

    // Multiline table (or a mid-document YAML block): a line of dashes at a
    // block start directly followed by text, closed by another dash line.
    if (chunkStart && DASH_LINE_RE.test(c) && i + 1 < n && !isBlank(lines[i + 1].content)) {
      for (let j = i + 2; j < n; j++) if (DASH_LINE_RE.test(lines[j].content) || /^\.\.\.[ \t]*$/.test(lines[j].content)) return j;
      return -1;
    }

    return -1;
  }
}

// ---------------------------------------------------------------------------
// Chunking
// ---------------------------------------------------------------------------

interface Chunk {
  /** Line range [start, end), including leading blank lines (file start only) and trailing blank lines. */
  start: number;
  end: number;
  /** First non-blank line, or -1 if the chunk is blank only. */
  first: number;
  /** Last non-blank line (exclusive end of content). */
  contentEnd: number;
  yaml?: boolean;
}

function chunkLines(lines: Line[]): Chunk[] {
  const n = lines.length;
  const scanner = new Scanner(lines);
  const chunks: Chunk[] = [];
  let i = 0;
  const fm = frontMatterClose(lines);
  if (fm >= 0) {
    let j = fm + 1;
    while (j < n && isBlank(lines[j].content)) j++;
    chunks.push({ start: 0, end: j, first: 0, contentEnd: fm + 1, yaml: true });
    i = j;
  }
  while (i < n) {
    const start = i;
    while (i < n && isBlank(lines[i].content)) i++;
    if (i === n) {
      chunks.push({ start, end: n, first: -1, contentEnd: n });
      break;
    }
    const first = i;
    if (ATX_RE.test(lines[i].content)) {
      i++;
    } else {
      while (i < n && !isBlank(lines[i].content)) {
        const k = scanner.constructEnd(i, i === first);
        i = k >= 0 ? k + 1 : i + 1;
      }
    }
    const contentEnd = i;
    while (i < n && isBlank(lines[i].content)) i++;
    chunks.push({ start, end: i, first, contentEnd });
  }
  return chunks;
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

function isTableLines(ls: string[]): boolean {
  if (ls.length === 0) return false;
  if (GRID_RE.test(ls[0])) return true;
  if (ls.length >= 2 && ls[0].includes('|') && PIPE_SEP_RE.test(ls[1]) && ls[1].includes('-') && (ls[1].includes('|') || ls[0].trim().startsWith('|')))
    return true;
  if (ls.length >= 2 && SIMPLE_SEP_RE.test(ls[1]) && !isBlank(ls[0])) return true;
  if (ls.length >= 3 && (SIMPLE_SEP_RE.test(ls[0]) || DASH_LINE_RE.test(ls[0]))) {
    return ls.slice(1).some((l) => SIMPLE_SEP_RE.test(l)) || (SIMPLE_SEP_RE.test(ls[0]) && ls.length >= 2);
  }
  return false;
}

function chunkContent(lines: Line[], c: Chunk): string[] {
  if (c.first < 0) return [];
  return lines.slice(c.first, c.contentEnd).map((l) => l.content);
}

function classify(ls: string[]): BlockKind {
  if (ls.length === 0) return 'other';
  const f = ls[0];
  if (ATX_RE.test(f)) return 'heading';
  if (ls.length === 2 && /^[ \t]{0,3}(=+|-+)[ \t]*$/.test(ls[1]) && !isBlank(f) && !isListItem(f)) return 'heading';
  if (fenceOpen(f)) return 'code';
  if (divFence(f) === 'open') return 'div';
  if (/^[ \t]{0,3}\$\$/.test(f)) return 'math';
  if (/^[ \t]{0,3}<!--/.test(f) || /^[ \t]{0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?=[\s>/]|$)/.test(f)) return 'html';
  if (/^[ \t]{0,3}\[\^[^\]\s]+\]:/.test(f)) return 'footnote-def';
  if (/^[ \t]{0,3}\[[^\]^][^\]]*\]:/.test(f)) return 'link-def';
  if (isTableLines(ls)) return 'table';
  if (ls.length === 1 && HR_RE.test(f)) return 'hr';
  if (/^[ \t]{0,3}>/.test(f)) return 'blockquote';
  if (isListItem(f)) return 'list';
  if (ls.length >= 2 && isDefinition(ls[1])) return 'list'; // definition list
  if (/^( {4}|\t)/.test(f)) return 'code';
  return 'paragraph';
}

interface Draft {
  start: number; // line index
  end: number; // line index (exclusive)
  first: number;
  kind: BlockKind;
  deflist: boolean;
  yaml: boolean;
  /** A `: caption` / `Table: caption` paragraph directly before a table. */
  captionOnly: boolean;
}

/**
 * Splits a .qmd into top-level source blocks that tile the text exactly.
 * See ARCHITECTURE.md. Conservative: when unsure, chunks are joined.
 */
export function splitBlocks(text: string): SourceBlock[] {
  if (text.length === 0) return [];
  const lines = splitLines(text);
  const chunks = chunkLines(lines);
  const drafts: Draft[] = [];

  for (let ci = 0; ci < chunks.length; ci++) {
    const c = chunks[ci];
    const ls = chunkContent(lines, c);
    const prev = drafts[drafts.length - 1];
    const firstLine = ls[0];
    let join = false;
    if (prev && !prev.yaml) {
      if (c.first < 0) join = true;
      else if (CAPTION_RE.test(firstLine) && prev.kind === 'table') join = true;
      else if (CAPTION_RE.test(firstLine) && prev.kind !== 'table' && nextIsTable(ci)) join = false;
      else if (
        isIndented(firstLine) &&
        prev.kind !== 'heading' &&
        !(prev.kind === 'paragraph' && /^( {4}|	)/.test(firstLine)) &&
        !isTableLines(ls)
      )
        join = true;
      else if (prev.kind === 'list' && !prev.deflist && isListItem(firstLine)) join = true;
      else if (prev.kind === 'blockquote' && /^[ \t]{0,3}>/.test(firstLine)) join = true;
      else if (isDefinition(firstLine) && prev.kind !== 'heading') join = true;
      else if (prev.deflist && ls.length >= 2 && isDefinition(ls[1])) join = true;
      else if (prev.captionOnly && isTableLines(ls)) join = true;
    } else if (prev && prev.yaml && c.first < 0) {
      join = true;
    }
    if (join && prev) {
      prev.end = c.end;
      if (prev.captionOnly && isTableLines(ls)) prev.kind = 'table';
      if (isDefinition(firstLine ?? '') && prev.kind === 'paragraph') {
        prev.kind = 'list';
        prev.deflist = true;
      }
      prev.captionOnly = false;
      continue;
    }
    const kind: BlockKind = c.yaml ? 'yaml' : classify(ls);
    drafts.push({
      start: c.start,
      end: c.end,
      first: c.first,
      kind,
      deflist: kind === 'list' && ls.length >= 2 && isDefinition(ls[1]),
      yaml: !!c.yaml,
      captionOnly: !c.yaml && ls.length > 0 && CAPTION_RE.test(firstLine) && nextIsTable(ci),
    });
  }

  function nextIsTable(ci: number): boolean {
    const nx = chunks[ci + 1];
    if (!nx) return false;
    return isTableLines(chunkContent(lines, nx));
  }

  const blocks: SourceBlock[] = [];
  for (const d of drafts) {
    const start = lines[d.start].start;
    const last = lines[d.end - 1];
    const end = last.start + last.full.length;
    const source = text.slice(start, end);
    const index = blocks.length;
    blocks.push({ id: `b${index}-${hashText(source)}`, index, start, end, source, kind: d.kind });
  }
  return blocks;
}
