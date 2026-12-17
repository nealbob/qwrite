/**
 * Two-tier three-way merge for Quarto Markdown (.qmd) documents.
 *
 * 1. Line-level 3-way merge first: edits on different lines merge identically to `git merge`.
 * 2. On line-level conflicts:
 *    - Structured blocks (YAML front matter, code chunks, tables, display math, raw HTML) are kept
 *      as block/line-level conflicts so syntax is never corrupted.
 *    - Prose blocks (paragraphs, headings, lists, blockquotes, callouts) are refined with a
 *      word/token-level 3-way merge (using `tokenizeForDiff` + `diffKey`), so two authors editing
 *      different sentences in the same paragraph merge cleanly with zero conflicts.
 *    - True overlapping-word conflicts are returned as `MergeConflictSpan` records (holding `ours`
 *      in the merged text so the file remains valid QMD with no `<<<<<<<` markers).
 */
import { splitBlocks } from './blocks.js';
import { diffRuns, Interner } from './diff.js';
import { splitLines } from './scan.js';
import { diffKey, tokenizeForDiff } from './tokens.js';
import type { BlockKind, ConflictChoice, MergeConflictSpan, QmdMergeResult, SourceBlock } from './types.js';

type Seq = ArrayLike<number>;

interface Hunk {
  side: 0 | 1;
  bs: number;
  be: number;
  ss: number;
  se: number;
}

interface Slice {
  src: 'base' | 'ours' | 'theirs';
  start: number;
  end: number;
}

type MergeSegment =
  | { kind: 'clean'; slices: Slice[] }
  | { kind: 'conflict'; bs: number; be: number; baseSlices: Slice[]; oursSlices: Slice[]; theirsSlices: Slice[] };

const STRUCTURED_KINDS = new Set<BlockKind>(['yaml', 'code', 'table', 'math', 'html']);

function hunksOf(base: Seq, side: Seq, which: 0 | 1): Hunk[] {
  const out: Hunk[] = [];
  const runs = diffRuns(base, side);
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    if (run.op === 'same') continue;
    let bs = run.aStart;
    let be = run.aEnd;
    let ss = run.bStart;
    let se = run.bEnd;
    if (run.op === 'del' && r + 1 < runs.length && runs[r + 1].op === 'ins') {
      se = runs[r + 1].bEnd;
      r++;
    }
    out.push({ side: which, bs, be, ss, se });
  }
  return out;
}

function sideSlices(hunks: Hunk[], S: number, E: number): Slice[] {
  const out: Slice[] = [];
  let p = S;
  for (const h of hunks) {
    if (h.bs > p) out.push({ src: 'base', start: p, end: h.bs });
    if (h.se > h.ss) out.push({ src: h.side === 0 ? 'ours' : 'theirs', start: h.ss, end: h.se });
    p = h.be;
  }
  if (E > p) out.push({ src: 'base', start: p, end: E });
  return out;
}

function materialise(slices: Slice[], base: Seq, ours: Seq, theirs: Seq): number[] {
  const out: number[] = [];
  for (const s of slices) {
    const src = s.src === 'base' ? base : s.src === 'ours' ? ours : theirs;
    for (let i = s.start; i < s.end; i++) out.push(src[i]);
  }
  return out;
}

function seqEqual(a: Seq, b: Seq): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Three-way sequence merge that preserves conflict regions as explicit `conflict` segments
 * instead of silently choosing a winner.
 */
