/**
 * Internal sequence-diff engine: Myers' O(ND) algorithm in linear space
 * (bidirectional "middle snake" bisection, as in diff-match-patch), working
 * on arrays of interned integer ids, plus a generic three-way merge built on
 * it. Not part of the public API.
 */

/** Interns strings to small integers so comparisons are cheap. */
export class Interner {
  private map = new Map<string, number>();
  id(s: string): number {
    let v = this.map.get(s);
    if (v === undefined) {
      v = this.map.size;
      this.map.set(s, v);
    }
    return v;
  }
  ids(arr: readonly string[]): Int32Array {
    const out = new Int32Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = this.id(arr[i]);
    return out;
  }
}

type Seq = ArrayLike<number>;

/** Above this amount of work (inner-loop steps) a sub-problem is not refined further. */
const WORK_LIMIT = 1e8;

/**
 * Marks which elements of `a` and `b` are not part of the common subsequence.
 * aChanged[i] = 1 if a[i] is deleted, bChanged[j] = 1 if b[j] is inserted.
 * The unchanged elements of a and b pair up in order.
 */
export function diffFlags(a: Seq, b: Seq): { aChanged: Uint8Array; bChanged: Uint8Array } {
  const aChanged = new Uint8Array(a.length);
  const bChanged = new Uint8Array(b.length);
  const budget = { work: 0 };
  const stack: Array<[number, number, number, number]> = [[0, a.length, 0, b.length]];
  while (stack.length) {
    let [x0, x1, y0, y1] = stack.pop()!;
    while (x0 < x1 && y0 < y1 && a[x0] === b[y0]) {
      x0++;
      y0++;
    }
    while (x1 > x0 && y1 > y0 && a[x1 - 1] === b[y1 - 1]) {
      x1--;
      y1--;
    }
    if (x0 === x1) {
      for (let y = y0; y < y1; y++) bChanged[y] = 1;
      continue;
    }
    if (y0 === y1) {
      for (let x = x0; x < x1; x++) aChanged[x] = 1;
      continue;
    }
    const split = budget.work < WORK_LIMIT ? bisect(a, b, x0, x1, y0, y1, budget) : null;
    if (!split || (split[0] === x0 && split[1] === y0) || (split[0] === x1 && split[1] === y1)) {
      for (let x = x0; x < x1; x++) aChanged[x] = 1;
      for (let y = y0; y < y1; y++) bChanged[y] = 1;
      continue;
    }
    // Push the second half first so the first half is processed first (not required).
    stack.push([split[0], x1, split[1], y1]);
    stack.push([x0, split[0], y0, split[1]]);
  }
  return { aChanged, bChanged };
}

function bisect(
  a: Seq,
  b: Seq,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  budget: { work: number },
): [number, number] | null {
  const len1 = x1 - x0;
  const len2 = y1 - y0;
  const maxD = Math.ceil((len1 + len2) / 2);
  const vOffset = maxD;
  const vLength = 2 * maxD + 2;
  const v1 = new Int32Array(vLength).fill(-1);
  const v2 = new Int32Array(vLength).fill(-1);
  v1[vOffset + 1] = 0;
  v2[vOffset + 1] = 0;
  const delta = len1 - len2;
  const front = delta % 2 !== 0;
  let k1start = 0;
  let k1end = 0;
  let k2start = 0;
  let k2end = 0;
  for (let d = 0; d < maxD; d++) {
    budget.work += 2 * d + 2;
    if (budget.work > WORK_LIMIT) return null;
    for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
      const k1Offset = vOffset + k1;
      let x: number;
      if (k1 === -d || (k1 !== d && v1[k1Offset - 1] < v1[k1Offset + 1])) x = v1[k1Offset + 1];
      else x = v1[k1Offset - 1] + 1;
      let y = x - k1;
      while (x < len1 && y < len2 && a[x0 + x] === b[y0 + y]) {
        x++;
        y++;
      }
      v1[k1Offset] = x;
      if (x > len1) k1end += 2;
      else if (y > len2) k1start += 2;
      else if (front) {
        const k2Offset = vOffset + delta - k1;
        if (k2Offset >= 0 && k2Offset < vLength && v2[k2Offset] !== -1) {
          const x2 = len1 - v2[k2Offset];
          if (x >= x2) return [x0 + x, y0 + y];
        }
      }
    }
    for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
      const k2Offset = vOffset + k2;
      let x: number;
      if (k2 === -d || (k2 !== d && v2[k2Offset - 1] < v2[k2Offset + 1])) x = v2[k2Offset + 1];
      else x = v2[k2Offset - 1] + 1;
      let y = x - k2;
      while (x < len1 && y < len2 && a[x1 - x - 1] === b[y1 - y - 1]) {
        x++;
        y++;
      }
      v2[k2Offset] = x;
      if (x > len1) k2end += 2;
      else if (y > len2) k2start += 2;
      else if (!front) {
        const k1Offset = vOffset + delta - k2;
        if (k1Offset >= 0 && k1Offset < vLength && v1[k1Offset] !== -1) {
          const fx = v1[k1Offset];
          const fy = vOffset + fx - k1Offset;
          if (fx >= len1 - x) return [x0 + fx, y0 + fy];
        }
      }
    }
  }
  return null;
}

export type OpKind = 'same' | 'del' | 'ins';

