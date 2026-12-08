/**
 * The title block's text fields (title, subtitle, authors, date, abstract: Page.tsx MetaTextField) are
 * front matter, not part of the ProseMirror document, but find / replace and Select all treat them as the
 * top of the text, as Word does. Each field registers here while it is shown; the visual editor's find
 * target (./pmFind.ts) puts their matches before the document's, drawn with CSS custom highlights.
 */
import { Plugin, PluginKey, Selection, type EditorState } from '@tiptap/pm/state';
import { Fragment, Slice } from '@tiptap/pm/model';
import { Store } from '../state/store';
import { findInText, type FindQuery } from './match';

export interface MetaField {
  el: HTMLElement;
  /** Replace the field's whole text and save it to the front matter. */
  setText(text: string): void;
}

export interface MetaMatch {
  field: MetaField;
  /** The field's place among the fields shown (document order). */
  order: number;
  from: number;
  to: number;
}

const fields = new Set<MetaField>();

/** Bumped when a field comes, goes or changes its text, so a find in progress looks again. */
export const metaFields = new Store<{ n: number }>({ n: 0 });
const bump = () => metaFields.set((s) => ({ n: s.n + 1 }));

export function registerMetaField(f: MetaField): () => void {
  fields.add(f);
  bump();
  return () => {
    fields.delete(f);
    bump();
  };
}

export const metaFieldChanged = bump;

/** The fields shown, in document order. */
export function shownMetaFields(): MetaField[] {
  return [...fields]
    .filter((f) => f.el.isConnected)
    .sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

export function findInMeta(q: FindQuery | null): MetaMatch[] {
  if (!q?.text) return [];
  const out: MetaMatch[] = [];
  shownMetaFields().forEach((field, order) => {
    for (const m of findInText(field.el.textContent ?? '', q)) out.push({ field, order, ...m });
  });
  return out;
}

/** A DOM range over characters `from`..`to` of the field's text. */
function rangeIn(el: HTMLElement, from: number, to: number): Range | null {
  const r = document.createRange();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0;
  let started = false;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const len = n.textContent?.length ?? 0;
    if (!started && from <= at + len) {
      r.setStart(n, from - at);
      started = true;
    }
    if (started && to <= at + len) {
      r.setEnd(n, to - at);
      return r;
    }
    at += len;
  }
  return null;
}

type Highlights = { set(name: string, h: unknown): void; delete(name: string): void };
const highlights = (): Highlights | null => (globalThis.CSS as unknown as { highlights?: Highlights })?.highlights ?? null;
const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

/** Draw the matches (styles.css `::highlight(qw-find-meta)`), `current` distinctly (-1: none of them). */
export function paintMeta(ms: MetaMatch[], current: number): void {
  const h = highlights();
  if (!h || !HighlightCtor) return;
  const all: Range[] = [];
  let cur: Range | null = null;
  ms.forEach((m, i) => {
    const r = rangeIn(m.field.el, m.from, m.to);
    if (!r) return;
    if (i === current) cur = r;
    else all.push(r);
  });
  h.set('qw-find-meta', new HighlightCtor(...all));
  if (cur) h.set('qw-find-meta-current', new HighlightCtor(cur));
  else h.delete('qw-find-meta-current');
}

export function scrollToMeta(m: MetaMatch): void {
  m.field.el.scrollIntoView({ block: 'center', inline: 'nearest' });
}

/** Replace characters `from`..`to` of a field with `text` (saved to the front matter). */
export function replaceInField(m: MetaMatch, text: string): void {
  const t = m.field.el.textContent ?? '';
  m.field.setText(t.slice(0, m.from) + text + t.slice(m.to));
}

// ---------------------------------------------------------------------------
// Select all

/** Whether the selection runs from the start of the document to its end. */
export function selectsAll(state: EditorState): boolean {
  const sel = state.selection;
  if (sel.empty) return false;
  return sel.from <= Selection.atStart(state.doc).from && sel.to >= Selection.atEnd(state.doc).to;
}

/** The title block's fields' text, top to bottom. */
const titleLines = () =>
  shownMetaFields()
    .map((f) => (f.el.textContent ?? '').trim())
    .filter(Boolean);

/**
 * While everything in the document is selected, the title block shows as selected too, and a copy starts
 * with its fields' text.
 */
export function selectAllTitlePlugin(): Plugin {
  return new Plugin({
    key: new PluginKey('qwSelectAllTitle'),
    props: {
      transformCopied(slice, view) {
        if (!selectsAll(view.state)) return slice;
        const para = view.state.schema.nodes.paragraph;
        const lines = titleLines();
        if (!para || !lines.length) return slice;
        // The whole document (the selection may start inside its first textblock), after the title block's lines.
        const head = lines.map((l) => para.create(null, view.state.schema.text(l)));
        return new Slice(Fragment.from(head).append(view.state.doc.content), 0, 0);
      },
    },
    view(view) {
      let was = false;
      const sync = () => {
        const all = selectsAll(view.state);
        if (all === was) return;
        was = all;
        const h = highlights();
        if (!h || !HighlightCtor) return;
        if (!all) {
          h.delete('qw-select-all');
          return;
        }
        // The title block's text, drawn as selected (styles.css `::highlight(qw-select-all)`).
        const block = (view.dom as HTMLElement).closest('article')?.querySelector('.qw-titleblock');
        const ranges = [...(block?.querySelectorAll<HTMLElement>('.qw-title-field, .qw-fm-field, .qw-tb-abstract-title') ?? [])].map((el) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          return r;
        });
        h.set('qw-select-all', new HighlightCtor(...ranges));
      };
      sync();
      // Plain text goes through TipTap's own clipboardTextSerializer (the selection, not the slice above):
      // put the title block's lines before it here, after ProseMirror has written the clipboard.
      const onCopy = (e: ClipboardEvent) => {
        if (!e.clipboardData || !selectsAll(view.state)) return;
        const text = e.clipboardData.getData('text/plain');
        const lines = titleLines();
        if (!lines.length || !text || text.startsWith(lines[0])) return;
        e.clipboardData.setData('text/plain', [...lines, text].join('\n\n'));
      };
      view.dom.addEventListener('copy', onCopy);
      view.dom.addEventListener('cut', onCopy);
      return {
        update: sync,
        destroy: () => {
          view.dom.removeEventListener('copy', onCopy);
          view.dom.removeEventListener('cut', onCopy);
          highlights()?.delete('qw-select-all');
        },
      };
    },
  });
}
