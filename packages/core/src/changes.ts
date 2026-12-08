import { isSelf, type AuthorRange, type Change, type ChangeSet, type Version } from './types.js';
import { diffRuns, Interner, merge3Seq } from './diff.js';
import { hashText } from './blocks.js';
import { diffKey, tokenizeForDiff } from './tokens.js';

/*
 * Tracked changes derived from a chain of versions.
 *
 * 1. Attribution. Walk the chain keeping an attributed token sequence: every
 *    token remembers which version inserted it (0 = baseline) and, for
 *    baseline tokens, which version deleted it. Tokens inserted by one version
 *    and removed by a later one simply disappear.
 *
 * 2. Changes. The changes themselves come from a direct token diff of the
 *    baseline against the current text, so they always describe exactly the
 *    real difference (history that cancels out produces nothing). Each
 *    deleted/inserted token takes its author from the attributed sequence;
 *    tokens the two diffs align differently inherit the author of their
 *    neighbours.
 *
 * 3. Grouping. Within a changed region, consecutive tokens by the same author
 *    form one Change; a deletion and insertion by the same author pair up as
 *    a 'replace'. Whitespace tokens take the author of the adjacent word.
 *    Two changes by the same author separated only by spaces/tabs are merged
 *    ("quick brown" -> "slow red" is one replace, not two).
 *
 * Whitespace policy. Diffs run on tokens whose adjacent whitespace is
 * coalesced, and all "soft" whitespace (space, tab, a single line break plus
 * indentation) compares equal, so re-wrapped text aligns word for word. A
 * difference that is whitespace on both sides is then *hidden* (produces no
 * Change) unless it adds or removes a blank line, changes the indentation
 * after a line break (significant in code and lists), sits at the very start
 * of the text, or removes/adds whitespace outright (joining or splitting
 * words). Whitespace differences touching a real change are carried inside
 * that change. So re-wrapping a paragraph produces no redlines. Hidden differences are
 * still part of baseText/curText: acceptAll/rejectAll return the exact
 * texts, and accepting (rejecting) the *last* remaining change returns
 * curText (baseText), absorbing any hidden whitespace differences, so
 * one-at-a-time accept/reject converges exactly.
 */

interface Tok {
  text: string;
  id: number;
}

function tokensOf(text: string, intern: Interner): Tok[] {
  return tokenizeForDiff(text).map((t) => ({ text: t, id: intern.id(diffKey(t)) }));
}

const WS_RE = /^\s+$/;
const NL_RE = /\r\n|\r|\n/g;

function countNewlines(s: string): number {
  return s.match(NL_RE)?.length ?? 0;
}

interface PendingChange {
  baseStart: number;
  baseEnd: number;
  curStart: number;
  curEnd: number;
  key: string;
  vers: Set<number>;
  /** Index of the region it came from; first/last flags for merging. */
  region: number;
  firstInRegion: boolean;
  lastInRegion: boolean;
}

export interface ComputeOptions {
  /**
   * The human's edits are not tracked: inside a changed region that holds an AI
   * edit, the human's tokens are credited to that AI change, so a human tweak
   * to a pending AI change shows as (and is accepted/rejected with) the AI
   * change instead of as a separate human change. Authorship ranges are not
   * affected. Regions with no AI edit keep their human author.
   */
  absorbHuman?: boolean;
  /**
   * Who wrote the baseline text (ranges over `versions[0].text`), for the authorship ranges: baseline
   * text still in the current text keeps these authors instead of `versions[0]`'s. Changes are not
   * affected. Gaps fall back to `versions[0]`.
   */
  baseAuthorship?: Array<Pick<AuthorRange, 'start' | 'end' | 'author' | 'authorKind' | 'self'>>;
}