function merge3Segments(base: Seq, ours: Seq, theirs: Seq): MergeSegment[] {
  const all = [...hunksOf(base, ours, 0), ...hunksOf(base, theirs, 1)].sort(
    (h, k) => h.bs - k.bs || h.be - h.bs - (k.be - k.bs) || h.side - k.side,
  );
  const segs: MergeSegment[] = [];
  const pushClean = (slices: Slice[]) => {
    const nonEmpty = slices.filter((s) => s.end > s.start);
    if (nonEmpty.length) segs.push({ kind: 'clean', slices: nonEmpty });
  };

  let pos = 0;
  let g = 0;
  while (g < all.length) {
    const group: Hunk[] = [all[g]];
    let S = all[g].bs;
    let E = all[g].be;
    g++;
    while (g < all.length) {
      const h = all[g];
      const lastEmptyAtE = group.some((x) => x.bs === E && x.be === E);
      const hEmpty = h.bs === h.be;
      if (h.bs < E || (h.bs === E && hEmpty && lastEmptyAtE)) {
        group.push(h);
        E = Math.max(E, h.be);
        g++;
      } else break;
    }
    if (S > pos) pushClean([{ src: 'base', start: pos, end: S }]);
    const sides = new Set(group.map((h) => h.side));
    if (sides.size === 1) {
      pushClean(sideSlices(group, S, E));
    } else {
      const o = group.filter((h) => h.side === 0);
      const t = group.filter((h) => h.side === 1);
      const oSlices = sideSlices(o, S, E);
      const tSlices = sideSlices(t, S, E);
      const oSeq = materialise(oSlices, base, ours, theirs);
      const tSeq = materialise(tSlices, base, ours, theirs);
      if (seqEqual(oSeq, tSeq)) {
        pushClean(oSlices);
      } else {
        segs.push({
          kind: 'conflict',
          bs: S,
          be: E,
          baseSlices: E > S ? [{ src: 'base', start: S, end: E }] : [],
          oursSlices: oSlices,
          theirsSlices: tSlices,
        });
      }
    }
    pos = E;
  }
  if (base.length > pos) pushClean([{ src: 'base', start: pos, end: base.length }]);
  return segs;
}

function joinSlices(slices: Slice[], base: readonly string[], ours: readonly string[], theirs: readonly string[]): string {
  let out = '';
  for (const s of slices) {
    const src = s.src === 'base' ? base : s.src === 'ours' ? ours : theirs;
    for (let i = s.start; i < s.end; i++) out += src[i];
  }
  return out;
}

/** Determine the block kind covering [startOffset, endOffset) in `blocks`. */
function blockKindForRange(blocks: readonly SourceBlock[], start: number, end: number): { kind: BlockKind | 'mixed'; structured: boolean } {
  const lo = start;
  const hi = Math.max(end, start + 1);
  const hit = blocks.filter((b) => b.end > lo && b.start < hi);
  if (!hit.length) return { kind: 'paragraph', structured: false };
  const kinds = new Set(hit.map((b) => b.kind));
  const structured = hit.some((b) => STRUCTURED_KINDS.has(b.kind));
  if (kinds.size === 1) return { kind: hit[0].kind, structured };
  return { kind: 'mixed', structured };
}

/** Check if either side looks like a structured block (e.g. both sides inserted a code chunk or table). */
function looksStructured(text: string): boolean {
  if (!text.trim()) return false;
  const blocks = splitBlocks(text);
  return blocks.some((b) => STRUCTURED_KINDS.has(b.kind));
}

function snippetBefore(text: string, pos: number): string {
  const raw = text.slice(Math.max(0, pos - 60), pos);
  const lastPara = raw.split(/\r?\n[ \t]*\r?\n/).pop() ?? raw;
  const clean = lastPara.replace(/\s+/g, ' ');
  return clean.length > 48 ? '…' + clean.slice(-47) : clean;
}

function snippetAfter(text: string, pos: number): string {
  const raw = text.slice(pos, pos + 60);
  const firstPara = raw.split(/\r?\n[ \t]*\r?\n/)[0] ?? raw;
  const clean = firstPara.replace(/\s+/g, ' ');
  return clean.length > 48 ? clean.slice(0, 47) + '…' : clean;
}

/**
 * Two-tier three-way merge for `.qmd` documents: line-level first, then token-level for
 * conflicting prose paragraphs. Structured blocks (YAML, code, tables, math, HTML) remain
 * block-level conflicts so syntax is never broken.
 */
