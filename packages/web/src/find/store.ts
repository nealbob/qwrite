/**
 * The find bar's state, and the editor it drives. Each editor (visual: ./pmFind.ts, source: ./cmFind.ts)
 * registers a FindTarget while it is the active one; only the active target holds a query, and it reports
 * its match count and current match back through `publishFindStatus`.
 */
import { Store } from '../state/store';
import type { FindQuery, FindStatus } from './match';

export interface FindUi {
  open: boolean;
  showReplace: boolean;
  query: string;
  replacement: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  /** Bumped to (re)focus and select the query field, e.g. on Ctrl+F while the bar is open. */
  focusTick: number;
}

export const findUi = new Store<FindUi>({ open: false, showReplace: false, query: '', replacement: '', caseSensitive: false, wholeWord: false, focusTick: 0 });

export const findStatus = new Store<FindStatus>({ count: 0, index: -1 });

export function publishFindStatus(s: FindStatus): void {
  const cur = findStatus.get();
  if (cur.count !== s.count || cur.index !== s.index) findStatus.set(s);
}

/** What the find bar needs from an editor. */
export interface FindTarget {
  /** Set (or clear, with null) the query; the current match becomes the first at or after the cursor. */
  setQuery(q: FindQuery | null): void;
  /** Go to the next / previous match (selecting it and scrolling it into view). */
  step(dir: 1 | -1): void;
  /** Replace the current match and go to the next one. */
  replace(text: string): void;
  /** Replace every match, as one undoable edit; returns how many were replaced. */
  replaceAll(text: string): number;
  /** The editor's selected text (to seed the query), '' if none. */
  selectedText(): string;
  /** Focus the editor (the current match stays selected). */
  focus(): void;
  /** Select all of the editor's content (and focus it). */
  selectAll(): void;
}

const targets: Record<'visual' | 'source', FindTarget | null> = { visual: null, source: null };

/** Bumped whenever an editor (un)registers, so the bar re-sends its query to the active one. */
export const findTargets = new Store<{ n: number }>({ n: 0 });

export function registerFindTarget(mode: 'visual' | 'source', t: FindTarget | null): void {
  if (targets[mode] === t) return;
  targets[mode] = t;
  findTargets.set((s) => ({ n: s.n + 1 }));
}

/** Unregister `t` if it is still the registered one (a newer editor may have replaced it). */
export function unregisterFindTarget(mode: 'visual' | 'source', t: FindTarget): void {
  if (targets[mode] === t) registerFindTarget(mode, null);
}

export function findTarget(mode: 'visual' | 'source'): FindTarget | null {
  return targets[mode];
}

/** The query the bar currently asks for (null when closed or empty). */
export function currentQuery(): FindQuery | null {
  const s = findUi.get();
  if (!s.open || !s.query) return null;
  return { text: s.query, caseSensitive: s.caseSensitive, wholeWord: s.wholeWord };
}

export function openFind(opts: { replace: boolean; seed?: string }): void {
  findUi.set((s) => ({
    open: true,
    showReplace: opts.replace || (s.open && s.showReplace),
    query: opts.seed ? opts.seed : s.query,
    focusTick: s.focusTick + 1,
  }));
}

export function closeFind(): void {
  findUi.set({ open: false });
}
