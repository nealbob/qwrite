/**
 * The formatting buttons on one line. Those that do not fit are hidden there and offered in a panel behind an
 * arrow: the same groups drawn again, with the ones already on the line left out.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';

const items = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.qw-tb-group > *')];
const ARROW = 34;

export function ToolbarStrip({ children }: { children: React.ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLButtonElement>(null);
  /** How many controls are on the line; null when all of them are. */
  const [shown, setShown] = useState<number | null>(null);
  const [open, setOpen] = useState(false);

  const measure = () => {
    const el = bar.current;
    if (!el) return;
    const all = items(el);
    const left = el.getBoundingClientRect().left;
    const ends = all.map((x) => x.getBoundingClientRect().right - left + el.scrollLeft);
    const style = getComputedStyle(el);
    const room = el.clientWidth - parseFloat(style.paddingRight);
    const n = ends.every((e) => e <= room) ? null : ends.filter((e) => e <= room - ARROW).length;
    all.forEach((x, i) => (x.style.visibility = n !== null && i >= n ? 'hidden' : ''));
    // A group with nothing showing also loses its divider.
    for (const g of el.querySelectorAll<HTMLElement>('.qw-tb-group')) g.style.visibility = [...g.children].every((x) => (x as HTMLElement).style.visibility === 'hidden') ? 'hidden' : '';
    el.scrollLeft = 0;
    setShown(n);
    if (n === null) setOpen(false);
  };

  useLayoutEffect(measure);
  useEffect(() => {
    const o = new ResizeObserver(measure);
    o.observe(bar.current!);
    return () => o.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = more.current;
    if (!el || shown === null) return;
    items(el).forEach((x, i) => (x.style.display = i < shown ? 'none' : ''));
    for (const g of el.querySelectorAll<HTMLElement>('.qw-tb-group')) g.style.display = [...g.children].every((x) => (x as HTMLElement).style.display === 'none') ? 'none' : '';
    const r = arrow.current!.getBoundingClientRect();
    el.style.top = `${r.bottom + 6}px`;
    el.style.left = `${Math.max(8, r.right - el.offsetWidth)}px`;
  });

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!more.current?.contains(t) && !arrow.current?.contains(t)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [open]);

  return (
    <>
      <div className="qw-tb-main" ref={bar}>
        {children}
        {shown !== null && (
          <button ref={arrow} className="qw-tb-btn qw-tb-icon qw-tb-more-btn" title="More buttons" aria-label="More buttons" aria-expanded={open} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
            <ChevronRight aria-hidden />
          </button>
        )}
      </div>
      {open && shown !== null && (
        <div className="qw-popover qw-tb-more" ref={more}>
          {children}
        </div>
      )}
    </>
  );
}