/** A run of the edit script, as index ranges into a and b. */
export interface OpRun {
  op: OpKind;
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

/**
 * Edit script as runs. Within each changed stretch (between two 'same' runs)
 * the deletion comes before the insertion.
 */
export function diffRuns(a: Seq, b: Seq): OpRun[] {
  const { aChanged, bChanged } = diffFlags(a, b);
  const runs: OpRun[] = [];
  let i = 0;
  let j = 0;
  const n = a.length;
  const m = b.length;
  while (i < n || j < m) {
    if (i < n && j < m && !aChanged[i] && !bChanged[j]) {
      const s = i;
      const t = j;
      while (i < n && j < m && !aChanged[i] && !bChanged[j]) {
        i++;
        j++;
      }
      runs.push({ op: 'same', aStart: s, aEnd: i, bStart: t, bEnd: j });
      continue;
    }
    const s = i;
    while (i < n && aChanged[i]) i++;
    if (i > s) runs.push({ op: 'del', aStart: s, aEnd: i, bStart: j, bEnd: j });
    const t = j;
    while (j < m && bChanged[j]) j++;
    if (j > t) runs.push({ op: 'ins', aStart: i, aEnd: i, bStart: t, bEnd: j });
    if (i === s && j === t) {
      // Should be unreachable: unchanged elements always pair up.
      throw new Error('diff: inconsistent change flags');
    }
  }
  return runs;
}

/** A hunk: base range [bs, be) replaced by side range [ss, se). */
interface Hunk {
  side: 0 | 1;
  bs: number;
  be: number;
  ss: number;
  se: number;
}

function hunksOf(base: Seq, side: Seq, which: 0 | 1): Hunk[] {
  const out: Hunk[] = [];
  const runs = diffRuns(base, side);
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    if (run.op === 'same') continue;
    // Coalesce a del run followed by an ins run.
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

function seqEqual(a: Seq, as: number, ae: number, b: Seq, bs: number, be: number): boolean {
  if (ae - as !== be - bs) return false;
  for (let i = 0; i < ae - as; i++) if (a[as + i] !== b[bs + i]) return false;
  return true;
}

/**
 * Three-way merge of id sequences. Returns, as a list of (source, start, end)
 * slices, the merged sequence, and the number of conflicting regions.
 * Changes on one side only are taken from that side. Overlapping changes that
 * differ are a conflict, resolved in favour of `prefer`. A pure insertion
 * that merely touches the boundary of a change on the other side is not a
 * conflict: it is placed before (or after) that change.
 */
export function merge3Seq(
  base: Seq,
  ours: Seq,
  theirs: Seq,
  prefer: 'ours' | 'theirs',
): { slices: Array<{ src: 'base' | 'ours' | 'theirs'; start: number; end: number }>; conflicts: number } {
  const all = [...hunksOf(base, ours, 0), ...hunksOf(base, theirs, 1)].sort(
    (h, k) => h.bs - k.bs || h.be - h.bs - (k.be - k.bs) || h.side - k.side,
  );
  const slices: Array<{ src: 'base' | 'ours' | 'theirs'; start: number; end: number }> = [];
  const push = (src: 'base' | 'ours' | 'theirs', start: number, end: number) => {
    if (end > start) slices.push({ src, start, end });
  };
  let conflicts = 0;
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
    push('base', pos, S);
    const sides = new Set(group.map((h) => h.side));
    if (sides.size === 1) {
      emitSide(group, S, E, push);
    } else {
      const o = group.filter((h) => h.side === 0);
      const t = group.filter((h) => h.side === 1);
      const oSlices = sideSlices(o, S, E);
      const tSlices = sideSlices(t, S, E);
      const oSeq = materialise(oSlices, base, ours, theirs);
      const tSeq = materialise(tSlices, base, ours, theirs);
      if (seqEqual(oSeq, 0, oSeq.length, tSeq, 0, tSeq.length)) {
        for (const s of oSlices) push(s.src, s.start, s.end);
      } else {
        conflicts++;
        for (const s of prefer === 'ours' ? oSlices : tSlices) push(s.src, s.start, s.end);
      }
    }
    pos = E;
  }
  push('base', pos, base.length);
  return { slices, conflicts };
}

function sideSlices(hunks: Hunk[], S: number, E: number) {
  const out: Array<{ src: 'base' | 'ours' | 'theirs'; start: number; end: number }> = [];
  let p = S;
  for (const h of hunks) {
    if (h.bs > p) out.push({ src: 'base', start: p, end: h.bs });
    if (h.se > h.ss) out.push({ src: h.side === 0 ? 'ours' : 'theirs', start: h.ss, end: h.se });
    p = h.be;
  }
  if (E > p) out.push({ src: 'base', start: p, end: E });
  return out;
}

function emitSide(
  hunks: Hunk[],
  S: number,
  E: number,
  push: (src: 'base' | 'ours' | 'theirs', start: number, end: number) => void,
) {
  for (const s of sideSlices(hunks, S, E)) push(s.src, s.start, s.end);
}

function materialise(
  slices: Array<{ src: 'base' | 'ours' | 'theirs'; start: number; end: number }>,
  base: Seq,
  ours: Seq,
  theirs: Seq,
): number[] {
  const out: number[] = [];
  for (const s of slices) {
    const src = s.src === 'base' ? base : s.src === 'ours' ? ours : theirs;
    for (let i = s.start; i < s.end; i++) out.push(src[i]);
  }
  return out;
}
