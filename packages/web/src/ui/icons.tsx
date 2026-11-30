/** Toolbar icons Lucide has no match for, drawn in its style (24px grid, currentColor strokes). */
import type { SVGProps } from 'react';

const base = { xmlns: 'http://www.w3.org/2000/svg', width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

/** Page break: the foot of one page and the head of the next, a dotted line between them. */
export function PageBreakIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base} {...props}>
      <path d="M5 2v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V2" />
      <path d="M3 12h2M8.5 12h2M13.5 12h2M19 12h2" />
      <path d="M5 22v-5a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v5" />
    </svg>
  );
}

