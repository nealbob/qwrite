/**
 * Reconciling the editor with a DocPayload returned by the server (after a
 * save, or a reload after an outside edit), without disturbing the cursor.
 *
 * Inputs: the doc as it was when the request was sent (`sentDoc`), the
 * mapping from `sentDoc` to the editor's current doc (empty when the user has
 * not typed since), and the server's new blocks.
 *
 * 1. Align sentDoc's top-level nodes with the server doc's (LCS on equality of
 *    the nodes' Pandoc AST).
 * 2. Matched nodes: map their range into the current doc and give every
 *    top-level node inside it the new block id. If the user edited the node
 *    meanwhile it no longer equals the snapshot, so it is saved as an edit of
 *    the new block (never wrongly kept).
 * 3. Unmatched regions ("gaps": the server's version differs, e.g. a merge or
 *    Pandoc normalisation): if the user did not touch that region since the
 *    request, replace it with the server's nodes; if they did, keep the
 *    user's version (like merge3's "keep ours") as new content.
 * 4. Every other top-level node loses its origin (new content), so stale
 *    block ids can never produce a `keep`.
 * The new Bookkeeping snapshots the server's nodes.
 */
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import type { Mappable } from '@tiptap/pm/transform';
import type { Transaction } from '@tiptap/pm/state';
import type { DocBlock } from '@qwrite/core/types';
import { buildBookkeeping, sameAst, toPM, type Bookkeeping } from './doc';

export function children(doc: PMNode): PMNode[] {
  const out: PMNode[] = [];
  doc.forEach((n) => out.push(n));
  return out;
}

/** Index pairs [i, j] of an LCS alignment of a and b, increasing. */
export function alignNodes(a: PMNode[], b: PMNode[]): Array<[number, number]> {
  const eq = (i: number, j: number) => sameAst(a[i], b[j]);
  let p = 0;
  while (p < a.length && p < b.length && eq(p, p)) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && eq(a.length - 1 - s, b.length - 1 - s)) s++;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < p; i++) pairs.push([i, i]);
  const n = a.length - p - s;
  const m = b.length - p - s;
  if (n > 0 && m > 0 && n * m <= 4_000_000) {
    const dp: Uint32Array[] = [];
    for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i][j] = eq(p + i, p + j) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (eq(p + i, p + j)) {
        pairs.push([p + i, p + j]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
  }
  for (let k = s; k > 0; k--) pairs.push([a.length - k, b.length - k]);
  return pairs;
}

function offsets(doc: PMNode): number[] {
  const out: number[] = [];
  doc.forEach((_n, off) => out.push(off));
  return out;
}

/**
 * Turn node `cur` at `pos` into `next` (same type) with minimal changes. Where the two have the
 * same shape (same number and types of children: table rows and cells, list items...) it recurses,
 * so a difference only in attributes (e.g. the column specs on every cell of a table whose widths
 * came back from the server re-derived) is a set of attribute steps, which leave positions and
 * the cursor alone. A plain replace there would map a cursor inside the table out of it.
 */
function patchNode(tr: Transaction, pos: number, cur: PMNode, next: PMNode) {
  if (!cur.hasMarkup(next.type, next.attrs, next.marks)) tr.setNodeMarkup(pos, undefined, next.attrs, next.marks);
  if (cur.isLeaf) return;
  if (!cur.isTextblock && cur.childCount === next.childCount && cur.childCount > 0) {
    let same = true;
    for (let i = 0; i < cur.childCount && same; i++) same = cur.child(i).type === next.child(i).type;
    if (same) {
      const offs: number[] = [];
      cur.forEach((_c, off) => offs.push(off));
      // Back to front, so the offsets of earlier children stay valid.
      for (let i = cur.childCount - 1; i >= 0; i--) {
        const a = cur.child(i);
        const b = next.child(i);
        if (!a.eq(b)) patchNode(tr, pos + 1 + offs[i], a, b);
      }
      return;
    }
  }
  const start = cur.content.findDiffStart(next.content);
  if (start == null) return;
  let { a: endA, b: endB } = cur.content.findDiffEnd(next.content)!;
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) {
    endA += overlap;
    endB += overlap;
  }
  tr.replace(pos + 1 + start, pos + 1 + endA, next.slice(start, endB));
}

export interface SyncResult {
  bk: Bookkeeping;
  /** True if document content (not just origin attrs) was replaced. */
  replaced: boolean;
  /** True if the server's version differs from sentDoc at all. */
  differs: boolean;
}

/**
 * Fill `tr` (a transaction on the current editor state) so that the editor
 * matches the server where safe, and return the new bookkeeping.
 */
