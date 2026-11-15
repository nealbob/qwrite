import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { placeBox } from './placement';

/**
 * A dropdown panel anchored to a button. It is positioned in the viewport (fixed), so it stays on
 * screen wherever the toolbar wraps: shifted left near the right edge, flipped above near the
 * bottom, scrolling when taller than the room. It re-places itself when it grows (an expanded
 * submenu) and when the window is resized.
 */
export function MenuPanel({ anchor, className = '', children }: { anchor: RefObject<HTMLElement | null>; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const place = () => {
    const el = ref.current;
    const a = anchor.current;
    if (!el || !a) return;
    el.style.maxHeight = 'none';
    el.style.maxWidth = 'none';
    el.style.left = '0px';
    el.style.top = '0px';
    const size = { width: el.offsetWidth, height: el.scrollHeight + (el.offsetHeight - el.clientHeight) };
    const p = placeBox(a.getBoundingClientRect(), size, { width: window.innerWidth, height: window.innerHeight });
    el.style.left = `${p.left}px`;
    el.style.top = `${p.top}px`;
    el.style.maxHeight = `${p.maxHeight}px`;
    el.style.maxWidth = `${p.maxWidth}px`;
    el.style.visibility = 'visible';
  };
  useLayoutEffect(place);
  useEffect(() => {
    const el = ref.current;
    const ro = new ResizeObserver(() => place());
    if (el) ro.observe(el);
    window.addEventListener('resize', place);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={ref} className={`qw-menu-list qw-menu-fixed ${className}`} style={{ position: 'fixed', visibility: 'hidden', overflowY: 'auto' }}>
      {children}
    </div>
  );
}
