/**
 * The find / replace bar over the top right of the desk (Ctrl+F, Ctrl+H). It drives whichever editor is
 * showing (visual or source) through its FindTarget (./store.ts). Our own bar, not the browser's, so it
 * works in the desktop app too.
 */
import { useEffect, useRef } from 'react';
import { ChevronDown, ChevronRight, ChevronUp, X } from 'lucide-react';
import { useAppState, useController } from '../ui/context';
import { useStore } from '../state/store';
import { isMac } from '../ui/modeKey';
import { statusText } from './match';
import { closeFind, currentQuery, findStatus, findTarget, findTargets, findUi, publishFindStatus } from './store';
import type { DocController } from '../editor/controller';

const activeTarget = (c: DocController) => findTarget(c.store.get().mode);

/** Close the bar and give the editor the focus back (the last match stays selected). */
export function closeFindBar(c: DocController): void {
  closeFind();
  activeTarget(c)?.focus();
}

export function FindBar() {
  const c = useController();
  const ui = useStore(findUi, (s) => s);
  const status = useStore(findStatus, (s) => s);
  const mode = useAppState((s) => s.mode);
  const loaded = useAppState((s) => !!s.payload);
  const targetsN = useStore(findTargets, (s) => s.n);
  const queryRef = useRef<HTMLInputElement>(null);

  // Send the query to the editor that is showing, and clear it from the other.
  useEffect(() => {
    const t = findTarget(mode);
    findTarget(mode === 'visual' ? 'source' : 'visual')?.setQuery(null);
    const q = loaded ? currentQuery() : null;
    t?.setQuery(q);
    if (!q || !t) publishFindStatus({ count: 0, index: -1 });
  }, [mode, loaded, targetsN, ui.open, ui.query, ui.caseSensitive, ui.wholeWord]);

  // Ctrl+F (again): focus the query and select it, so typing replaces it.
  useEffect(() => {
    if (!ui.open) return;
    const el = queryRef.current;
    el?.focus();
    el?.select();
  }, [ui.open, ui.focusTick]);

  if (!ui.open || !loaded) return null;

  const step = (dir: 1 | -1) => activeTarget(c)?.step(dir);
  const replace = () => activeTarget(c)?.replace(ui.replacement);
  const replaceAll = () => {
    const n = activeTarget(c)?.replaceAll(ui.replacement) ?? 0;
    c.toast(n ? `Replaced ${n} ${n === 1 ? 'match' : 'matches'}.` : 'Nothing to replace.');
  };
  const onKey = (e: React.KeyboardEvent, which: 'query' | 'replace') => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeFindBar(c);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (which === 'query') step(e.shiftKey ? -1 : 1);
      else if ((e.ctrlKey || e.metaKey) && e.altKey) replaceAll();
      else replace();
    }
  };
  const none = !!ui.query && status.count === 0;
  const mod = isMac ? '⌘' : 'Ctrl+';

  return (
    <div className="qw-find" role="search" aria-label="Find and replace">
      <button
        type="button"
        className="qw-find-toggle"
        title={ui.showReplace ? 'Hide replace' : `Show replace (${isMac ? '⌥⌘F' : 'Ctrl+H'})`}
        aria-expanded={ui.showReplace}
        onClick={() => findUi.set({ showReplace: !ui.showReplace })}
      >
        {ui.showReplace ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
      </button>
      <div className="qw-find-rows">
        <div className="qw-find-row">
          <input
            ref={queryRef}
            className={`qw-input qw-find-input${none ? ' is-none' : ''}`}
            placeholder="Find"
            aria-label="Find"
            spellCheck={false}
            value={ui.query}
            onChange={(e) => findUi.set({ query: e.target.value })}
            onKeyDown={(e) => onKey(e, 'query')}
          />
          <span className="qw-find-count" aria-live="polite">
            {statusText(status, ui.query)}
          </span>
          <button
            type="button"
            className={`qw-find-opt${ui.caseSensitive ? ' is-on' : ''}`}
            title="Match case"
            aria-pressed={ui.caseSensitive}
            onClick={() => findUi.set({ caseSensitive: !ui.caseSensitive })}
          >
            Aa
          </button>
          <button
            type="button"
            className={`qw-find-opt${ui.wholeWord ? ' is-on' : ''}`}
            title="Whole words only"
            aria-pressed={ui.wholeWord}
            onClick={() => findUi.set({ wholeWord: !ui.wholeWord })}
          >
            <u>ab</u>
          </button>
          <button type="button" className="qw-find-btn" title="Previous match (Shift+Enter, Shift+F3)" aria-label="Previous match" disabled={!status.count} onClick={() => step(-1)}>
            <ChevronUp aria-hidden />
          </button>
          <button type="button" className="qw-find-btn" title="Next match (Enter, F3)" aria-label="Next match" disabled={!status.count} onClick={() => step(1)}>
            <ChevronDown aria-hidden />
          </button>
          <button type="button" className="qw-find-btn" title="Close (Esc)" aria-label="Close find" onClick={() => closeFindBar(c)}>
            <X aria-hidden />
          </button>
        </div>
        {ui.showReplace && (
          <div className="qw-find-row">
            <input
              className="qw-input qw-find-input"
              placeholder="Replace"
              aria-label="Replace with"
              spellCheck={false}
              value={ui.replacement}
              onChange={(e) => findUi.set({ replacement: e.target.value })}
              onKeyDown={(e) => onKey(e, 'replace')}
            />
            <button type="button" className="qw-btn qw-find-rbtn" title="Replace this match (Enter)" disabled={!status.count} onClick={replace}>
              Replace
            </button>
            <button type="button" className="qw-btn qw-find-rbtn" title={`Replace every match, as one undoable edit (${mod}Alt+Enter)`} disabled={!status.count} onClick={replaceAll}>
              Replace all
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
