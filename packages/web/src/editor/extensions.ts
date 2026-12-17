/**
 * The editor's extension list: the schema (./schema.ts) plus node views,
 * history, keyboard shortcuts and the @ suggestion plugin.
 */
import { Extension, type AnyExtension, type Node as TNode } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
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
import { CalloutView, DivView, LockedView, PageBreakView, RefsView, TableView, TocView } from './nodeviews/BlockViews';
import { isHtmlComment, HtmlCommentSkip } from './htmlComment';
import { reviewPlugin } from '../review/plugin';
import { provisionalPlugin } from '../review/provisional';
import { commentClipboardPlugin } from '../review/clipboard';
import { pagePlugin, isPageBreakBlock } from '../page/plugin';
import { rightNavPlugin } from './rightNav';
import { jumpDocEdge } from './docNav';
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
  tocBlock: TocView,
  pageBreak: PageBreakView,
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
  const drop = (pos: number, node: any, parentDepth = 0) => {
    let tr = state.tr;
    const parent = parentDepth === 0 ? state.doc : sel.$from.node(parentDepth);
    if (parent.childCount === 1) tr = tr.replaceWith(pos, pos + node.nodeSize, state.schema.nodes.paragraph.create());
    else tr = tr.delete(pos, pos + node.nodeSize);
    view.dispatch(tr.scrollIntoView());
    return true;
  };
  // Selected pageBreak block atom.
  if (sel instanceof NodeSelection && isPageBreakBlock(sel.node)) {
    return drop(sel.from, sel.node, sel.$from.depth);
  }
  // Caret inside a legacy shortcode break paragraph.
  const insideNode = sel.$from.depth >= 1 ? sel.$from.node(1) : null;
  if (insideNode && isPageBreakBlock(insideNode) && sel.$from.depth === 1) return drop(sel.$from.before(1), insideNode, 0);
  if (!sel.empty || sel.$from.depth < 1 || !sel.$from.parent.isTextblock) return false;
  const $p = sel.$from;
  const parentDepth = $p.depth - 1;
  const container = $p.node(parentDepth);
  const idx = $p.index(parentDepth);
  if (dir < 0 && $p.parentOffset === 0 && idx > 0) {
    const prev = container.child(idx - 1);
    if (isPageBreakBlock(prev)) return drop($p.before($p.depth) - prev.nodeSize, prev, parentDepth);
  }
  if (dir > 0 && $p.parentOffset === $p.parent.content.size && idx < container.childCount - 1) {
    const next = container.child(idx + 1);
    if (isPageBreakBlock(next)) return drop($p.after($p.depth), next, parentDepth);
  }
  return false;
}

const hardBreakMarkKey = new PluginKey<DecorationSet>('qwHardBreakMarks');

/** Decorate hard line breaks with a hidden `↵` widget shown only under `.qw-show-marks`. */
function buildHardBreakMarks(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'hardBreak') {
      decos.push(
        Decoration.widget(
          pos,
          () => {
            const s = document.createElement('span');
            s.className = 'qw-br-mark';
            s.setAttribute('aria-hidden', 'true');
            s.textContent = '↵';
            return s;
          },
          { side: -1, ignoreSelection: true },
        ),
      );
      return false;
    }
    return true;
  });
  return DecorationSet.create(doc, decos);
}

function hardBreakMarkPlugin(): Plugin {
  return new Plugin<DecorationSet>({
    key: hardBreakMarkKey,
    state: {
      init: (_cfg, state) => buildHardBreakMarks(state.doc),
      apply: (tr, prev, _old, state) => (tr.docChanged ? buildHardBreakMarks(state.doc) : prev),
    },
    props: { decorations: (state) => hardBreakMarkKey.getState(state) },
  });
}

export function editorExtensions(c: DocController): AnyExtension[] {
  const exts: AnyExtension[] = schemaExtensions.map((ext) => {
    if (ext.name === 'codeBlock')
      return (ext as TNode).extend({
        addNodeView: () => ({ node, view, getPos }) => codeBlockView(node, view, getPos),
        addProseMirrorPlugins: () => [codeHighlightPlugin()],
      });
    const view = REACT_VIEWS[ext.name];
    if (view) {
      if (ext.name === 'tocBlock' || ext.name === 'refsBlock') {
        // Their generated headings are inline contentEditable="plaintext-only" metadata fields;
        // ignore selection mutations inside them so ProseMirror does not yank the caret back out.
        return (ext as TNode).extend({
          addNodeView: () => (props) => {
            const nv = ReactNodeViewRenderer(view)(props);
            const orig = nv.ignoreMutation?.bind(nv);
            nv.ignoreMutation = (mutation) => {
              if (
                mutation.type === 'selection' &&
                ((mutation.target instanceof Element && !!mutation.target.closest('[contenteditable="plaintext-only"]')) ||
                  !!document.activeElement?.closest('.qw-toc-here, .qw-refs-block'))
              ) {
                return true;
              }
              return orig ? orig(mutation) : true;
            };
            return nv;
          },
        });
      }
      return (ext as TNode).extend({ addNodeView: () => ReactNodeViewRenderer(view) });
    }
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
        'Mod-Home': () => jumpDocEdge(this.editor, 'start', false),
        'Mod-End': () => jumpDocEdge(this.editor, 'end', false),
        'Shift-Mod-Home': () => jumpDocEdge(this.editor, 'start', true),
        'Shift-Mod-End': () => jumpDocEdge(this.editor, 'end', true),
        'Mod-Alt-m': () => {
          c.review.openComposer();
          return true;
        },
        // The selected citation (or the one just before the cursor): next style.
        'Mod-Alt-c': () => c.cycleCiteStyle(),
        // A selected citation: open its editor. Otherwise, Enter on a selected block atom or image
        // inserts a new paragraph below it instead of deleting the selected object.
        Enter: () => {
          if (c.editSelectedCite()) return true;
          const { state, view } = this.editor;
          const sel = state.selection;
          if (!(sel instanceof NodeSelection)) return false;
          const para = state.schema.nodes.paragraph;
          if (!para) return false;
          if (sel.node.isBlock) {
            const after = sel.to;
            const tr = state.tr.insert(after, para.create());
            view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
            return true;
          }
          if (sel.node.type.name === 'image') {
            const tr = state.tr.setSelection(TextSelection.create(state.doc, sel.to)).split(sel.to);
            view.dispatch(tr.scrollIntoView());
            return true;
          }
          return false;
        },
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
        hardBreakMarkPlugin(),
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