export function computeChanges(versions: Version[], opts: ComputeOptions = {}): ChangeSet & { authorship: AuthorRange[] } {
  if (versions.length === 0) return { baseText: '', curText: '', changes: [], authorship: [] };
  const baseText = versions[0].text;
  const curText = versions[versions.length - 1].text;
  const intern = new Interner();
  const keyOf = (v: number) => `${versions[v].author}\u0000${versions[v].authorKind}\u0000${isSelf(versions[v]) ? 1 : 0}`;

  // ---- 1. attributed token sequence over the chain ----
  const baseToks = tokensOf(baseText, intern);
  let itemTok: number[] = baseToks.map((t) => t.id);
  let itemIns: number[] = baseToks.map(() => 0);
  let itemDel: number[] = baseToks.map(() => -1);
  let curToks = baseToks;
  for (let v = 1; v < versions.length; v++) {
    const next = v === versions.length - 1 ? tokensOf(curText, intern) : tokensOf(versions[v].text, intern);
    const live: number[] = [];
    for (let k = 0; k < itemTok.length; k++) if (itemDel[k] < 0) live.push(itemTok[k]);
    const b = next.map((t) => t.id);
    const runs = diffRuns(live, b);
    const nTok: number[] = [];
    const nIns: number[] = [];
    const nDel: number[] = [];
    let p = 0;
    const pushItem = (k: number) => {
      nTok.push(itemTok[k]);
      nIns.push(itemIns[k]);
      nDel.push(itemDel[k]);
    };
    const flush = () => {
      while (p < itemTok.length && itemDel[p] >= 0) pushItem(p++);
    };
    for (const r of runs) {
      if (r.op === 'same') {
        for (let k = r.aStart; k < r.aEnd; k++) {
          flush();
          pushItem(p++);
        }
      } else if (r.op === 'del') {
        for (let k = r.aStart; k < r.aEnd; k++) {
          flush();
          const q = p++;
          if (itemIns[q] === 0) {
            nTok.push(itemTok[q]);
            nIns.push(0);
            nDel.push(v);
          }
        }
      } else {
        flush();
        for (let j = r.bStart; j < r.bEnd; j++) {
          nTok.push(b[j]);
          nIns.push(v);
          nDel.push(-1);
        }
      }
    }
    while (p < itemTok.length) pushItem(p++);
    itemTok = nTok;
    itemIns = nIns;
    itemDel = nDel;
    curToks = next;
  }
  const baseDelBy: number[] = [];
  const curInsBy: number[] = [];
  /** For each current token from the baseline: its index among the baseline tokens (else -1). */
  const curBaseIdx: number[] = [];
  for (let k = 0, b = 0; k < itemTok.length; k++) {
    if (itemIns[k] === 0) baseDelBy.push(itemDel[k]);
    if (itemDel[k] < 0) {
      curInsBy.push(itemIns[k]);
      curBaseIdx.push(itemIns[k] === 0 ? b : -1);
    }
    if (itemIns[k] === 0) b++;
  }

  // ---- authorship ----
  const authorship: AuthorRange[] = [];
  {
    const baseAuth = opts.baseAuthorship?.length ? opts.baseAuthorship : null;
    const baseTokOff = baseAuth ? offsets(baseToks) : [];
    let r = 0;
    /** Who wrote baseline token `i` (baseAuthorship), else versions[0]. */
    const baseWho = (i: number) => {
      if (!baseAuth || i < 0) return versions[0];
      const at = baseTokOff[i];
      while (r > 0 && baseAuth[r].start > at) r--;
      while (r < baseAuth.length - 1 && baseAuth[r].end <= at) r++;
      const a = baseAuth[r];
      return a.start <= at && at < a.end ? a : versions[0];
    };
    let pos = 0;
    for (let j = 0; j < curToks.length; j++) {
      const v = curInsBy[j] ?? 0;
      const len = curToks[j].text.length;
      const last = authorship[authorship.length - 1];
      const ver = v === 0 ? baseWho(curBaseIdx[j] ?? -1) : versions[v];
      if (last && last.author === ver.author && last.authorKind === ver.authorKind && isSelf(last) === isSelf(ver)) last.end += len;
      else authorship.push({ start: pos, end: pos + len, author: ver.author, authorKind: ver.authorKind, ...(ver.self !== undefined ? { self: ver.self } : {}) });
      pos += len;
    }
  }

  // ---- 2. direct diff baseline -> current ----
  const baseOff = offsets(baseToks);
  const curOff = offsets(curToks);
  const runs = diffRuns(
    baseToks.map((t) => t.id),
    curToks.map((t) => t.id),
  );
  const pending: PendingChange[] = [];
  const lastV = versions.length - 1;
  // Regions: maximal stretches of differing tokens. Whitespace tokens that
  // the diff aligned (same key) but whose text differs are differences too.
  const regions: Array<{ i0: number; i1: number; j0: number; j1: number }> = [];
  {
    let open: { i0: number; i1: number; j0: number; j1: number } | null = null;
    const add = (i0: number, i1: number, j0: number, j1: number) => {
      if (open && open.i1 === i0 && open.j1 === j0) {
        open.i1 = i1;
        open.j1 = j1;
      } else {
        if (open) regions.push(open);
        open = { i0, i1, j0, j1 };
      }
    };
    for (const run of runs) {
      if (run.op === 'same') {
        for (let k = 0; k < run.aEnd - run.aStart; k++) {
          const i = run.aStart + k;
          const j = run.bStart + k;
          if (baseToks[i].text !== curToks[j].text) add(i, i + 1, j, j + 1);
          else if (open) {
            regions.push(open);
            open = null;
          }
        }
      } else add(run.aStart, run.aEnd, run.bStart, run.bEnd);
    }
    if (open) regions.push(open);
  }
  let regionIdx = 0;
  for (const { i0, i1, j0, j1 } of regions) {
    const bs = baseOff[i0];
    const be = baseOff[i1];
    const cs = curOff[j0];
    const ce = curOff[j1];
    const del = baseText.slice(bs, be);
    const ins = curText.slice(cs, ce);
    if (del === ins) continue;
    const allWs = (del === '' || WS_RE.test(del)) && (ins === '' || WS_RE.test(ins));
    if (allWs) {
      const sameBreak = countNewlines(del) >= 2 === countNewlines(ins) >= 2;
      const atStart = cs === 0 || bs === 0;
      const indentChanged = /[\r\n]/.test(del) && /[\r\n]/.test(ins) && indentOf(del) !== indentOf(ins);
      // Whitespace removed or added outright (words joined/split) is visible.
      if (sameBreak && !atStart && !indentChanged && del !== '' && ins !== '') continue;
    }

    // per-token version attribution
    const delV = fillAuthors(
      baseToks.slice(i0, i1),
      baseDelBy.slice(i0, i1).map((v) => (v > 0 ? v : -1)),
    );
    const insV = fillAuthors(
      curToks.slice(j0, j1),
      curInsBy.slice(j0, j1).map((v) => (v > 0 ? v : -1)),
    );
    const fallback = insV.find((v) => v >= 0) ?? delV.find((v) => v >= 0) ?? lastV;
    for (let k = 0; k < delV.length; k++) if (delV[k] < 0) delV[k] = fallback;
    for (let k = 0; k < insV.length; k++) if (insV[k] < 0) insV[k] = fallback;
    if (opts.absorbHuman) {
      // Credit the user's part of a region to the (latest) edit by someone else (an AI, a collaborator) in it.
      const ai = [...insV, ...delV].filter((v) => !isSelf(versions[v])).sort((x, y) => y - x)[0];
      if (ai !== undefined) {
        for (let k = 0; k < delV.length; k++) if (isSelf(versions[delV[k]])) delV[k] = ai;
        for (let k = 0; k < insV.length; k++) if (isSelf(versions[insV[k]])) insV[k] = ai;
      }
    }

    const delRuns = runsByKey(delV, keyOf);
    const insRuns = runsByKey(insV, keyOf);
    let d = 0;
    let n = 0;
    let bPos = i0;
    let cPos = j0;
    const regionChanges: PendingChange[] = [];
    while (d < delRuns.length || n < insRuns.length) {
      const dr = delRuns[d];
      const nr = insRuns[n];
      const pc: PendingChange = {
        baseStart: baseOff[bPos],
        baseEnd: baseOff[bPos],
        curStart: curOff[cPos],
        curEnd: curOff[cPos],
        key: '',
        vers: new Set(),
        region: regionIdx,
        firstInRegion: false,
        lastInRegion: false,
      };
      if (dr && nr && dr.key === nr.key) {
        bPos += dr.len;
        cPos += nr.len;
        pc.key = dr.key;
        dr.vers.forEach((v) => pc.vers.add(v));
        nr.vers.forEach((v) => pc.vers.add(v));
        d++;
        n++;
      } else if (dr) {
        bPos += dr.len;
        pc.key = dr.key;
        dr.vers.forEach((v) => pc.vers.add(v));
        d++;
      } else {
        cPos += nr.len;
        pc.key = nr.key;
        nr.vers.forEach((v) => pc.vers.add(v));
        n++;
      }
      pc.baseEnd = baseOff[bPos];
      pc.curEnd = curOff[cPos];
      regionChanges.push(pc);
    }
    regionChanges[0].firstInRegion = true;
    regionChanges[regionChanges.length - 1].lastInRegion = true;
    pending.push(...regionChanges);
    regionIdx++;
  }

  // ---- 3. merge same-author changes separated only by spaces/tabs ----
  const merged: PendingChange[] = [];
  for (const pc of pending) {
    const prev = merged[merged.length - 1];
    if (prev && prev.lastInRegion && pc.firstInRegion && prev.key === pc.key) {
      const gapBase = baseText.slice(prev.baseEnd, pc.baseStart);
      const gapCur = curText.slice(prev.curEnd, pc.curStart);
      if (gapBase === gapCur && /^[ \t]+$/.test(gapBase)) {
        prev.baseEnd = pc.baseEnd;
        prev.curEnd = pc.curEnd;
        pc.vers.forEach((v) => prev.vers.add(v));
        prev.lastInRegion = pc.lastInRegion;
        continue;
      }
    }
    merged.push(pc);
  }

  // ---- build Change objects ----
  const usedIds = new Set<string>();
  const changes: Change[] = merged.map((pc) => {
    const vers = [...pc.vers].filter((v) => keyOf(v) === pc.key).sort((a, b) => a - b);
    const v0 = vers.length ? vers[vers.length - 1] : lastV;
    const deleted = baseText.slice(pc.baseStart, pc.baseEnd);
    const inserted = curText.slice(pc.curStart, pc.curEnd);
    const msgs: string[] = [];
    for (const v of vers) {
      const m = versions[v].message;
      if (m && !msgs.includes(m)) msgs.push(m);
    }
    let id = 'ch' + hashText(`${pc.baseStart}\u0001${deleted}\u0001${inserted}\u0001${pc.key}`).slice(0, 12);
    let k = 1;
    while (usedIds.has(id)) id = id.replace(/(-\d+)?$/, `-${k++}`);
    usedIds.add(id);
    const ch: Change = {
      id,
      kind: deleted && inserted ? 'replace' : inserted ? 'insert' : 'delete',
      author: versions[v0].author,
      authorKind: versions[v0].authorKind,
      baseStart: pc.baseStart,
      baseEnd: pc.baseEnd,
      curStart: pc.curStart,
      curEnd: pc.curEnd,
      deleted,
      inserted,
    };
    if (versions[v0].self !== undefined) ch.self = versions[v0].self;
    if (msgs.length) ch.message = msgs.join('\n');
    if (versions[v0].date) ch.date = versions[v0].date;
    const shas: string[] = [];
    for (const v of vers) {
      const s = versions[v].sha;
      if (v > 0 && s && !shas.includes(s)) shas.push(s);
    }
    if (shas.length) ch.shas = shas;
    return ch;
  });

  return { baseText, curText, changes, authorship };
}

