import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { COPY } from '../copy';
import { useAppState, useController } from './context';
import { FrontMatterForm } from './FrontMatterForm';
import { showReferences, useOutlineWithRefs } from './Page';
import { ZoteroPanel } from './ZoteroPanel';
import { StylesTab } from './TemplateEditor';
import { DEFAULT_PANE_W, dragPaneWidth, endPaneResize, setPanes, usePanes } from './panes';
import { SourceControl } from '../git/GitUI';
import { useStore } from '../state/store';
import { pageConfig } from '../page/plugin';
import { resolveMetaFields } from '../pandoc/shortcode';
import { isDeck } from '../page/style';
import { SlideOutline } from './SlidesTab';

export interface SidePanelTab {
  id: string;
  title: React.ReactNode;
  render: () => React.ReactNode;
}

function Outline() {
  const c = useController();
  const outline = useOutlineWithRefs();
  const refsPos = useAppState((s) => s.derived.refsPos);
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  // Numbers only where the page shows them: number-sections (or the template) on, down to its depth.
  const secDepth = useStore(pageConfig, (p) => p.secDepth);
  if (!outline.length) return <p className="qw-muted">{COPY.leftPane.noHeadings}</p>;
  return (
    <ul className="qw-outline">
      {outline.map((h, i) => (
        <li key={i} style={{ paddingLeft: (h.level - 1) * 14 }}>
          <button onClick={() => (h.pos === refsPos || h.pos === Number.MAX_SAFE_INTEGER ? showReferences() : c.goTo(h.pos))}>
            {h.number && h.level <= secDepth && <span className="qw-outline-num">{h.number}</span>}
            {resolveMetaFields(h.text, meta) || <em>{COPY.leftPane.emptyHeading}</em>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Tabs of the left pane (document structure). */
export const leftTabs: SidePanelTab[] = [
  { id: 'outline', title: COPY.leftPane.outline, render: () => <Outline /> },
  {
    id: 'details',
    title: COPY.leftPane.details,
    render: () => (
      <>
        <FrontMatterForm />
        <ZoteroPanel />
      </>
    ),
  },
  { id: 'template', title: COPY.leftPane.styles, render: () => <StylesTab /> },
];

/** A deck's left pane: the outline is the slides, as pictures. */
const deckTabs: SidePanelTab[] = [{ id: 'outline', title: COPY.leftPane.outline, render: () => <SlideOutline /> }, ...leftTabs.slice(1)];

/** A chevron pointing left or right. */
function Chevron({ dir }: { dir: 'left' | 'right' }) {
  const Icon = dir === 'left' ? ChevronLeft : ChevronRight;
  return <Icon size={15} strokeWidth={1.9} aria-hidden />;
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

/** Drag the pane's inner edge to resize it; double-click resets the default width. */
function ResizeHandle({ side }: { side: 'left' | 'right' }) {
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    const x0 = e.clientX;
    const w0 = el.parentElement!.getBoundingClientRect().width;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('is-pane-resizing');
    const move = (ev: PointerEvent) => dragPaneWidth(side, w0 + (side === 'left' ? ev.clientX - x0 : x0 - ev.clientX));
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      document.body.classList.remove('is-pane-resizing');
      endPaneResize();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };
  const nudge = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const w = e.currentTarget.parentElement!.getBoundingClientRect().width;
    dragPaneWidth(side, w + (e.key === 'ArrowRight' ? 1 : -1) * (side === 'left' ? 1 : -1) * 16);
    endPaneResize();
  };
  return (
    <div
      className={`qw-pane-resize qw-pane-resize-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize the ${side} pane (double-click to reset)`}
      title="Drag to resize; double-click to reset"
      tabIndex={0}
      onPointerDown={start}
      onKeyDown={nudge}
      onDoubleClick={() => {
        dragPaneWidth(side, DEFAULT_PANE_W[side]);
        endPaneResize();
      }}
    />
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
  const deck = useAppState((s) => isDeck(s.payload?.meta as Record<string, unknown> | undefined));
  const tabs = deck ? deckTabs : leftTabs;
  if (!open) return <Rail side="left" labels={tabs} onPick={pick} />;
  const tab = tabs.find((t) => t.id === active) ?? tabs[0];
  return (
    <aside className="qw-side qw-side-left">
      <Tabs tabs={tabs} active={tab.id} onPick={pick} side="left" />
      <div className="qw-side-body">{tab.render()}</div>
      <ResizeHandle side="left" />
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
      <ResizeHandle side="right" />
    </aside>
  );
}
