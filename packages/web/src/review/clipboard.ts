/**
 * Copy / cut / paste of commented text. A comment anchor is a `comment` mark (or a `commentPoint`
 * atom) carrying the thread id, so it already travels in the clipboard HTML; this plugin decides
 * what the pasted anchors mean:
 *  - the original anchor is gone from the document (cut, then paste: a move): keep the id, and
 *    re-register the thread if the save in between had already removed it;
 *  - the original anchor is still there (copy): the paste becomes a new thread with a fresh id and
 *    a copy of the conversation;
 *  - the thread is unknown (copied from elsewhere): the anchor is dropped, the text is kept.
 */
import { Plugin } from '@tiptap/pm/state';
import { Fragment, Slice, type Mark, type Node as PMNode } from '@tiptap/pm/model';
import { newCommentId } from '@qwrite/core';
import type { CommentThread, PandocAttr } from '@qwrite/core/types';
import { COMMENT_SPAN_ATTR } from '@qwrite/core/types';
import type { DocController } from '../editor/controller';
import { commentId } from '../editor/schema';
import { docCommentIds } from './comments';

/** Threads of the last copy / cut, so a cut thread survives the save that removes it from the file. */
const clip = new Map<string, CommentThread>();

function sliceIds(slice: Slice): Set<string> {
  const ids = new Set<string>();
  slice.content.descendants((n) => {
    if (n.type.name === 'commentPoint') ids.add(commentId(n.attrs.pattr as PandocAttr));
    for (const m of n.marks) if (m.type.name === 'comment') ids.add(commentId(m.attrs.pattr as PandocAttr));
    return true;
  });
  ids.delete('');
  return ids;
}

function remap(frag: Fragment, pick: (id: string) => string | null): Fragment {
  const out: PMNode[] = [];
  const newAttr = (pattr: PandocAttr, id: string): PandocAttr => [pattr[0], pattr[1], pattr[2].map(([k, v]) => (k === COMMENT_SPAN_ATTR ? [k, id] : [k, v])) as PandocAttr[2]];
  frag.forEach((node) => {
    let n = node;
    if (n.type.name === 'commentPoint') {
      const id = pick(commentId(n.attrs.pattr as PandocAttr));
      if (id === null) return;
      out.push(n.type.create({ ...n.attrs, pattr: newAttr(n.attrs.pattr as PandocAttr, id) }, null, n.marks));
      return;
    }
    if (n.content.size) n = n.copy(remap(n.content, pick));
    if (n.marks.some((m) => m.type.name === 'comment')) {
      const marks: Mark[] = [];
      for (const m of n.marks) {
        if (m.type.name !== 'comment') {
          marks.push(m);
          continue;
        }
        const id = pick(commentId(m.attrs.pattr as PandocAttr));
        if (id !== null) marks.push(m.type.create({ ...m.attrs, pattr: newAttr(m.attrs.pattr as PandocAttr, id) }));
      }
      n = n.mark(marks);
    }
    out.push(n);
  });
  return Fragment.fromArray(out);
}

export function commentClipboardPlugin(c: DocController): Plugin {
  const remember = (slice: Slice) => {
    const payload = c.store.get().payload;
    for (const id of sliceIds(slice)) {
      const t = c.pendingThreads[id] ?? payload?.threads[id];
      if (t) clip.set(id, t);
    }
  };
  return new Plugin({
    props: {
      handleDOMEvents: {
        copy: (view) => {
          remember(view.state.selection.content());
          return false;
        },
        cut: (view) => {
          remember(view.state.selection.content());
          return false;
        },
      },
      transformPasted(slice, view) {
        const ids = sliceIds(slice);
        if (!ids.size) return slice;
        const payload = c.store.get().payload;
        const inDoc = docCommentIds(view.state.doc);
        const used = [...inDoc, ...Object.keys(payload?.threads ?? {}), ...Object.keys(c.pendingThreads)];
        const map = new Map<string, string | null>();
        let added = false;
        for (const id of ids) {
          const src = clip.get(id) ?? c.pendingThreads[id] ?? payload?.threads[id];
          if (!src) {
            map.set(id, null);
          } else if (inDoc.has(id)) {
            const nid = newCommentId(used);
            used.push(nid);
            c.pendingThreads[nid] = { ...src, id: nid, entries: src.entries.map((e) => ({ ...e })), start: 0, end: 0 };
            map.set(id, nid);
            added = true;
          } else {
            if (!c.pendingThreads[id] && !payload?.threads[id]) {
              c.pendingThreads[id] = { ...src, start: 0, end: 0 };
              added = true;
            }
            map.set(id, id);
          }
        }
        if (added) c.review.store.set({ pendingTick: c.review.store.get().pendingTick + 1 });
        return new Slice(remap(slice.content, (id) => map.get(id) ?? null), slice.openStart, slice.openEnd);
      },
    },
  });
}
