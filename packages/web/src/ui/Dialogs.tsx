import { useEffect, useState } from 'react';
import { api, type CrossrefResult } from '../api';
import { XREF_NAMES } from '../editor/derived';
import { useAppState, useController } from './context';
import { bibAuthorYear, bibTitle } from './bibFormat';

function Modal({ title, children, onClose, wide }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="qw-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`qw-modal${wide ? ' is-wide' : ''}`} role="dialog" aria-label={title}>
        <div className="qw-modal-head">
          <h3>{title}</h3>
          <button className="qw-icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="qw-modal-body">{children}</div>
      </div>
    </div>
  );
}

function CitePicker({ onClose }: { onClose: () => void }) {
  const c = useController();
  const bib = useAppState((s) => s.bib);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const [locator, setLocator] = useState('');
  const ql = q.toLowerCase();
  const list = bib.filter((e) => !ql || `${e.id} ${bibAuthorYear(e)} ${bibTitle(e)}`.toLowerCase().includes(ql));
  const toggle = (id: string) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  const insert = () => {
    c.insertCite(sel, locator);
    onClose();
  };
  return (
    <Modal title="Insert citation" onClose={onClose} wide>
      <div className="qw-row">
        <input className="qw-input" autoFocus placeholder="Search author, year, title or key" value={q} onChange={(e) => setQ(e.target.value)} />
        <button
          className="qw-btn"
          onClick={() => {
            onClose();
            c.store.set({ dialog: 'addRef' });
          }}
        >
          Add reference…
        </button>
      </div>
      <ul className="qw-picklist">
        {list.map((e) => (
          <li key={e.id} className={sel.includes(e.id) ? 'is-selected' : ''} onClick={() => toggle(e.id)} onDoubleClick={() => (c.insertCite([e.id], locator), onClose())}>
            <input type="checkbox" readOnly checked={sel.includes(e.id)} />
            <div>
              <div>
                <strong>{bibAuthorYear(e) || e.id}</strong> <span className="qw-muted">@{e.id}</span>
              </div>
              <div className="qw-small">{bibTitle(e)}</div>
            </div>
          </li>
        ))}
        {!list.length && <li className="qw-muted">{bib.length ? 'No matches.' : 'The bibliography is empty.'}</li>}
      </ul>
      <div className="qw-row">
        <input className="qw-input" placeholder="Locator, e.g. p. 33 (optional)" value={locator} onChange={(e) => setLocator(e.target.value)} />
        <button className="qw-btn qw-btn-primary" disabled={!sel.length} onClick={insert}>
          Insert {sel.length > 1 ? `${sel.length} citations` : 'citation'}
        </button>
      </div>
    </Modal>
  );
}

