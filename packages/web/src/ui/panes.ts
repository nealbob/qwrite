/** Which side panes (and the Source control section) are open, and how wide. Per-window preference, kept in localStorage. */
import { Store, useStore } from '../state/store';

export interface PaneState {
  left: boolean;
  right: boolean;
  /** The Source control section at the bottom of the right pane is expanded. */
  sourceControl: boolean;
  /** Dragged widths (px) of the left and right panes; kept while a pane is hidden. */
  leftWidth: number;
  rightWidth: number;
}

export const MIN_PANE_W = 180;
export const DEFAULT_PANE_W = { left: 240, right: 340 } as const;

const KEY = 'qwrite.panes';
const defaults: PaneState = { left: true, right: true, sourceControl: true, leftWidth: DEFAULT_PANE_W.left, rightWidth: DEFAULT_PANE_W.right };

function load(): PaneState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const j = JSON.parse(raw) as Partial<PaneState>;
      const w = (v: unknown, d: number) => (typeof v === 'number' && v >= MIN_PANE_W ? v : d);
      return { ...defaults, ...j, leftWidth: w(j.leftWidth, defaults.leftWidth), rightWidth: w(j.rightWidth, defaults.rightWidth) };
    }
  } catch {
    /* storage unavailable */
  }
  return defaults;
}

export const panes = new Store<PaneState>(load());
export const usePanes = <S,>(select: (s: PaneState) => S): S => useStore(panes, select);

/** The widest a pane may be: half the window, and never so wide that the page area drops under 320px. */
export function maxPaneWidth(side: 'left' | 'right', win = window.innerWidth): number {
  const p = panes.get();
  const other = side === 'left' ? (p.right ? p.rightWidth : 28) : p.left ? p.leftWidth : 28;
  return Math.max(MIN_PANE_W, Math.min(win / 2, win - other - 320));
}
export const clampPaneWidth = (side: 'left' | 'right', w: number): number => Math.round(Math.min(maxPaneWidth(side), Math.max(MIN_PANE_W, w)));

/** The CSS variables the pane widths (and the toolbar's review box over the right pane) are sized by. */
function applyWidths(): void {
  const { leftWidth, rightWidth } = panes.get();
  const root = document.documentElement.style;
  root.setProperty('--qw-left-w', `${leftWidth}px`);
  root.setProperty('--qw-right-w', `${rightWidth}px`);
}
applyWidths();
panes.subscribe(applyWidths);

function persist(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(panes.get()));
  } catch {
    /* storage unavailable */
  }
}

export function setPanes(p: Partial<PaneState>): void {
  panes.set(p);
  persist();
}

/** Set a pane's width while dragging (not saved until `endPaneResize`). */
export function dragPaneWidth(side: 'left' | 'right', w: number): void {
  panes.set(side === 'left' ? { leftWidth: clampPaneWidth(side, w) } : { rightWidth: clampPaneWidth(side, w) });
}
export const endPaneResize = persist;
