/** Which side panes (and the Source control section) are open. Per-window preference, kept in localStorage. */
import { Store, useStore } from '../state/store';

export interface PaneState {
  left: boolean;
  right: boolean;
  /** The Source control section at the bottom of the right pane is expanded. */
  sourceControl: boolean;
}

const KEY = 'qwrite.panes';
const defaults: PaneState = { left: true, right: true, sourceControl: true };

function load(): PaneState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaults, ...(JSON.parse(raw) as Partial<PaneState>) };
  } catch {
    /* storage unavailable */
  }
  return defaults;
}

export const panes = new Store<PaneState>(load());
export const usePanes = <S,>(select: (s: PaneState) => S): S => useStore(panes, select);

export function setPanes(p: Partial<PaneState>): void {
  panes.set(p);
  try {
    localStorage.setItem(KEY, JSON.stringify(panes.get()));
  } catch {
    /* storage unavailable */
  }
}
