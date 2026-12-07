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
import { pageAt, pageLayout } from './plugin';
import { deckSlides } from './deck';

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

  const fromSelection = () => Math.max(0, pageAt(pageLayout.get(), editor.state.selection.from) - 1);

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
    const n = pageLayout.get().pages;
    k = Math.max(0, Math.min(n - 1, k));
    if (title && k === 0) {
      forced = 0;
      schedule();
      return;
    }
    const slides = deckSlides(editor.state.doc, level);
    const s = slides[k - (title ? 1 : 0)];
    if (!s) return;
    forced = null;
    const sel = TextSelection.near(editor.state.doc.resolve(Math.min(s.from + 1, editor.state.doc.content.size)));
    editor.view.dispatch(editor.state.tr.setSelection(sel));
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
    forced = null;
    schedule();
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
  editor.on('update', schedule);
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
    editor.off('update', schedule);
    desk.removeEventListener('wheel', onWheel);
    desk.removeEventListener('scroll', clamp);
    window.removeEventListener('keydown', onKey, true);
    desk.classList.remove('is-single-slide');
    article.style.clipPath = '';
  };
}
