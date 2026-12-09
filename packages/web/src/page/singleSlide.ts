/**
 * A deck's "one slide at a time" view (docs/SLIDES_PLAN.md, slide UX): the page view lays out every slide as
 * usual (one editor, one document), but the desk shows only the current slide: the article is clipped to that
 * slide's band and the desk scrolled to it. The current slide is the one holding the cursor; the wheel, Page Up /
 * Page Down and the outline move to another (moving the cursor to it). A slide whose text runs past its edge
 * scrolls within its band, so the overflow can be seen.
 */
import { TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import { Store } from '../state/store';
import { pageLayout } from './plugin';
import { deckSlides, slideAt } from './deck';

/** Requests to show a slide (0-based, the title slide counted), from the outline; `n` changes on every request. */
export const slideNav = new Store<{ k: number; n: number }>({ k: -1, n: 0 });
export const showSlide = (k: number) => slideNav.set((s) => ({ k, n: s.n + 1 }));
/** The slide the desk shows (0-based, the title slide counted), for the outline and the notes pane. */
export const shownSlide = new Store<{ k: number }>({ k: 0 });

/** Each slide's band in the article: [top, bottom] in the article's own px (zoom taken out). Pure on the DOM. */
export function slideBands(article: HTMLElement, z: number): Array<[number, number]> {
  const a = article.getBoundingClientRect();
  const local = (y: number) => (y - a.top) / z;
  const out: Array<[number, number]> = [];
  let top = 0;
  let open = true;
  for (const brk of Array.from(article.querySelectorAll<HTMLElement>('.qw-sl-brk'))) {
    const end = brk.querySelector<HTMLElement>(':scope > .qw-pgb-end');
    const start = brk.querySelector<HTMLElement>(':scope > .qw-pgb-top');
    if (end && open) {
      out.push([top, local(end.getBoundingClientRect().bottom)]);
      open = false;
    }
    if (start) {
      top = local(start.getBoundingClientRect().top);
      open = true;
    }
  }
  if (open) out.push([top, a.height / z]);
  return out;
}

const PAD = 16;

/**
 * Install the view on `desk` (the scroll container) for `article`. `level`: the deck's slide level; `title`:
 * the document has a title slide. Returns the cleanup.
 */
export function installSingleSlide(desk: HTMLElement, article: HTMLElement, editor: Editor, opts: { level: number; title: boolean; zoom: number }): () => void {
  const { level, title, zoom: z } = opts;
  let forced: number | null = null;
  let cur = -1;
  let raf = 0;
  let range: [number, number] = [0, 0];
  /** When a mouse button last went down on the desk (0 after a move to another slide by the outline, wheel or keys). */
  let pointerAt = 0;

  // The slide holding the cursor, read from the document (not the page layout, which lags behind an edit while it
  // re-measures: an edit such as a change of alignment would show the wrong slide for a moment).
  const fromSlide = (pos: number) => Math.max(0, slideAt(deckSlides(editor.state.doc, level), pos)) + (title ? 1 : 0);
  const fromSelection = () => fromSlide(editor.state.selection.from);
  // The selection last seen: an update that leaves it where it was (a toolbar command that refocuses the editor)
  // keeps the slide shown, the title slide included.
  let seen = [editor.state.selection.from, editor.state.selection.to];

  const apply = () => {
    raf = 0;
    const bands = slideBands(article, z);
    if (!bands.length) return;
    const k = Math.min(bands.length - 1, forced ?? fromSelection());
    const [top, bottom] = bands[k];
    const h = article.getBoundingClientRect().height / z;
    article.style.clipPath = `inset(${top.toFixed(1)}px -60px ${Math.max(0, h - bottom).toFixed(1)}px -60px)`;
    // Where the band is in the desk's scroll coordinates.
    const d = desk.getBoundingClientRect();
    const aTop = article.getBoundingClientRect().top - d.top + desk.scrollTop;
    const bTop = aTop + top * z;
    const bH = (bottom - top) * z;
    const view = desk.clientHeight;
    if (bH + 2 * PAD <= view) {
      const s = bTop - (view - bH) / 2;
      range = [s, s];
    } else range = [bTop - PAD, bTop + bH + PAD - view];
    if (k !== cur) {
      cur = k;
      desk.scrollTop = range[0];
      if (shownSlide.get().k !== k) shownSlide.set({ k });
    } else clamp();
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(apply);
  };
  const clamp = () => {
    const s = desk.scrollTop;
    if (s < range[0] - 0.5) desk.scrollTop = range[0];
    else if (s > range[1] + 0.5) desk.scrollTop = range[1];
  };

  /** Show slide k: the cursor goes to its start (the title slide has no text: it is shown without moving it). */
  const go = (k: number) => {
    pointerAt = 0;
    const n = pageLayout.get().pages;
    k = Math.max(0, Math.min(n - 1, k));
    if (title && k === 0) {
      forced = 0;
      seen = [editor.state.selection.from, editor.state.selection.to];
      schedule();
      return;
    }
    const slides = deckSlides(editor.state.doc, level);
    const s = slides[k - (title ? 1 : 0)];
    if (!s) return;
    forced = null;
    const sel = TextSelection.near(editor.state.doc.resolve(Math.min(s.from + 1, editor.state.doc.content.size)));
    editor.view.dispatch(editor.state.tr.setSelection(sel));
    seen = [editor.state.selection.from, editor.state.selection.to];
    schedule();
  };

  let acc = 0;
  let last = 0;
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    const down = e.deltaY > 0;
    // A slide taller than the desk scrolls within itself first.
    if (down ? desk.scrollTop < range[1] - 1 : desk.scrollTop > range[0] + 1) return;
    e.preventDefault();
    const now = performance.now();
    if (now - last < 450) return;
    acc += e.deltaY;
    if (Math.abs(acc) >= 40) {
      last = now;
      acc = 0;
      go(cur + (down ? 1 : -1));
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'PageDown' && e.key !== 'PageUp') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
    if (!desk.contains(t) && t !== document.body) return;
    e.preventDefault();
    go(cur + (e.key === 'PageDown' ? 1 : -1));
  };
  const onSelection = () => {
    const { from, to } = editor.state.selection;
    if (from === seen[0] && to === seen[1]) return;
    // A click never takes the cursor to a slide that is not shown (the browser's own caret placement on a right
    // click, the right-click menu, a slide number under the pointer): it goes back to the slide shown.
    if (performance.now() - pointerAt < 600 && cur >= 0 && fromSelection() !== cur) {
      pointerAt = 0;
      const slides = deckSlides(editor.state.doc, level);
      const s = slides[cur - (title ? 1 : 0)];
      const back = s ? TextSelection.near(editor.state.doc.resolve(Math.max(s.from, s.to - 1)), -1) : null;
      if (back && fromSlide(back.from) === cur) {
        editor.view.dispatch(editor.state.tr.setSelection(back));
        return;
      }
      if (!s) {
        // The title slide: the cursor stays where it was.
        const prev = TextSelection.between(editor.state.doc.resolve(Math.min(seen[0], editor.state.doc.content.size)), editor.state.doc.resolve(Math.min(seen[1], editor.state.doc.content.size)));
        editor.view.dispatch(editor.state.tr.setSelection(prev));
        return;
      }
    }
    seen = [from, to];
    forced = null;
    schedule();
  };
  const onUpdate = () => {
    seen = [editor.state.selection.from, editor.state.selection.to];
    schedule();
  };
  /**
   * A click (left or right) lands on the slide shown: one that would put the cursor on another slide (the empty
   * space under a slide's text maps to the next slide's first line; the title slide has no text) puts it at the
   * end of the shown slide instead, or, on the title slide or for a right click, leaves it where it is.
   */
  const onMouseDown = (e: MouseEvent) => {
    pointerAt = performance.now();
    if (cur < 0 || !editor.view.dom.contains(e.target as Node)) return;
    const hit = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
    if (!hit) return;
    const slides = deckSlides(editor.state.doc, level);
    const off = title ? 1 : 0;
    if (Math.max(0, slideAt(slides, hit.pos)) + off === cur) return;
    e.preventDefault();
    if (e.button !== 0 || cur < off) return;
    const s = slides[cur - off];
    if (!s) return;
    const sel = TextSelection.near(editor.state.doc.resolve(Math.max(s.from, s.to - 1)), -1);
    editor.view.focus();
    editor.view.dispatch(editor.state.tr.setSelection(sel));
  };
  const unNav = slideNav.subscribe(() => {
    const { k } = slideNav.get();
    if (k >= 0) go(k);
  });
  const unLayout = pageLayout.subscribe(schedule);
  const ro = new ResizeObserver(schedule);
  ro.observe(desk);
  ro.observe(article);
  editor.on('selectionUpdate', onSelection);
  editor.on('update', onUpdate);
  desk.addEventListener('mousedown', onMouseDown, true);
  desk.addEventListener('wheel', onWheel, { passive: false });
  desk.addEventListener('scroll', clamp);
  window.addEventListener('keydown', onKey, true);
  desk.classList.add('is-single-slide');
  schedule();
  return () => {
    cancelAnimationFrame(raf);
    unNav();
    unLayout();
    ro.disconnect();
    editor.off('selectionUpdate', onSelection);
    editor.off('update', onUpdate);
    desk.removeEventListener('mousedown', onMouseDown, true);
    desk.removeEventListener('wheel', onWheel);
    desk.removeEventListener('scroll', clamp);
    window.removeEventListener('keydown', onKey, true);
    desk.classList.remove('is-single-slide');
    article.style.clipPath = '';
  };
}
