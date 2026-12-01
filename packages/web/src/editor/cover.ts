/**
 * The document's cover block (`::: {.cover}`, the first top-level one) as the Template tab's Cover page
 * section edits it "for this document": its attributes override the template's cover (core COVER_ATTRS),
 * and its first picture is the cover picture. See server/src/cover.ts for what the exports do with them.
 */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { PandocAttr } from '@qwrite/core/types';
import { Store } from '../state/store';
import { setKv } from './nodeviews/FigureView';

/** The Template tab's Cover page section: whose settings it shows, and a request to bring it into view. */
export const coverUi = new Store<{ scope: 'document' | 'template'; reveal: number }>({ scope: 'template', reveal: 0 });

export interface CoverHit {
  pos: number;
  node: PMNode;
  pattr: PandocAttr;
}

const isCover = (n: PMNode) => n.type.name === 'div' && ((n.attrs.pattr as PandocAttr | undefined)?.[1] ?? []).includes('cover');

/** The first top-level cover block, or null. */
export function findCover(editor: Editor | null): CoverHit | null {
  if (!editor) return null;
  let hit: CoverHit | null = null;
  editor.state.doc.forEach((n, pos) => {
    if (!hit && isCover(n)) hit = { pos, node: n, pattr: n.attrs.pattr as PandocAttr };
  });
  return hit;
}

/** Is document position `pos` inside the cover block? */
export function inCover(editor: Editor, pos: number): boolean {
  const c = findCover(editor);
  return !!c && pos >= c.pos && pos <= c.pos + c.node.nodeSize;
}

/** Set (or with null remove) one of the cover block's attributes. */
export function setCoverAttr(editor: Editor, key: string, value: string | null): void {
  const c = findCover(editor);
  if (!c) return;
  const { view } = editor;
  view.dispatch(view.state.tr.setNodeMarkup(c.pos, undefined, { ...c.node.attrs, pattr: setKv(c.pattr, key, value) }));
}

/** The cover's picture: its position and file, or null when the cover has none. */
export function coverPicture(editor: Editor | null): { pos: number; node: PMNode; src: string } | null {
  const c = findCover(editor);
  if (!c) return null;
  let out: { pos: number; node: PMNode; src: string } | null = null;
  c.node.descendants((n, rel) => {
    if (out) return false;
    if ((n.type.name === 'image' || n.type.name === 'figure') && typeof n.attrs.src === 'string') {
      out = { pos: c.pos + 1 + rel, node: n, src: n.attrs.src };
      return false;
    }
    return true;
  });
  return out;
}

/** Point the cover picture at another file (a path relative to the document). */
export function setCoverPicture(editor: Editor, src: string): void {
  const p = coverPicture(editor);
  if (!p) return;
  const { view } = editor;
  view.dispatch(view.state.tr.setNodeMarkup(p.pos, undefined, { ...p.node.attrs, src }));
}
