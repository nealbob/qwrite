/** Dragging a picture's corner: its width as a percentage of the text width, for figures and inline pictures. */
import { useCallback, useRef, useState } from 'react';
import type { NodeViewProps } from '@tiptap/react';
import type { PandocAttr } from '@qwrite/core/types';
import { retryImage } from '../schema';
import { setKv } from './attr';

export function usePictureResize(props: NodeViewProps, key: 'imgAttr' | 'pattr') {
  const attr = props.node.attrs[key] as PandocAttr;
  const [dragging, setDragging] = useState<number | null>(null);
  const boxRef = useRef<HTMLElement>(null);
  const imgRef = useCallback((el: HTMLImageElement | null) => {
    if (el && !el.dataset.retry) {
      el.dataset.retry = '1';
      retryImage(el);
    }
  }, []);
  const width = dragging !== null ? `${dragging}%` : attr[2].find(([k]) => k === 'width')?.[1] || undefined;

  const start = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const box = boxRef.current;
    // The block the percentage is of: the figure, or the picture's paragraph.
    let block = box?.parentElement ?? null;
    // (An inline picture's wrappers have no width of their own: inline, or `display: contents`.)
    while (block && /^(inline|contents)/.test(getComputedStyle(block).display)) block = block.parentElement;
    if (!box || !block) return;
    const full = block.clientWidth;
    const startX = e.clientX;
    // On screen the page may be zoomed: measure the pointer in the same units as the widths.
    const zoom = block.getBoundingClientRect().width / block.offsetWidth || 1;
    const startW = box.getBoundingClientRect().width / zoom;
    let pct: number | null = null;
    const move = (ev: MouseEvent) => {
      pct = Math.max(5, Math.min(100, Math.round(((startW + (ev.clientX - startX) / zoom) / full) * 100)));
      setDragging(pct);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setDragging(null);
      if (pct !== null) props.updateAttributes({ [key]: setKv(attr, 'width', `${pct}%`) });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  return { width, dragging, boxRef: boxRef as React.RefObject<any>, imgRef, start };
}
