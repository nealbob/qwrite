import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type CrossrefResult } from '../api';
import { XREF_NAMES, XREF_PREFIXES, type XrefTarget } from '../editor/derived';
import { matchXref } from '../editor/suggest';
import { openFileDialog } from '../files/store';
import { isLocalPicture } from '../editor/pictures';
import { useAppState, useController } from './context';
import { bibAuthorYear, bibTitle } from './bibFormat';
import { CiteFields, CitePreview, LibraryHits, useLibraryHits } from './CiteFields';
import type { CiteModel } from '../editor/citeModel';

export function Modal({ title, children, onClose, wide, className }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean; className?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="qw-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`qw-modal${wide ? ' is-wide' : ''}${className ? ` ${className}` : ''}`} role="dialog" aria-label={title}>
        <div className="qw-modal-head">
          <h3>{title}</h3>
          <button className="qw-icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="qw-modal-body">{children}</div>
      </div>
    </div>
  );
}

/**
 * Pick references (search, tick), then set the citation's style and each reference's prefix and
 * suffix, with a preview, and insert it.
 */
function CitePicker({ onClose }: { onClose: () => void }) {
  const c = useController();
  const bib = useAppState((s) => s.bib);
  const [q, setQ] = useState('');
  const [model, setModel] = useState<CiteModel>({ style: 'paren', items: [] });
  const ql = q.toLowerCase();
  const list = bib.filter((e) => !ql || ql.split(/\s+/).every((t) => `${e.id} ${bibAuthorYear(e)} ${bibTitle(e)}`.toLowerCase().includes(t)));
  const [hi, setHi] = useState(0);
  const sel = model.items.map((it) => it.key);
  const library = useLibraryHits(q);
  const connected = useAppState((s) => !!s.zotero?.connected);
  const toggle = (id: string) =>
    setModel({ ...model, items: sel.includes(id) ? model.items.filter((it) => it.key !== id) : [...model.items, { key: id, prefix: '', suffix: '' }] });
  const insert = (m = model) => {
    if (!m.items.length) return;
    c.insertCiteModel(m);
    onClose();
  };
  return (
    <Modal title="Insert citation" onClose={onClose} wide>
      <div className="qw-row">
        <input
          className="qw-input"
          autoFocus
          placeholder="Search author, year, title or key"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setHi(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setHi((h) => (list.length ? (h + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length : 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (e.ctrlKey || e.metaKey || (sel.length && !list[hi])) insert();
              else if (list[hi]) toggle(list[hi].id);
            }
          }}
        />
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
      <ul className="qw-picklist" style={{ maxHeight: sel.length ? '28vh' : undefined }}>
        {list.map((e, i) => (
          <li
            key={e.id}
            ref={(el) => {
              if (i === hi) el?.scrollIntoView({ block: 'nearest' });
            }}
            className={`${sel.includes(e.id) ? 'is-selected' : ''}${i === hi ? ' is-active' : ''}`}
            onClick={() => toggle(e.id)}
            onDoubleClick={() => insert(sel.includes(e.id) ? model : { ...model, items: [...model.items, { key: e.id, prefix: '', suffix: '' }] })}
          >
            <input type="checkbox" readOnly checked={sel.includes(e.id)} />
            <div>
              <div>
                <strong>{bibAuthorYear(e) || e.id}</strong> <span className="qw-muted">@{e.id}</span>
              </div>
              <div className="qw-small">{bibTitle(e)}</div>
            </div>
          </li>
        ))}
        {!list.length && <li className="qw-muted">{bib.length ? 'No matches in the bibliography.' : 'The bibliography is empty.'}</li>}
      </ul>
      <LibraryHits
        className="qw-library-dialog"
        hits={library}
        exclude={list.map((e) => e.id)}
        onKey={(k) => {
          if (!sel.includes(k)) setModel((m) => ({ ...m, items: [...m.items, { key: k, prefix: '', suffix: '' }] }));
        }}
      />
      {connected && q.trim().length >= 2 && !library.length && !list.length && <p className="qw-muted qw-small">Nothing in Zotero matches either.</p>}
      {sel.length > 0 && (
        <div className="qw-cite-compose">
          <CiteFields model={model} setModel={setModel} onEnter={() => insert()} />
          <CitePreview model={model} empty="" />
        </div>
      )}
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" disabled={!sel.length} onClick={() => insert()}>
          Insert citation{sel.length > 1 ? ` (${sel.length} references)` : ''}
        </button>
        <span className="qw-muted qw-small">Arrow keys move, Enter ticks the highlighted reference, Ctrl+Enter inserts.</span>
      </div>
    </Modal>
  );
}

const GROUP_ORDER = XREF_PREFIXES;

function XrefPicker({ onClose }: { onClose: () => void }) {
  const c = useController();
  const xrefs = useAppState((s) => s.derived.xrefs);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const all = Object.values(xrefs);
  // grouped by type, in document order within a group
  const groups = GROUP_ORDER.map((k) => ({ kind: k, items: all.filter((x) => x.kind === k && matchXref(x, q)).sort((a, b) => a.pos - b.pos) })).filter((g) => g.items.length);
  const flat: XrefTarget[] = groups.flatMap((g) => g.items);
  const pick = (x: XrefTarget) => {
    c.insertInText(x.label);
    onClose();
  };
  return (
    <Modal title="Insert cross-reference" onClose={onClose}>
      {!all.length && <p className="qw-muted">No labelled figures, tables, equations or sections yet. Hover one and click its label chip (or add + label) first.</p>}
      {all.length > 0 && (
        <input
          className="qw-input"
          autoFocus
          placeholder="Search label, type, number or caption"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setHi(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setHi((h) => (flat.length ? (h + (e.key === 'ArrowDown' ? 1 : -1) + flat.length) % flat.length : 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (flat[hi]) pick(flat[hi]);
            }
          }}
        />
      )}
      <ul className="qw-picklist" role="listbox">
        {groups.map((g) => (
          <li key={g.kind} className="qw-pick-group" role="presentation">
            <div className="qw-pick-head">{XREF_NAMES[g.kind]}s</div>
            <ul>
              {g.items.map((x) => {
                const i = flat.indexOf(x);
                return (
                  <li key={x.label} role="option" aria-selected={i === hi} ref={(el) => {
 if (i === hi) el?.scrollIntoView({ block: 'nearest' });
 }} className={i === hi ? 'is-active' : ''} onMouseEnter={() => setHi(i)} onClick={() => pick(x)}>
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
                );
              })}
            </ul>
          </li>
        ))}
        {all.length > 0 && !flat.length && <li className="qw-muted">No matches.</li>}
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
      const z = r.zotero;
      setMsg(
        'Added to the bibliography.' +
          (z?.saved.length ? (z.saved.some((x) => x.created) ? ' Also saved to Zotero.' : ' Linked to the copy already in Zotero.') : '') +
          (z?.error ? ` Not saved to Zotero: ${z.error}` : ''),
      );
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
  const [keep, setKeep] = useState(false);
  const [err, setErr] = useState('');
  const path = src.trim();
  // A file outside the document's folder is copied into it.
  const outside = /^(\.\.[\\/]|[a-z]:[\\/]|[\\/])/i.test(path);
  const insert = async () => {
    try {
      const at = isLocalPicture(path) ? (await api.pictureAdd({ path, keep: keep && outside })).src : path;
      c.insertFigure({ src: at, caption, label: label.trim(), width: width.trim() });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Modal title="Insert image or figure" onClose={onClose}>
      <form
        className="qw-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (path) void insert();
        }}
      >
        <label>
          Image path <span className="qw-muted">(relative to the document, or a URL)</span>
          <span className="qw-row">
            <input className="qw-input" autoFocus placeholder="figures/plot.png" value={src} onChange={(e) => setSrc(e.target.value)} />
            <button type="button" className="qw-btn" onClick={() => openFileDialog('image', { onFile: setSrc })}>
              Browse…
            </button>
          </span>
        </label>
        {outside && (
          <label className="qw-te-check qw-small">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep updated from the original file
          </label>
        )}
        {err && <div className="qw-error-text">{err}</div>}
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