/** Horizontal whitespace after the last line break. */
function indentOf(ws: string): string {
  return ws.slice(Math.max(ws.lastIndexOf('\n'), ws.lastIndexOf('\r')) + 1);
}

function offsets(toks: Tok[]): number[] {
  const off = new Array<number>(toks.length + 1);
  off[0] = 0;
  for (let i = 0; i < toks.length; i++) off[i + 1] = off[i] + toks[i].text.length;
  return off;
}

/**
 * Whitespace tokens and tokens of unknown author (-1) take the author of the
 * nearest non-whitespace known token on the same side (previous first).
 */
function fillAuthors(toks: Tok[], vers: number[]): number[] {
  const out = vers.slice();
  const anchor = (k: number) => out[k] >= 0 && !WS_RE.test(toks[k].text);
  const hasAnchor = out.some((_, k) => anchor(k));
  if (!hasAnchor) {
    // only whitespace or unknown: fill unknowns from any known token
    const known = out.find((v) => v >= 0);
    return out.map((v) => (v >= 0 ? v : known ?? -1));
  }
  const res = out.slice();
  for (let k = 0; k < out.length; k++) {
    if (anchor(k)) continue;
    let found = -1;
    for (let q = k - 1; q >= 0; q--)
      if (anchor(q)) {
        found = out[q];
        break;
      }
    if (found < 0)
      for (let q = k + 1; q < out.length; q++)
        if (anchor(q)) {
          found = out[q];
          break;
        }
    res[k] = found;
  }
  return res;
}

