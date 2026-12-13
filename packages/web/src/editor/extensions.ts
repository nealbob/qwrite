/**
 * The editor's extension list: the schema (./schema.ts) plus node views,
 * history, keyboard shortcuts and the @ suggestion plugin.
 */
import { Extension, type AnyExtension, type Node as TNode } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { UndoRedo, Dropcursor, Gapcursor } from '@tiptap/extensions';
import { ListKeymap } from '@tiptap/extension-list';
import type { PandocAttr } from '@qwrite/core/types';
import type { DocController } from './controller';
import { schemaExtensions, commentId } from './schema';
import { picturePlugin } from './pictures';
import { suggestPlugin } from './suggest';
import { labelPlugin } from './labelPlugin';
import { xrefLinksPlugin } from './xrefLinks';
import { MathInlineView, EquationView } from './nodeviews/MathViews';
import { CiteView } from './nodeviews/CiteView';
import { FootnoteView } from './nodeviews/FootnoteView';
import { ShortcodeView } from './nodeviews/ShortcodeView';
import { FigureView } from './nodeviews/FigureView';
import { ImageView } from './nodeviews/ImageView';
import { CalloutView, DivView, LockedView, RefsView, TableView } from './nodeviews/BlockViews';
import { isHtmlComment, HtmlCommentSkip } from './htmlComment';
import { reviewPlugin } from '../review/plugin';
import { provisionalPlugin } from '../review/provisional';
import { commentClipboardPlugin } from '../review/clipboard';
import { pagePlugin, isPageBreakBlock } from '../page/plugin';
import { rightNavPlugin } from './rightNav';
import { buildFocusPlugin } from './buildFocus';
import { TableCaptionView } from '../table/TableUI';
import { TableBehaviour } from '../table/plugin';
import { codeBlockView, codeHighlightPlugin } from './codeBlock';
import { findPlugin } from '../find/pmFind';
import { selectAllTitlePlugin } from '../find/metaFind';
import { columnsPlugin } from './columns';
import { spellPlugin } from '../spell/pm';

type ViewComponent = Parameters<typeof ReactNodeViewRenderer>[0];

const REACT_VIEWS: Record<string, ViewComponent> = {
  mathInline: MathInlineView,
  equation: EquationView,
  cite: CiteView,
  footnote: FootnoteView,
  shortcode: ShortcodeView,
  figure: FigureView,
  image: ImageView,
  callout: CalloutView,
  div: DivView,
  tableBlock: TableView,
  tableCaption: TableCaptionView,
  rawBlock: LockedView,
  opaqueBlock: LockedView,
  lockedBlock: LockedView,
  refsBlock: RefsView,
};

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Small inline atoms rendered with plain DOM. */
const DOM_VIEWS: Record<string, (node: PMNode) => HTMLElement> = {
  rawInline: (n) => {
    const comment = isHtmlComment(n.attrs.format, n.attrs.text);
    const e = el('code', comment ? 'qw-raw-inline qw-html-comment' : 'qw-raw-inline', n.attrs.text);
    if (comment) e.dataset.comment = 'true';
    e.title = `Raw ${n.attrs.format} (read-only)`;
    return e;
  },
  opaqueInline: (n) => {
    const j = n.attrs.json;
    const e = el('span', 'qw-opaque-inline', j?.t === 'Span' ? '[]' : `[${j?.t ?? '?'}]`);
    e.title = 'Read-only: ' + JSON.stringify(j).slice(0, 200);
    return e;
  },
  commentPoint: (n) => {
    const e = el('span', 'qw-comment-point', '');
    const cid = commentId(n.attrs.pattr as PandocAttr);
    e.dataset.cid = cid;
    e.title = `Comment ${cid}`;
    return e;
  },
};

/** Backspace/Delete: drop an explicit page break that is selected, or adjacent to an empty/edge caret. */
function removePageBreakNear(editor: any, dir: -1 | 1): boolean {
  const { state, view } = editor;
  const sel = state.selection;
  const drop = (pos: number, node: any) => {
    let tr = state.tr;
    if (state.doc.childCount === 1) tr = tr.replaceWith(pos, pos + node.nodeSize, state.schema.nodes.paragraph.create());
    else tr = tr.delete(pos, pos + node.nodeSize);
    view.dispatch(tr.scrollIntoView());
    return true;
  };
  // Selected chip, or caret inside the break paragraph itself.
  const insideNode = sel.$from.depth >= 1 ? sel.$from.node(1) : null;
  if (insideNode && isPageBreakBlock(insideNode) && sel.$from.depth === 1) return drop(sel.$from.before(1), insideNode);
  if (!sel.empty || sel.$from.depth !== 1 || sel.$from.parent.type.name !== 'paragraph') return false;
  const $p = sel.$from;
  if (dir < 0 && $p.parentOffset === 0 && $p.index(0) > 0) {
    const prev = state.doc.child($p.index(0) - 1);
    if (isPageBreakBlock(prev)) return drop($p.before(1) - prev.nodeSize, prev);
  }
  if (dir > 0 && $p.parentOffset === $p.parent.content.size && $p.index(0) < state.doc.childCount - 1) {
    const next = state.doc.child($p.index(0) + 1);
    if (isPageBreakBlock(next)) return drop($p.after(1), next);
  }
  return false;
}

