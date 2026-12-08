/**
 * Drag handles on the lines between the columns of a `:::: columns` div: dragging one moves the width
 * from one column to its neighbour, and letting go saves both as `width="NN%"` (editor/columns.ts).
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { NodeViewProps } from '@tiptap/react';
import { setColumnWidths } from '../columns';

/** The narrowest a column can be dragged to, as a share of the columns' width. */
const MIN_SHARE = 0.1;

export function ColumnsResizer({ props }: { props: NodeViewProps }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<number[]>([]);
  const [dragging, setDragging] = useState(false);

  /** This div's own columns (not those of columns nested in them). */
  const columns = useCallback((): HTMLElement[] => {
    const wrap = ref.current?.parentElement;
    if (!wrap) return [];
    return [...wrap.querySelectorAll<HTMLElement>('.qw-column')].filter((el) => el.parentElement?.closest('.qw-columns') === wrap);
  }, []);

  const measure = useCallback(() => {
    const cols = columns();
    const next: number[] = [];
    for (let i = 0; i + 1 < cols.length; i++) next.push((cols[i].offsetLeft + cols[i].offsetWidth + cols[i + 1].offsetLeft) / 2);
    setEdges((prev) => (prev.length === next.length && prev.every((x, i) => Math.abs(x - next[i]) < 0.5) ? prev : next));
  }, [columns]);

  useLayoutEffect(() => {
    measure();
  });
  useLayoutEffect(() => {
    const wrap = ref.current?.parentElement;
    if (!wrap) return;
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [measure]);

  const start = (i: number, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cols = columns();
    const a = cols[i];
    const b = cols[i + 1];
    const body = a?.closest<HTMLElement>('.qw-columns-body');
    const wrap = ref.current?.parentElement;
    if (!a || !b || !body || !wrap || !props.editor.isEditable) return;
    // The page is zoomed (CSS zoom): mouse moves are in screen pixels, widths in the page's.
    const scale = wrap.getBoundingClientRect().width / (wrap.offsetWidth || 1) || 1;
    const total = body.offsetWidth || 1;
    const w0 = a.offsetWidth;
    const w1 = b.offsetWidth;
    const min = total * MIN_SHARE;
    const x0 = e.clientX;
    let wa = w0;
    let moved = false;
    const prevA = a.style.cssText;
    const prevB = b.style.cssText;
    setDragging(true);
    const move = (ev: MouseEvent) => {
      moved = true;
      wa = Math.max(min, Math.min(w0 + w1 - min, w0 + (ev.clientX - x0) / scale));
      a.style.flex = `0 1 ${(wa / total) * 100}%`;
      b.style.flex = `0 1 ${((w0 + w1 - wa) / total) * 100}%`;
      measure();
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setDragging(false);
      a.style.cssText = prevA;
      b.style.cssText = prevB;
      const pos = props.getPos();
      if (!moved || typeof pos !== 'number') return;
      const widths: Array<number | null> = cols.map(() => null);
      widths[i] = (wa / total) * 100;
      widths[i + 1] = ((w0 + w1 - wa) / total) * 100;
      setColumnWidths(props.editor.view, pos, widths);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  return (
    <div ref={ref} className={`qw-col-resizers${dragging ? ' is-dragging' : ''}`} contentEditable={false} aria-hidden>
      {edges.map((x, i) => (
        <div key={i} className="qw-col-resizer" style={{ left: x }} title="Drag to change the columns' widths" onMouseDown={(e) => start(i, e)} />
      ))}
    </div>
  );
}
