import { useEffect, useRef } from 'react';
import { useAppState, useController } from './context';
import { FrontMatterForm } from './FrontMatterForm';
import { ZoteroPanel } from './ZoteroPanel';
import { setPanes, usePanes } from './panes';
import { SourceControl } from '../git/GitUI';

export interface SidePanelTab {
  id: string;
  title: React.ReactNode;
  render: () => React.ReactNode;
}

function Outline() {
  const c = useController();
  const outline = useAppState((s) => s.derived.outline);
  if (!outline.length) return <p className="qw-muted">No headings yet.</p>;
  return (
    <ul className="qw-outline">
      {outline.map((h, i) => (
        <li key={i} style={{ paddingLeft: (h.level - 1) * 14 }}>
          <button onClick={() => c.goTo(h.pos)}>
            {h.number && <span className="qw-outline-num">{h.number}</span>}
            {h.text || <em>(empty heading)</em>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Tabs of the left pane (document structure). */
export const leftTabs: SidePanelTab[] = [
  { id: 'outline', title: 'Outline', render: () => <Outline /> },
  {
    id: 'details',
    title: 'Details',
    render: () => (
      <>
        <FrontMatterForm />
        <ZoteroPanel />
      </>
    ),
  },
];

/** A chevron pointing left or right. */
function Chevron({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={dir === 'left' ? 'M10 3.5 5.5 8l4.5 4.5' : 'M6 3.5 10.5 8 6 12.5'} />
    </svg>
  );
}

function Tabs({ tabs, active, onPick, side }: { tabs: SidePanelTab[]; active: string; onPick: (id: string) => void; side: 'left' | 'right' }) {
  return (
    <div className="qw-pane-head">
      <nav className="qw-tabs">
        {tabs.map((t) => (
          <button key={t.id} className={t.id === active ? 'is-active' : ''} onClick={() => onPick(t.id)}>
            {t.title}
          </button>
        ))}
      </nav>
      <button className="qw-icon-btn qw-pane-collapse" title={`Hide the ${side} pane`} aria-label={`Hide the ${side} pane`} onClick={() => setPanes({ [side]: false })}>
        <Chevron dir={side} />
      </button>
    </div>
  );
}

/** The thin strip a hidden pane leaves behind: click to show it again. */
function Rail({ side, labels, onPick }: { side: 'left' | 'right'; labels: SidePanelTab[]; onPick: (id: string) => void }) {
  return (
    <aside className={`qw-rail qw-rail-${side}`}>
      <button className="qw-icon-btn" title={`Show the ${side} pane`} aria-label={`Show the ${side} pane`} onClick={() => setPanes({ [side]: true })}>
        <Chevron dir={side === 'left' ? 'right' : 'left'} />
      </button>
      {labels.map((t) => (
        <button
          key={t.id}
          className="qw-rail-tab"
          onClick={() => {
            onPick(t.id);
            setPanes({ [side]: true });
          }}
        >
          {t.title}
        </button>
      ))}
    </aside>
  );
}

export function LeftPanel() {
  const c = useController();
  const open = usePanes((p) => p.left);
  const active = useAppState((s) => s.leftTab);
  const pick = (id: string) => c.store.set({ leftTab: id });
  if (!open) return <Rail side="left" labels={leftTabs} onPick={pick} />;
  const tab = leftTabs.find((t) => t.id === active) ?? leftTabs[0];
  return (
    <aside className="qw-side qw-side-left">
      <Tabs tabs={leftTabs} active={tab.id} onPick={pick} side="left" />
      <div className="qw-side-body">{tab.render()}</div>
    </aside>
  );
}

/** Review tabs (Changes, Comments, ...) over the Source control section. */
export function RightPanel({ tabs }: { tabs: SidePanelTab[] }) {
  const c = useController();
  const open = usePanes((p) => p.right);
  const active = useAppState((s) => s.sideTab);
  const pick = (id: string) => c.store.set({ sideTab: id });
  // Something asked for another tab (a click on a change or comment, the status bar): show the pane.
  const last = useRef(active);
  useEffect(() => {
    if (last.current !== active && !open) setPanes({ right: true });
    last.current = active;
  }, [active, open]);
  if (!open) return <Rail side="right" labels={tabs} onPick={pick} />;
  const tab = tabs.find((t) => t.id === active) ?? tabs[0];
  return (
    <aside className="qw-side qw-side-right">
      <Tabs tabs={tabs} active={tab.id} onPick={pick} side="right" />
      <div className="qw-side-body">{tab.render()}</div>
      <SourceControl />
    </aside>
  );
}
