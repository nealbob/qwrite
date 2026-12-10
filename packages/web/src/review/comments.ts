/**
 * Adding comments through the editor document, and the save request that
 * carries new threads to the server. Pure (no DOM): unit-tested.
 *
 * A new comment is a `comment` mark (a Pandoc Span with class qw-comment and
 * cid=<id>) over the selection, or a `commentPoint` atom at a collapsed
 * cursor. The thread itself (author, addressee, date, body) is sent in
 * `SaveBlocksRequest.threads` with the next save; the server turns the span
 * into CriticMarkup.
 */
import type { EditorState, Transaction } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { newCommentId, parseComments } from '@qwrite/core';
import { COMMENT_SPAN_ATTR, COMMENT_SPAN_CLASS, type Change, type CommentThread, type PandocAttr, type SaveBlocksRequest } from '@qwrite/core/types';
import { fromPM, isAllKeep, type Bookkeeping } from '../pandoc/doc';
import { commentId } from '../editor/schema';

/** The handle the server uses for a display name inside CriticMarkup (doc.ts handleOf). */
export function handleOf(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^\p{L}\p{N}_.-]/gu, '') || 'user'
  );
}

/** Local time, ISO-8601 minutes precision (as the server writes comment dates). */
export function commentDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const AI_RE = /^(claude|ai|assistant|agent|bot|gpt|chatgpt|codex|gemini|copilot)\b/i;

/** True if a comment author or addressee handle names an AI. */
export function isAiHandle(h: string | undefined): boolean {
  return !!h && AI_RE.test(h.replace(/^@/, ''));
}

/** Every comment id used in a doc (marks and points). */
export function docCommentIds(doc: PMNode): Set<string> {
  const ids = new Set<string>();
  doc.descendants((n) => {
    if (n.type.name === 'commentPoint') ids.add(commentId(n.attrs.pattr as PandocAttr));
    for (const m of n.marks) if (m.type.name === 'comment') ids.add(commentId(m.attrs.pattr as PandocAttr));
    return true;
  });
  ids.delete('');
  return ids;
}

/** Ranges of each comment anchor in the doc, by id (first occurrence wins for order). */
export function commentAnchors(doc: PMNode): Map<string, { from: number; to: number }> {
  const out = new Map<string, { from: number; to: number }>();
  doc.descendants((n, pos) => {
    if (n.type.name === 'commentPoint') {
      const id = commentId(n.attrs.pattr as PandocAttr);
      if (id && !out.has(id)) out.set(id, { from: pos, to: pos + n.nodeSize });
    }
    if (n.isText)
      for (const m of n.marks) {
        if (m.type.name !== 'comment') continue;
        const id = commentId(m.attrs.pattr as PandocAttr);
        const r = out.get(id);
        if (!r) out.set(id, { from: pos, to: pos + n.nodeSize });
        else if (r.to === pos) r.to = pos + n.nodeSize;
      }
    return true;
  });
  return out;
}

export interface NewComment {
  body: string;
  /** Display name of the human (DocPayload.user). */
  user: string;
  toAi: boolean;
  /** Existing thread ids (payload threads + pending), to keep ids unique. */
  existing: Iterable<string>;
  date?: string;
}

export type CommentResult =
  | { ok: true; tr: Transaction; thread: CommentThread; clipped: boolean; point: boolean }
  | { ok: false; error: string };

const OVERLAP = 'Comments cannot overlap. Reply to the existing comment, or select text outside it.';

/** Where a point comment sits, for its card: the section it is in and the words before it. */
export function pointContext(doc: PMNode, id: string): string {
  const at = commentAnchors(doc).get(id);
  if (!at) return '';
  let section = '';
  doc.descendants((n, pos) => {
    if (n.type.name === 'heading' && pos < at.from) section = n.textContent.trim();
    return pos < at.from;
  });
  const words = doc.textBetween(doc.resolve(at.from).start(), at.from, ' ', ' ').split(/\s+/).filter(Boolean);
  const before = words.length ? `after “${words.length > 5 ? '…' : ''}${words.slice(-5).join(' ')}”` : '';
  const out = [section && `in “${section}”`, before].filter(Boolean).join(', ') || 'at the start of a paragraph';
  return out[0].toUpperCase() + out.slice(1);
}