function runsByKey(vers: number[], keyOf: (v: number) => string) {
  const runs: Array<{ key: string; len: number; vers: Set<number> }> = [];
  for (const v of vers) {
    const key = keyOf(v);
    const last = runs[runs.length - 1];
    if (last && last.key === key) {
      last.len++;
      last.vers.add(v);
    } else runs.push({ key, len: 1, vers: new Set([v]) });
  }
  return runs;
}

function findChange(set: ChangeSet, id: string): Change {
  const c = set.changes.find((x) => x.id === id);
  if (!c) throw new Error(`change not found: ${id}`);
  return c;
}

/** New baseline text: the baseline with just this change applied. */
export function acceptChange(set: ChangeSet, id: string): string {
  const c = findChange(set, id);
  if (set.changes.length === 1) return set.curText; // absorbs hidden whitespace differences
  return set.baseText.slice(0, c.baseStart) + c.inserted + set.baseText.slice(c.baseEnd);
}

/** New current text: the current text with just this change undone. */
export function rejectChange(set: ChangeSet, id: string): string {
  const c = findChange(set, id);
  if (set.changes.length === 1) return set.baseText; // absorbs hidden whitespace differences
  return set.curText.slice(0, c.curStart) + c.deleted + set.curText.slice(c.curEnd);
}

