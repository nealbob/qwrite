/**
 * A deck's speaker notes, in a pane under the page view (docs/SLIDES_PLAN.md, slide UX). The notes stay a
 * `::: notes` div in the slide's text (as Quarto reads them); the page view does not draw them on the sheet, and
 * this pane edits the current slide's notes as plain text: paragraphs split at blank lines, line breaks kept.
 * Paragraphs not changed keep their formatting. The bar on top is a separator: click to fold the pane, drag to
 * size it.
 */
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useReducer, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { useAppState, useController } from './context';
import { Store, useStore } from '../state/store';
import { deckSlides, slideAt } from '../page/deck';
import { notesBlocks, notesOf, notesText } from '../page/notes';
import { deckSlideLevel } from '../page/style';
import { shownSlide } from '../page/singleSlide';
import { getPagePrefs } from '../page/prefs';

const KEY = 'qwrite.notesPane';
function loadUi(): { open: boolean; h: number } {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { open: j.open !== false, h: typeof j.h === 'number' ? j.h : 150 };
  } catch {
    return { open: true, h: 150 };
  }
}
/** Open / height of the pane, and a request to focus its text (`focus` changes). */
export const notesUi = new Store<{ open: boolean; h: number; focus: number }>({ ...loadUi(), focus: 0 });
const saveUi = () => {
  try {
    const { open, h } = notesUi.get();
    localStorage.setItem(KEY, JSON.stringify({ open, h }));
  } catch {
    /* storage unavailable */
  }
};
/** Open the pane and put the cursor in the current slide's notes. */
export const focusNotes = () => notesUi.set((s) => ({ ...s, open: true, focus: s.focus + 1 }));

function useTick(editor: Editor | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!editor) return;
    editor.on('transaction', tick);
    return () => {
      editor.off('transaction', tick);
    };
  }, [editor]);
}

export function NotesPane() {
  const c = useController();
  const editor = c.editor;
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const path = useAppState((s) => s.payload?.path ?? '');
  const ui = useStore(notesUi, (s) => s);
  const shown = useStore(shownSlide, (s) => s.k);
  useTick(editor);
  const ref = useRef<HTMLTextAreaElement>(null);
  // What is typed and not yet written, and the slide it belongs to.
  const [draft, setDraft] = useState<string | null>(null);
  const draftFor = useRef(-1);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const level = deckSlideLevel(meta);
  const hasTitle = meta?.title !== undefined && meta?.title !== null;

  useEffect(() => {
    if (!ui.focus) return;
    requestAnimationFrame(() => ref.current?.focus());
  }, [ui.focus]);

  if (!editor) return null;
  const doc = editor.state.doc;
  const slides = deckSlides(doc, level);
  const onTitle = hasTitle && getPagePrefs(path).slideView === 'single' && shown === 0;
  const idx = onTitle ? -1 : slideAt(slides, editor.state.selection.from);
  const slide = idx >= 0 ? slides[idx] : null;
  const num = onTitle ? 1 : idx + (hasTitle ? 2 : 1);
  const found = slide ? notesOf(doc, slide) : null;
  const text = draft ?? notesText(found?.[1] ?? null);
  const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

  /** Write `t` into slide `i`'s notes div (made at the slide's end when there is none; removed when emptied). */
  const write = (t: string, i: number) => {
    const st = editor.state;
    const s = deckSlides(st.doc, level)[i];
    if (!s) return;
    const cur = notesOf(st.doc, s);
    if (notesText(cur?.[1] ?? null) === t.replace(/\r/g, '')) return;
    let tr = st.tr;
    if (!t.trim()) {
      if (!cur) return;
      tr = tr.delete(cur[0], cur[0] + cur[1].nodeSize);
    } else {
      const blocks = notesBlocks(editor.schema, cur?.[1] ?? null, t);
      if (cur) tr = tr.replaceWith(cur[0] + 1, cur[0] + cur[1].nodeSize - 1, blocks);
      else tr = tr.insert(s.to, editor.schema.nodes.div.create({ pattr: ['', ['notes'], []] }, blocks));
    }
    editor.view.dispatch(tr);
  };
  const flush = () => {
    clearTimeout(timer.current);
    if (draft !== null) write(draft, draftFor.current);
  };
  // Another slide shown while text is pending: it goes to its own slide first.
  if (draft !== null && draftFor.current !== idx) {
    const [t, i] = [draft, draftFor.current];
    clearTimeout(timer.current);
    queueMicrotask(() => write(t, i));
    setDraft(null);
  }

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const el = e.currentTarget;
    const y0 = e.clientY;
    const h0 = notesUi.get().open ? notesUi.get().h : 0;
    let moved = false;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientY - y0) > 3) moved = true;
      if (!moved) return;
      document.body.classList.add('is-notes-resizing');
      const h = Math.max(0, Math.min(window.innerHeight * 0.6, h0 + y0 - ev.clientY));
      notesUi.set((s) => ({ ...s, open: h > 40, h: h > 40 ? h : s.h }));
    };
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      document.body.classList.remove('is-notes-resizing');
      if (!moved) notesUi.set((s) => ({ ...s, open: !s.open }));
      saveUi();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };

  return (
    <section className={`qw-notes-pane${ui.open ? ' is-open' : ''}`} aria-label="Speaker notes">
      <div
        className="qw-notes-bar"
        role="separator"
        aria-orientation="horizontal"
        aria-expanded={ui.open}
        tabIndex={0}
        title={ui.open ? 'Click to fold the notes away; drag to size them' : 'Click to show the speaker notes'}
        onPointerDown={startDrag}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            notesUi.set((s) => ({ ...s, open: !s.open }));
            saveUi();
          }
        }}
      >
        <span className="qw-notes-grip" aria-hidden />
        <span className="qw-notes-title">
          Speaker notes
          <span className="qw-muted">
            {' · '}Slide {num}
            {text ? ` · ${words} word${words === 1 ? '' : 's'}` : ''}
          </span>
        </span>
        {ui.open ? <ChevronDown size={14} aria-hidden /> : <ChevronUp size={14} aria-hidden />}
      </div>
      {ui.open && (
        <div className="qw-notes-body" style={{ height: ui.h }}>
          {onTitle || !slide ? (
            <p className="qw-muted qw-small">{onTitle ? 'The title slide has no notes here: they go with the slides after it.' : 'No slides yet.'}</p>
          ) : (
            <textarea
              ref={ref}
              className="qw-notes-text"
              value={text}
              placeholder="Notes for this slide: what to say. Only you see them (presenter view, PowerPoint notes)."
              spellCheck
              onChange={(e) => {
                const v = e.target.value;
                const i = idx;
                draftFor.current = i;
                setDraft(v);
                clearTimeout(timer.current);
                timer.current = setTimeout(() => write(v, i), 500);
              }}
              onBlur={() => {
                flush();
                setDraft(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  flush();
                  setDraft(null);
                  editor.view.focus();
                }
              }}
            />
          )}
        </div>
      )}
    </section>
  );
}