function XrefPicker({ onClose }: { onClose: () => void }) {
  const c = useController();
  const xrefs = useAppState((s) => s.derived.xrefs);
  const list = Object.values(xrefs);
  return (
    <Modal title="Insert cross-reference" onClose={onClose}>
      {!list.length && <p className="qw-muted">No labelled figures, tables, equations or sections yet. Give one a label (e.g. fig-results) first.</p>}
      <ul className="qw-picklist">
        {list.map((x) => (
          <li
            key={x.label}
            onClick={() => {
              c.insertInText(x.label);
              onClose();
            }}
          >
            <div>
              <div>
                <strong>
                  {XREF_NAMES[x.kind]} {x.number}
                </strong>{' '}
                <span className="qw-muted">@{x.label}</span>
              </div>
              {x.text && <div className="qw-small">{x.text}</div>}
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function AddReferenceDialog({ onClose }: { onClose: () => void }) {
  const c = useController();
  const [tab, setTab] = useState<'bibtex' | 'search'>('search');
  const [bibtex, setBibtex] = useState('');
  const [q, setQ] = useState('');
  const [results, setResults] = useState<CrossrefResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const add = async (text: string) => {
    setBusy(true);
    setMsg('');
    try {
      const r = await api.addBib(text);
      c.store.set({ bib: r.entries });
      void c.loadBib();
      c.refreshCitations(true);
      setMsg('Added to the bibliography.');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const search = async () => {
    if (!q.trim()) return;
    setBusy(true);
    setMsg('');
    try {
      setResults((await api.searchBib(q.trim())).results);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Add reference" onClose={onClose} wide>
      <nav className="qw-tabs qw-tabs-inline">
        <button className={tab === 'search' ? 'is-active' : ''} onClick={() => setTab('search')}>
          Search Crossref
        </button>
        <button className={tab === 'bibtex' ? 'is-active' : ''} onClick={() => setTab('bibtex')}>
          Paste BibTeX
        </button>
      </nav>
      {tab === 'bibtex' ? (
        <>
          <textarea className="qw-input qw-mono" rows={10} autoFocus placeholder="@article{key, ...}" value={bibtex} onChange={(e) => setBibtex(e.target.value)} />
          <div className="qw-row">
            <button className="qw-btn qw-btn-primary" disabled={busy || !bibtex.trim()} onClick={() => void add(bibtex)}>
              Add
            </button>
          </div>
        </>
      ) : (
        <>
          <form
            className="qw-row"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <input className="qw-input" autoFocus placeholder="Title, author, DOI…" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="qw-btn" type="submit" disabled={busy}>
              {busy ? 'Searching…' : 'Search'}
            </button>
          </form>
          <ul className="qw-picklist">
            {(results ?? []).map((r, i) => (
              <li key={r.doi || i}>
                <div style={{ flex: 1 }}>
                  <div>
                    <strong>{r.title}</strong>
                  </div>
                  <div className="qw-small">
                    {r.authors} {r.year ? `(${r.year})` : ''} {r.container && <em>{r.container}</em>} {r.doi && <span className="qw-muted">doi:{r.doi}</span>}
                  </div>
                </div>
                <button className="qw-btn" disabled={busy} onClick={() => void add(r.bibtex)}>
                  Add
                </button>
              </li>
            ))}
            {results && !results.length && <li className="qw-muted">No results.</li>}
          </ul>
        </>
      )}
      {msg && <p className="qw-small">{msg}</p>}
    </Modal>
  );
}

function FigureDialog({ onClose }: { onClose: () => void }) {
  const c = useController();
  const [src, setSrc] = useState('');
  const [caption, setCaption] = useState('');
  const [label, setLabel] = useState('');
  const [width, setWidth] = useState('');
  return (
    <Modal title="Insert image or figure" onClose={onClose}>
      <form
        className="qw-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!src.trim()) return;
          c.insertFigure({ src: src.trim(), caption, label: label.trim(), width: width.trim() });
          onClose();
        }}
      >
        <label>
          Image path <span className="qw-muted">(relative to the document, or a URL)</span>
          <input className="qw-input" autoFocus placeholder="figures/plot.png" value={src} onChange={(e) => setSrc(e.target.value)} />
        </label>
        <label>
          Caption <span className="qw-muted">(a captioned image becomes a numbered figure)</span>
          <input className="qw-input" value={caption} onChange={(e) => setCaption(e.target.value)} />
        </label>
        <label>
          Label
          <input className="qw-input" placeholder="fig-name (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label>
          Width
          <input className="qw-input" placeholder="e.g. 60% (optional)" value={width} onChange={(e) => setWidth(e.target.value)} />
        </label>
        <div className="qw-row">
          <button className="qw-btn qw-btn-primary" type="submit" disabled={!src.trim()}>
            Insert
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ExportLog({ onClose }: { onClose: () => void }) {
  const log = useAppState((s) => s.exportLog);
  return (
    <Modal title="Export failed" onClose={onClose} wide>
      <pre className="qw-log">{log}</pre>
    </Modal>
  );
}

export function Dialogs() {
  const c = useController();
  const dialog = useAppState((s) => s.dialog);
  const onClose = () => {
    c.store.set({ dialog: null });
    c.editor?.commands.focus();
  };
  switch (dialog) {
    case 'cite':
      return <CitePicker onClose={onClose} />;
    case 'xref':
      return <XrefPicker onClose={onClose} />;
    case 'addRef':
      return <AddReferenceDialog onClose={onClose} />;
    case 'figure':
      return <FigureDialog onClose={onClose} />;
    case 'exportLog':
      return <ExportLog onClose={onClose} />;
    default:
      return null;
  }
}
