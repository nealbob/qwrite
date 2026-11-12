import { diffRuns, Interner, merge3Seq } from './diff.js';
import { splitLines } from './scan.js';
import { diffKey, tokenizeForDiff } from './tokens.js';

/** Leading blank lines. */
const LEAD_RE = /^(?:[ \t]*(?:\r\n|\r|\n))*/;
/** Trailing whitespace (blank lines, final newline, trailing spaces). */
const TRAIL_RE = /\s*$/;

function usesCRLF(s: string): boolean {
  const crlf = s.match(/\r\n/g)?.length ?? 0;
  const lf = s.match(/\n/g)?.length ?? 0;
  return crlf > 0 && crlf * 2 >= lf;
}

/**
 * Minimal-diff serialisation: transplant the edits normalizedOld ->
 * normalizedNew onto `original` with a token-level three-way merge
 * (base = normalizedOld, ours = original, theirs = normalizedNew).
 * Conflicting regions take normalizedNew. Leading and trailing blank lines
 * (and the final newline, or its absence) come from `original`; if original
 * uses CRLF, inserted text is converted to CRLF too.
 */
export function reconcile(original: string, normalizedOld: string, normalizedNew: string): string {
  if (normalizedNew === normalizedOld) return original;
  if (original.trim() === '') return normalizedNew;
  if (usesCRLF(original)) {
    const toCRLF = (s: string) => s.replace(/\r?\n/g, '\r\n');
    normalizedOld = toCRLF(normalizedOld);
    normalizedNew = toCRLF(normalizedNew);
  }
  const lead = original.match(LEAD_RE)![0];
  const trail = original.slice(lead.length).match(TRAIL_RE)![0];
  const core = (s: string) => {
    const l = s.match(LEAD_RE)![0].length;
    const body = s.slice(l);
    return body.slice(0, body.length - body.match(TRAIL_RE)![0].length);
  };
  const ours = core(original);
  const base = core(normalizedOld);
  const theirs = core(normalizedNew);
  if (theirs === base) return original;
  // Tokens compare with all soft whitespace equal (see diffKey), so the
  // merge aligns words even where `original` wraps lines differently.
  const intern = new Interner();
  const tb = tokenizeForDiff(base);
  const to = tokenizeForDiff(ours);
  const tt = tokenizeForDiff(theirs);
  const ib = intern.ids(tb.map(diffKey));
  const io = intern.ids(to.map(diffKey));
  const it = intern.ids(tt.map(diffKey));
  // Where base and ours are aligned, base slices are emitted with ours' text
  // (ours' own spacing and line breaks). Same pairing as merge3Seq computes.
  const baseToOurs = new Int32Array(tb.length).fill(-1);
  for (const r of diffRuns(ib, io)) {
    if (r.op === 'same') for (let k = r.aStart; k < r.aEnd; k++) baseToOurs[k] = r.bStart + (k - r.aStart);
  }
  const { slices } = merge3Seq(ib, io, it, 'theirs');
  let out = '';
  for (const s of slices) {
    for (let i = s.start; i < s.end; i++) {
      if (s.src === 'base') out += baseToOurs[i] >= 0 ? to[baseToOurs[i]] : tb[i];
      else out += s.src === 'ours' ? to[i] : tt[i];
    }
  }
  return lead + out + trail;
}

/**
 * Line-level three-way merge for concurrent edits. Lines keep their own line
 * endings. On conflict the `ours` side of the region is kept.
 */
export function merge3(base: string, ours: string, theirs: string): { text: string; conflicts: number } {
  if (ours === theirs) return { text: ours, conflicts: 0 };
  if (base === ours) return { text: theirs, conflicts: 0 };
  if (base === theirs) return { text: ours, conflicts: 0 };
  const lb = splitLines(base).map((l) => l.full);
  const lo = splitLines(ours).map((l) => l.full);
  const lt = splitLines(theirs).map((l) => l.full);
  const intern = new Interner();
  const { slices, conflicts } = merge3Seq(intern.ids(lb), intern.ids(lo), intern.ids(lt), 'ours');
  let text = '';
  for (const s of slices) {
    const src = s.src === 'base' ? lb : s.src === 'ours' ? lo : lt;
    for (let i = s.start; i < s.end; i++) text += src[i];
  }
  return { text, conflicts };
}