/** New baseline text: the baseline with just these changes applied (all of them: the current text). */
export function acceptChanges(set: ChangeSet, ids: string[]): string {
  const picked = [...new Set(ids)].map((id) => findChange(set, id));
  if (picked.length === set.changes.length) return set.curText; // absorbs hidden whitespace differences
  let out = set.baseText;
  for (const c of picked.sort((a, b) => b.baseStart - a.baseStart || b.baseEnd - a.baseEnd)) out = out.slice(0, c.baseStart) + c.inserted + out.slice(c.baseEnd);
  return out;
}

export function acceptAll(set: ChangeSet): string {
  return set.curText;
}

export function rejectAll(set: ChangeSet): string {
  return set.baseText;
}

/**
 * Fold an untracked edit (prev -> next) into the baseline, so it does not show
 * as a pending change while the changes already pending stay pending.
 *
 * Token-level three-way merge with `prev` as the base, the baseline as "ours"
 * and `next` as "theirs". Where the edit touches text that differs between
 * baseline and prev (a pending change), the baseline is kept for that region:
 * the edit then shows as part of that pending change rather than silently
 * accepting it. Elsewhere the edit is applied, with its exact text (whitespace
 * included) wherever the baseline and prev agree exactly.
 *
 * foldEdit(b, p, n) === n when b === p (nothing pending).
 */
export function foldEdit(baseline: string, prev: string, next: string): string {
  if (prev === next) return baseline;
  if (baseline === prev) return next;
  const intern = new Interner();
  const tb = tokenizeForDiff(prev);
  const to = tokenizeForDiff(baseline);
  const tt = tokenizeForDiff(next);
  const ib = intern.ids(tb.map(diffKey));
  const io = intern.ids(to.map(diffKey));
  const it = intern.ids(tt.map(diffKey));
  const pair = (a: Int32Array, b: Int32Array) => {
    const m = new Int32Array(a.length).fill(-1);
    for (const r of diffRuns(a, b)) if (r.op === 'same') for (let k = r.aStart; k < r.aEnd; k++) m[k] = r.bStart + (k - r.aStart);
    return m;
  };
  const toOurs = pair(ib, io);
  const toTheirs = pair(ib, it);
  const { slices } = merge3Seq(ib, io, it, 'ours');
  let out = '';
  for (const s of slices) {
    for (let i = s.start; i < s.end; i++) {
      if (s.src === 'ours') out += to[i];
      else if (s.src === 'theirs') out += tt[i];
      else {
        const o = toOurs[i];
        const t = toTheirs[i];
        // Unchanged on both sides by key; carry the edit's exact text unless the
        // baseline already differs here (a hidden whitespace difference).
        if (o >= 0 && to[o] === tb[i] && t >= 0) out += tt[t];
        else out += o >= 0 ? to[o] : tb[i];
      }
    }
  }
  return out;
}