export function syncWithServer(
  tr: Transaction,
  sentDoc: PMNode,
  mapping: Mappable,
  blocks: DocBlock[],
  schema: Schema,
): SyncResult {
  const newDoc = toPM(blocks, schema);
  const a = children(sentDoc);
  const b = children(newDoc);
  const aOff = offsets(sentDoc);
  const bOff = offsets(newDoc);
  const pairs = alignNodes(a, b);
  const cur = tr.doc;
  const curNodes = children(cur);
  const curOff = offsets(cur);
  const desired: Array<string | null> = curNodes.map(() => null);

  // Binary search on sorted `curOff` keeps matching and gap lookups O(log N) instead of O(N^2).
  const firstAtOrAfter = (pos: number): number => {
    let lo = 0;
    let hi = curOff.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (curOff[mid] < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const assign = (from: number, to: number, origin: string | null) => {
    for (let k = firstAtOrAfter(from); k < curNodes.length; k++) {
      const s = curOff[k];
      if (s >= to) break;
      if (s + curNodes[k].nodeSize <= to) desired[k] = origin;
    }
  };
  const curOffSet = new Set(curOff);

  for (const [i, j] of pairs) {
    const from = mapping.map(aOff[i], 1);
    const to = mapping.map(aOff[i] + a[i].nodeSize, -1);
    if (to > from) assign(from, to, b[j].attrs.origin);
  }

  // Gaps between matched pairs.
  const replacements: Array<{ from: number; to: number; nodes: PMNode[]; inner?: PMNode[] }> = [];
  const bounds: Array<[number, number]> = [[-1, -1], ...pairs, [a.length, b.length]];
  let differs = a.length !== b.length || pairs.length !== a.length;
  for (let k = 0; k + 1 < bounds.length; k++) {
    const [i0, j0] = bounds[k];
    const [i1, j1] = bounds[k + 1];
    if (i1 - i0 <= 1 && j1 - j0 <= 1) continue;
    differs = true;
    const sentFrom = i0 < 0 ? 0 : aOff[i0] + a[i0].nodeSize;
    const sentTo = i1 >= a.length ? sentDoc.content.size : aOff[i1];
    const newNodes = b.slice(j0 + 1, j1);
    if (sentFrom === sentTo) {
      const at = mapping.map(sentFrom, -1);
      if (curOffSet.has(at) || at === cur.content.size) replacements.push({ from: at, to: at, nodes: newNodes });
      continue;
    }
    const from = mapping.map(sentFrom, 1);
    const to = mapping.map(sentTo, -1);
    if (to < from) continue; // user deleted the region: keep theirs
    const ks: number[] = [];
    for (let idx = firstAtOrAfter(from); idx < curNodes.length; idx++) {
      const s = curOff[idx];
      if (s >= to) break;
      if (s + curNodes[idx].nodeSize <= to) ks.push(idx);
    }
    const sentGap = a.slice(i0 + 1, i1);
    const startsOk = ks.length > 0 && curOff[ks[0]] === from;
    const endsOk = ks.length > 0 && curOff[ks[ks.length - 1]] + curNodes[ks[ks.length - 1]].nodeSize === to;
    const untouched =
      startsOk && endsOk && ks.length === sentGap.length && ks.every((idx, n) => sameAst(curNodes[idx], sentGap[n]));
    if (!untouched) continue;
    // Never delete an empty paragraph that currently holds the user's cursor.
    if (
      newNodes.length === 0 &&
      sentGap.every((n) => n.type.name === 'paragraph' && n.childCount === 0) &&
      tr.selection.from >= from &&
      tr.selection.to <= to
    ) {
      continue;
    }
    // Same shape: patch inside each node so the cursor stays where it is.
    const sameShape = newNodes.length === ks.length && newNodes.every((n, i) => n.type === curNodes[ks[i]].type);
    replacements.push({ from, to, nodes: newNodes, inner: sameShape ? ks.map((idx) => curNodes[idx]) : undefined });
  }

  // Origins first (attr steps do not move positions), then replacements back to front.
  curNodes.forEach((n, k) => {
    if ((n.attrs.origin ?? null) !== desired[k]) tr.setNodeAttribute(curOff[k], 'origin', desired[k]);
  });
  replacements.sort((x, y) => y.from - x.from);
  for (const r of replacements) {
    if (r.inner) {
      let pos = r.to;
      for (let i = r.nodes.length - 1; i >= 0; i--) {
        const cur = r.inner[i];
        const next = r.nodes[i];
        pos -= cur.nodeSize;
        patchNode(tr, pos, cur, next);
      }
    } else if (r.nodes.length) tr.replaceWith(r.from, r.to, r.nodes);
    else tr.delete(r.from, r.to);
  }
  if (tr.doc.childCount === 0) tr.insert(0, schema.nodes.paragraph.create());

  return { bk: buildBookkeeping(newDoc, blocks), replaced: replacements.length > 0, differs };
}