/**
 * Build the transaction that anchors a new comment at the selection. A
 * selection spanning several blocks is clipped to the part inside the first
 * textblock (`clipped: true`).
 */
export function addCommentTr(state: EditorState, c: NewComment): CommentResult {
  const body = c.body.trim();
  if (!body) return { ok: false, error: 'The comment is empty.' };
  const schema = state.schema;
  const { from, to, empty, $from } = state.selection;
  const id = newCommentId([...c.existing, ...docCommentIds(state.doc)]);
  const pattr: PandocAttr = ['', [COMMENT_SPAN_CLASS], [[COMMENT_SPAN_ATTR, id]]];
  const parent = $from.parent;
  if (!parent.isTextblock) return { ok: false, error: 'Select some text (or place the cursor in text) to comment.' };
  const markType = schema.marks.comment;
  const thread: CommentThread = {
    id,
    anchor: '',
    entries: [{ author: handleOf(c.user), ...(c.toAi ? { to: 'ai' } : {}), date: c.date ?? commentDate(), body }],
    start: 0,
    end: 0,
  };
  const tr = state.tr;
  if (empty) {
    // A point inside another comment's text would split that comment in two.
    const ids = (n: PMNode | null) => (n?.marks ?? []).filter((m) => m.type === markType).map((m) => commentId(m.attrs.pattr as PandocAttr));
    const after = ids($from.nodeAfter);
    if (ids($from.nodeBefore).some((x) => after.includes(x))) return { ok: false, error: OVERLAP };
    if (!parent.type.contentMatch.matchType(schema.nodes.commentPoint) && !parent.canReplaceWith($from.index(), $from.index(), schema.nodes.commentPoint))
      return { ok: false, error: 'Comments cannot be placed here.' };
    tr.insert(from, schema.nodes.commentPoint.create({ pattr }));
    return { ok: true, tr, thread, clipped: false, point: true };
  }
  if (!parent.type.allowsMarkType(markType)) return { ok: false, error: 'Comments cannot be anchored in code.' };
  let start = from;
  let end = Math.min(to, $from.end());
  const clipped = end < to;
  // Do not anchor on surrounding spaces.
  while (end > start && /\s/.test(state.doc.textBetween(end - 1, end, ' ', ' '))) end--;
  while (start < end && /\s/.test(state.doc.textBetween(start, start + 1, ' ', ' '))) start++;
  if (end <= start) return { ok: false, error: 'Select some text to comment.' };
  let overlaps = false;
  state.doc.nodesBetween(start, end, (n) => {
    if (n.type.name === 'commentPoint' || n.marks.some((m) => m.type === markType)) overlaps = true;
  });
  if (overlaps) return { ok: false, error: OVERLAP };
  thread.anchor = state.doc.textBetween(start, end);
  tr.addMark(start, end, markType.create({ pattr }));
  return { ok: true, tr, thread, clipped, point: false };
}

/**
 * The visual-mode save request: null if nothing changed. New threads ride
 * along in `threads` (the server only uses those referenced by a span).
 */
export function buildSaveRequest(
  doc: PMNode,
  bk: Bookkeeping,
  baseVersion: string,
  pending: Record<string, CommentThread>,
): SaveBlocksRequest | null {
  const items = fromPM(doc, bk);
  if (isAllKeep(items, bk)) return null;
  const req: SaveBlocksRequest = { baseVersion, items };
  if (Object.keys(pending).length) req.threads = { ...pending };
  return req;
}

/** Ranges of comment *markup* (everything of a thread except its anchor text). */
export function commentMarkupRanges(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const t of parseComments(text)) {
    if (t.anchor !== '' && text.startsWith('{==', t.start)) {
      const a0 = t.start + 3;
      const a1 = a0 + t.anchor.length;
      out.push([t.start, a0], [a1, t.end]);
    } else out.push([t.start, t.end]);
  }
  return out;
}

const within = (s: number, e: number, rs: Array<[number, number]>) => e <= s || rs.some(([a, b]) => s >= a && e <= b);

/**
 * Changes that only add or remove comment markup ({==, ==}{>>...<<}). They are
 * comments, not edits, so the review UI does not list them as changes.
 */
export function isCommentOnlyChange(c: Change, cur: Array<[number, number]>, base: Array<[number, number]>): boolean {
  return within(c.curStart, c.curEnd, cur) && within(c.baseStart, c.baseEnd, base);
}
