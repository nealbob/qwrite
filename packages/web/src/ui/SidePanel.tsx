import { useState } from 'react';
import { useAppState, useController } from './context';
import { bibAuthorYear, bibTitle } from './bibFormat';
import { FrontMatterForm } from './FrontMatterForm';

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

function References() {
  const c = useController();
  const bib = useAppState((s) => s.bib);
  const files = useAppState((s) => s.bibFiles);
  const citeRaws = useAppState((s) => s.derived.citeRaws);
  const missing = useAppState((s) => s.missingKeys);
  const [q, setQ] = useState('');
  const cited = new Set(citeRaws.flatMap((r) => Array.from(r.matchAll(/@([\w:.#$%&\-+?<>~/]+)/g), (m) => m[1].replace(/[.:]+$/, ''))));
  const ql = q.toLowerCase();
  const list = bib.filter((e) => !ql || `${e.id} ${bibAuthorYear(e)} ${bibTitle(e)}`.toLowerCase().includes(ql));
  return (
    <div className="qw-refs-tab">
      <div className="qw-row">
        <input className="qw-input" placeholder="Filter references" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="qw-btn" onClick={() => c.store.set({ dialog: 'addRef' })}>
          Add…
        </button>
      </div>
      {files.length > 0 && <p className="qw-muted qw-small">{files.map((f) => f.split(/[\\/]/).pop()).join(', ')}</p>}
      {missing.length > 0 && <p className="qw-missing-note">Missing from bibliography: {missing.join(', ')}</p>}
      {!bib.length && <p className="qw-muted">No references yet. Use “Add…” to paste BibTeX or search Crossref.</p>}
      <ul className="qw-reflist">
        {list.map((e) => (
          <li key={e.id} className={cited.has(e.id) ? 'is-cited' : ''}>
            <div className="qw-ref-key">
              @{e.id}
              {cited.has(e.id) && <span className="qw-badge">cited</span>}
            </div>
            <div className="qw-ref-meta">{bibAuthorYear(e)}</div>
            <div className="qw-ref-title">{bibTitle(e)}</div>
            <button className="qw-link-btn" onClick={() => c.insertCite([e.id])}>
              Cite
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Built-in tabs. The review UI can pass more via <SidePanel extraTabs>. */
export const defaultTabs: SidePanelTab[] = [
  { id: 'outline', title: 'Outline', render: () => <Outline /> },
  { id: 'references', title: 'References', render: () => <References /> },
  { id: 'details', title: 'Details', render: () => <FrontMatterForm /> },
];

export function SidePanel({ extraTabs = [] }: { extraTabs?: SidePanelTab[] }) {
  const c = useController();
  const active = useAppState((s) => s.sideTab);
  const tabs = [...defaultTabs, ...extraTabs];
  const tab = tabs.find((t) => t.id === active) ?? tabs[0];
  return (
    <aside className="qw-side">
      <nav className="qw-tabs">
        {tabs.map((t) => (
          <button key={t.id} className={t.id === tab.id ? 'is-active' : ''} onClick={() => c.store.set({ sideTab: t.id })}>
            {t.title}
          </button>
        ))}
      </nav>
      <div className="qw-side-body">{tab.render()}</div>
    </aside>
  );
}