export function editorExtensions(c: DocController): AnyExtension[] {
  const exts: AnyExtension[] = schemaExtensions.map((ext) => {
    if (ext.name === 'codeBlock')
      return (ext as TNode).extend({
        addNodeView: () => ({ node, view, getPos }) => codeBlockView(node, view, getPos),
        addProseMirrorPlugins: () => [codeHighlightPlugin()],
      });
    const view = REACT_VIEWS[ext.name];
    if (view) return (ext as TNode).extend({ addNodeView: () => ReactNodeViewRenderer(view) });
    const dom = DOM_VIEWS[ext.name];
    if (dom)
      return (ext as TNode).extend({
        addNodeView: () => ({ node }) => ({ dom: dom(node), update: () => false }),
      });
    return ext;
  });

  const behaviour = Extension.create({
    name: 'qwBehaviour',
    addKeyboardShortcuts() {
      return {
        'Mod-Alt-m': () => {
          c.review.openComposer();
          return true;
        },
        // The selected citation (or the one just before the cursor): next style.
        'Mod-Alt-c': () => c.cycleCiteStyle(),
        // A selected citation: open its editor.
        Enter: () => c.editSelectedCite(),
        'Mod-.': () => this.editor.commands.toggleMark('superscript'),
        'Mod-,': () => this.editor.commands.toggleMark('subscript'),
        'Mod-k': () => {
          const { from } = this.editor.state.selection;
          const r = this.editor.view.coordsAtPos(from);
          c.openPopover({ kind: 'link', pos: from, rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } });
          return true;
        },
        Escape: () => {
          if (c.store.get().popover) {
            c.openPopover(null);
            return true;
          }
          return false;
        },
      };
    },
    addProseMirrorPlugins() {
      return [
        spellPlugin(),
        suggestPlugin({
          onChange: (m, view) => c.onSuggestChange(m, view),
          onKeyDown: (e) => c.onSuggestKey(e),
        }),
        new Plugin({
          props: {
            handleClick: (_view, _pos, event) => {
              const t = (event.target as HTMLElement).closest?.('[data-cid]') as HTMLElement | null;
              const id = t?.dataset.cid || null;
              if (id) {
                c.store.set({ sideTab: 'comments' });
                c.review.activateThread(id, false);
              } else c.store.set({ activeThread: null });
              return false;
            },
          },
        }),
        // A display equation made by typing $$ opens its editor.
        new Plugin({
          state: {
            init: () => null,
            apply(tr, v) {
              const m = tr.getMeta('qwNewEquation') as { pos: number; restore?: boolean } | undefined;
              if (m) setTimeout(() => c.openAtomPopover('equation', m.pos, !!m.restore), 0);
              return v;
            },
          },
        }),
        labelPlugin(c),
        xrefLinksPlugin(c),
        picturePlugin(c),
        commentClipboardPlugin(c),
        reviewPlugin(c),
        // After reviewPlugin: it reads the review plugin's new state to know when to drop its marks.
        provisionalPlugin({
          active: () => {
            const rv = c.review.store.get();
            return rv.trackHuman === true && rv.view === 'markup';
          },
          cls: () => c.review.authorClass(c.store.get().payload?.user ?? '', 'human'),
          onReset: (reset) => {
            const on = () => {
              const rv = c.review.store.get();
              return rv.trackHuman === true && rv.view === 'markup';
            };
            let was = on();
            return c.review.store.subscribe(() => {
              const now = on();
              if (now !== was) {
                was = now;
                reset();
              }
            });
          },
        }),
        pagePlugin(c),
        rightNavPlugin(),
        buildFocusPlugin(),
        findPlugin(),
        selectAllTitlePlugin(),
        columnsPlugin(),
        new Plugin({
          props: {
            handleTextInput(_view, _from, _to, text) {
              c.recordTyped(text.length);
              return false;
            },
            handlePaste(_view, event) {
              const txt = event.clipboardData?.getData('text/plain') ?? '';
              if (txt.length) c.recordPasted(txt.length);
              return false;
            },
          },
        }),
      ];
    },
  });

  // Ctrl/Cmd+Enter inserts a page break, except in code and line blocks, which keep their own binding.
  const pageBreakKey = Extension.create({
    name: 'qwPageBreakKey',
    // Above HardBreak's own Mod-Enter; code and line blocks are excluded below, so theirs still run.
    priority: 1000,
    addKeyboardShortcuts() {
      return {
        Backspace: () => removePageBreakNear(this.editor, -1),
        Delete: () => removePageBreakNear(this.editor, 1),
        'Mod-Enter': () => {
          const parent = this.editor.state.selection.$from.parent;
          if (parent.type.spec.code || parent.type.name === 'lineBlock') return false;
          return c.insertPageBreak();
        },
      };
    },
  });

  return [...exts, UndoRedo, Dropcursor, Gapcursor, ListKeymap, HtmlCommentSkip, behaviour, TableBehaviour, pageBreakKey];
}