export function mergeQmd3(base: string, ours: string, theirs: string): QmdMergeResult {
  if (ours === theirs) return { text: ours, conflicts: [] };
  if (base === ours) return { text: theirs, conflicts: [] };
  if (base === theirs) return { text: ours, conflicts: [] };

  const baseLines = splitLines(base);
  const oursLines = splitLines(ours);
  const theirsLines = splitLines(theirs);
  const lb = baseLines.map((l) => l.full);
  const lo = oursLines.map((l) => l.full);
  const lt = theirsLines.map((l) => l.full);

  const lineIntern = new Interner();
  const lineSegs = merge3Segments(lineIntern.ids(lb), lineIntern.ids(lo), lineIntern.ids(lt));

  const hasLineConflict = lineSegs.some((s) => s.kind === 'conflict');
  if (!hasLineConflict) {
    let text = '';
    for (const seg of lineSegs) {
      if (seg.kind === 'clean') text += joinSlices(seg.slices, lb, lo, lt);
    }
    return { text, conflicts: [] };
  }

  const baseBlocks = splitBlocks(base);
  const conflicts: MergeConflictSpan[] = [];
  let out = '';

  for (const seg of lineSegs) {
    if (seg.kind === 'clean') {
      out += joinSlices(seg.slices, lb, lo, lt);
      continue;
    }

    const baseChunk = joinSlices(seg.baseSlices, lb, lo, lt);
    const oursChunk = joinSlices(seg.oursSlices, lb, lo, lt);
    const theirsChunk = joinSlices(seg.theirsSlices, lb, lo, lt);

    const baseStartOffset = seg.bs < baseLines.length ? baseLines[seg.bs].start : base.length;
    const baseEndOffset =
      seg.be > seg.bs && seg.be <= baseLines.length
        ? baseLines[seg.be - 1].start + baseLines[seg.be - 1].full.length
        : baseStartOffset;
    const info = blockKindForRange(baseBlocks, baseStartOffset, baseEndOffset);
    const isStructured = info.structured || looksStructured(oursChunk) || looksStructured(theirsChunk);

    if (isStructured) {
      const start = out.length;
      out += oursChunk;
      conflicts.push({
        id: `c${conflicts.length}`,
        start,
        end: out.length,
        base: baseChunk,
        ours: oursChunk,
        theirs: theirsChunk,
        before: '',
        after: '',
        blockKind: info.structured ? info.kind : 'mixed',
      });
      continue;
    }

    // Prose: refine with word/token-level 3-way merge.
    const tb = tokenizeForDiff(baseChunk);
    const to = tokenizeForDiff(oursChunk);
    const tt = tokenizeForDiff(theirsChunk);
    const tokIntern = new Interner();
    const ib = tokIntern.ids(tb.map(diffKey));
    const io = tokIntern.ids(to.map(diffKey));
    const it = tokIntern.ids(tt.map(diffKey));

    // Preserve ours' whitespace on unchanged base tokens.
    const baseToOurs = new Int32Array(tb.length).fill(-1);
    for (const r of diffRuns(ib, io)) {
      if (r.op === 'same') {
        for (let k = r.aStart; k < r.aEnd; k++) baseToOurs[k] = r.bStart + (k - r.aStart);
      }
    }

    const joinTokSlices = (slices: Slice[]): string => {
      let s = '';
      for (const sl of slices) {
        for (let i = sl.start; i < sl.end; i++) {
          if (sl.src === 'base') s += baseToOurs[i] >= 0 ? to[baseToOurs[i]] : tb[i];
          else s += sl.src === 'ours' ? to[i] : tt[i];
        }
      }
      return s;
    };

    const tokSegs = merge3Segments(ib, io, it);
    for (const tseg of tokSegs) {
      if (tseg.kind === 'clean') {
        out += joinTokSlices(tseg.slices);
      } else {
        const bText = joinSlices(tseg.baseSlices, tb, to, tt);
        const oText = joinSlices(tseg.oursSlices, tb, to, tt);
        const tText = joinSlices(tseg.theirsSlices, tb, to, tt);
        const start = out.length;
        out += oText;
        conflicts.push({
          id: `c${conflicts.length}`,
          start,
          end: out.length,
          base: bText,
          ours: oText,
          theirs: tText,
          before: '',
          after: '',
          blockKind: info.kind,
        });
      }
    }
  }

  for (const c of conflicts) {
    c.before = snippetBefore(out, c.start);
    c.after = snippetAfter(out, c.end);
  }

  return { text: out, conflicts };
}

/**
 * Apply user choices ('ours' | 'theirs') for every conflict span to the merged text produced by `mergeQmd3`.
 */
export function applyConflictChoices(
  mergedText: string,
  spans: readonly MergeConflictSpan[],
  choices: Record<string, ConflictChoice>,
): string {
  const ordered = [...spans].sort((a, b) => b.start - a.start);
  let text = mergedText;
  for (const s of ordered) {
    const choice = choices[s.id] ?? s.choice;
    if (!choice) throw new Error(`Missing resolution choice for conflict ${s.id}`);
    if (choice === 'ours') continue;
    const current = text.slice(s.start, s.end);
    if (current !== s.ours) {
      throw new Error(`Conflict span ${s.id} no longer matches merged text`);
    }
    text = text.slice(0, s.start) + s.theirs + text.slice(s.end);
  }
  return text;
}
