/**
 * A deck's per-slide backgrounds in the page view: a slide's `background-color` / `background-image` (attributes
 * on its heading) are painted on a layer behind the text, one box per slide band (page/singleSlide.ts slideBands).
 * The sheet itself keeps the deck's background; the break widgets are transparent in a deck (page.css) so the
 * box covers the whole slide, margins included.
 */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { deckSlides, slideOption } from './deck';
import { pageLayout } from './plugin';
import { slideBands } from './singleSlide';
import { fileUrl } from '../editor/schema';

/** The CSS background of a slide's heading ('' for none). */
export function slideBackground(head: PMNode | null): { color: string; image: string; opacity: string } {
  if (!head) return { color: '', image: '', opacity: '' };
  const img = slideOption(head, 'background-image');
  return { color: slideOption(head, 'background-color'), image: img ? `url("${fileUrl(img)}")` : '', opacity: slideOption(head, 'background-opacity') };
}

/** Paint the backgrounds of `article`'s slides; returns the cleanup. */
export function installSlideBackgrounds(article: HTMLElement, editor: Editor, opts: { level: number; title: boolean; zoom: number }): () => void {
  const layer = document.createElement('div');
  layer.className = 'qw-sl-bgs';
  layer.setAttribute('aria-hidden', 'true');
  layer.contentEditable = 'false';
  article.prepend(layer);
  let raf = 0;
  const draw = () => {
    raf = 0;
    const doc = editor.state.doc;
    const slides = deckSlides(doc, opts.level);
    const want = slides.map((s) => slideBackground(s.heading !== null ? doc.nodeAt(s.heading) : null));
    if (!want.some((b) => b.color || b.image)) {
      layer.replaceChildren();
      return;
    }
    const bands = slideBands(article, opts.zoom);
    const off = opts.title ? 1 : 0;
    const boxes: HTMLElement[] = [];
    want.forEach((b, i) => {
      const band = bands[i + off];
      if (!band || !(b.color || b.image)) return;
      const box = document.createElement('div');
      box.className = 'qw-sl-bg';
      box.style.top = `${band[0]}px`;
      box.style.height = `${band[1] - band[0]}px`;
      if (b.color) box.style.backgroundColor = b.color;
      if (b.image) {
        const pic = document.createElement('div');
        pic.className = 'qw-sl-bg-pic';
        pic.style.backgroundImage = b.image;
        if (b.opacity) pic.style.opacity = b.opacity;
        box.appendChild(pic);
      }
      boxes.push(box);
    });
    layer.replaceChildren(...boxes);
  };
  const later = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };
  editor.on('update', later);
  const un = pageLayout.subscribe(later);
  const ro = new ResizeObserver(later);
  ro.observe(article);
  later();
  return () => {
    cancelAnimationFrame(raf);
    editor.off('update', later);
    un();
    ro.disconnect();
    layer.remove();
  };
}
