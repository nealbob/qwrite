/** Internal line-scanning helpers shared by blocks.ts and comments.ts. */

export interface Line {
  /** Line content without its terminator. */
  content: string;
  /** Content plus terminator ('\n', '\r\n', '\r' or '' on the last line). */
  full: string;
  /** Offset of the line start in the text. */
  start: number;
}

export function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let pos = 0;
  const n = text.length;
  while (pos < n) {
    let i = pos;
    while (i < n && text.charCodeAt(i) !== 10 && text.charCodeAt(i) !== 13) i++;
    let end = i;
    if (i < n) {
      if (text.charCodeAt(i) === 13 && i + 1 < n && text.charCodeAt(i + 1) === 10) end = i + 2;
      else end = i + 1;
    }
    lines.push({ content: text.slice(pos, i), full: text.slice(pos, end), start: pos });
    pos = end;
  }
  return lines;
}

export function isBlank(content: string): boolean {
  return /^[ \t]*$/.test(content);
}

export interface FenceInfo {
  ch: string;
  len: number;
}

/** A code fence opener (``` or ~~~, any indentation, optional info string). */
export function fenceOpen(content: string): FenceInfo | null {
  const m = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(content);
  if (!m) return null;
  if (m[1][0] === '`' && m[2].includes('`')) return null;
  return { ch: m[1][0], len: m[1].length };
}

export function isFenceClose(content: string, f: FenceInfo): boolean {
  const m = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(content);
  return !!m && m[1][0] === f.ch && m[1].length >= f.len;
}

/** Line index of the closing line of YAML front matter, or -1 if none. */
export function frontMatterClose(lines: Line[]): number {
  if (lines.length < 2) return -1;
  const first = lines[0].content.replace(/^﻿/, '');
  if (!/^---[ \t]*$/.test(first)) return -1;
  if (isBlank(lines[1].content)) return -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)[ \t]*$/.test(lines[i].content)) return i;
  }
  return -1;
}

/**
 * Ranges of the text that are code (or front matter) and so must not be
 * interpreted as markup: YAML front matter, fenced code blocks, inline code
 * spans. Sorted, non-overlapping [start, end) pairs.
 */
export function protectedRanges(text: string): Array<[number, number]> {
  const lines = splitLines(text);
  const ranges: Array<[number, number]> = [];
  const proseRanges: Array<[number, number]> = [];
  let i = 0;
  const fm = frontMatterClose(lines);
  if (fm >= 0) {
    const end = lines[fm].start + lines[fm].full.length;
    ranges.push([0, end]);
    i = fm + 1;
  }
  let proseStart = i < lines.length ? lines[i].start : text.length;
  while (i < lines.length) {
    const f = fenceOpen(lines[i].content);
    if (f) {
      let j = i + 1;
      while (j < lines.length && !isFenceClose(lines[j].content, f)) j++;
      if (j < lines.length) {
        const start = lines[i].start;
        const end = lines[j].start + lines[j].full.length;
        if (start > proseStart) proseRanges.push([proseStart, start]);
        ranges.push([start, end]);
        proseStart = end;
        i = j + 1;
        continue;
      }
    }
    i++;
  }
  if (text.length > proseStart) proseRanges.push([proseStart, text.length]);
  for (const [s, e] of proseRanges) inlineCode(text, s, e, ranges);
  ranges.sort((a, b) => a[0] - b[0]);
  return ranges;
}

function inlineCode(text: string, s: number, e: number, out: Array<[number, number]>) {
  let p = s;
  while (p < e) {
    const c = text.charCodeAt(p);
    if (c === 92 /* \ */) {
      p += 2;
      continue;
    }
    if (c !== 96 /* ` */) {
      p++;
      continue;
    }
    let q = p;
    while (q < e && text.charCodeAt(q) === 96) q++;
    const len = q - p;
    // Find a closing run of exactly `len` backticks, not crossing a blank line.
    let r = q;
    let found = -1;
    while (r < e) {
      const cc = text.charCodeAt(r);
      if (cc === 10 || cc === 13) {
        // blank line check
        let k = r;
        if (text.charCodeAt(k) === 13 && text.charCodeAt(k + 1) === 10) k += 2;
        else k += 1;
        while (k < e && (text.charCodeAt(k) === 32 || text.charCodeAt(k) === 9)) k++;
        if (k >= e || text.charCodeAt(k) === 10 || text.charCodeAt(k) === 13) break;
        r++;
        continue;
      }
      if (cc === 96) {
        let t = r;
        while (t < e && text.charCodeAt(t) === 96) t++;
        if (t - r === len) {
          found = t;
          break;
        }
        r = t;
        continue;
      }
      r++;
    }
    if (found >= 0) {
      out.push([p, found]);
      p = found;
    } else {
      p = q;
    }
  }
}

/** Binary-search helper: is [s, e) overlapping any range? */
export function overlapsAny(ranges: Array<[number, number]>, s: number, e: number): boolean {
  // ranges sorted by start; find last range with start < e
  let lo = 0;
  let hi = ranges.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid][0] < Math.max(e, s + 1)) {
      idx = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  for (let k = idx; k >= 0; k--) {
    const [rs, re] = ranges[k];
    if (re > s && rs < Math.max(e, s + 1)) return true;
    if (k < idx - 64) break; // ranges are disjoint; a few steps back suffice
  }
  return false;
}
