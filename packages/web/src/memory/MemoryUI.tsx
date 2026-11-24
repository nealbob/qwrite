/**
 * Settings > Writing memory (File > Writing memory…): review what assistants propose to remember about
 * the author's writing, and browse or delete what is kept. docs/WRITING_MEMORY.md.
 */
import { useEffect, useState } from 'react';
import type { MemoryEntry, MemoryProposal, MemoryScope, MemoryTags } from '@qwrite/core/types';
import { api } from '../api';
import { refreshMemory, useMemoryUi } from './store';
import './memory.css';

const SCOPE_LABEL: Record<MemoryScope, string> = { user: 'You', template: 'Template', project: 'This project' };
const SCOPE_HELP: Record<MemoryScope, string> = {
  user: 'Your own voice and preferences, kept on this computer (~/.qwrite/memory).',
  template: "The house style of the venue this document's template is for. Kept with the template, so it travels with it.",
  project: "Decisions about this document or project, kept in the document folder's .qwrite/memory (shared with collaborators through the repository).",
};

const scopeName = (e: { scope: MemoryScope; template?: string }) => (e.scope === 'template' ? `Template: ${e.template}` : SCOPE_LABEL[e.scope]);
const key = (e: MemoryEntry) => `${e.scope === 'template' ? `template:${e.template}` : e.scope}/${e.name}`;

function Tags({ t, empty }: { t: MemoryTags; empty?: string }) {
  const all = [...t.genre, ...t.venue, ...t.audience];
  if (!all.length) return empty ? <span className="qw-muted qw-small">{empty}</span> : null;
  return (
    <span className="qw-mem-tags">
      {(['genre', 'venue', 'audience'] as const).flatMap((k) =>
        t[k].map((x) => (
          <span key={`${k}-${x}`} className={`qw-mem-tag qw-mem-tag-${k}`} title={k}>
            {x}
          </span>
        )),
      )}
    </span>
  );
}

function Proposal({ p, busy, run }: { p: MemoryProposal; busy: boolean; run: (fn: () => Promise<unknown>) => void }) {
  const [text, setText] = useState(p.entry.text);
  useEffect(() => setText(p.entry.text), [p.id, p.entry.text]);
  const del = p.action === 'delete';
  return (
    <li className="qw-mem-card qw-mem-proposal">
      <div className="qw-mem-head">
        <strong>{p.entry.name}</strong>
        <span className="qw-mem-scope">{scopeName(p.entry)}</span>
        {!del && <span className="qw-mem-kind">{p.entry.kind}</span>}
        <Tags t={p.entry.appliesTo} />
        <span className="qw-muted qw-small qw-mem-by">
          {del ? 'Delete, proposed' : p.current ? 'Change, proposed' : 'New, proposed'} by {p.proposedBy || 'an assistant'}
        </span>
      </div>
      {p.rationale && <p className="qw-small qw-mem-why">{p.rationale}</p>}
      {p.current && (
        <div className="qw-mem-current">
          <div className="qw-muted qw-small">{del ? 'Memory to delete' : 'Currently'}</div>
          <div className="qw-mem-text">{p.current.text}</div>
        </div>
      )}
      {!del && <textarea className="qw-input qw-mem-edit" rows={Math.min(12, Math.max(3, text.split('\n').reduce((n, l) => n + 1 + Math.floor(l.length / 55), 0)))} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Proposed text for ${p.entry.name}`} />}
      {p.entry.evidence.length > 0 && <div className="qw-muted qw-small">Evidence: {p.entry.evidence.join(', ')}</div>}
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" disabled={busy || (!del && !text.trim())} onClick={() => run(() => api.memoryAccept(p.id, text === p.entry.text ? undefined : text))}>
          {del ? 'Delete it' : text === p.entry.text ? 'Accept' : 'Accept edited'}
        </button>
        <button className="qw-btn" disabled={busy} onClick={() => run(() => api.memoryReject(p.id))}>
          {del ? 'Keep it' : 'Reject'}
        </button>
      </div>
    </li>
  );
}

export function MemorySettings() {
  const data = useMemoryUi((s) => s.data);
  const loadError = useMemoryUi((s) => s.error);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => void refreshMemory(), []);

  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr('');
    fn()
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        setBusy(false);
        void refreshMemory();
      });
  };

  if (!data) return <p className="qw-muted">{loadError ? `Could not load writing memory: ${loadError}` : 'Loading…'}</p>;
  const { proposals, entries, docTags, stores, applies } = data;
  const all = (fn: (p: MemoryProposal) => Promise<unknown>) => run(async () => {
    for (const p of proposals) await fn(p);
  });

  return (
    <div className="qw-mem">
      <p className="qw-small qw-muted">
        What assistants have learned about your writing. They read it with <code>get_memory</code> and suggest changes, which you accept or reject here.{' '}
        {docTags ? (
          <>
            This document: <Tags t={docTags} empty="no tags (set them in the template's memory: key or the front matter's qwrite: key)" />
          </>
        ) : (
          'No document is open: showing your own memory.'
        )}
      </p>

      {proposals.length > 0 && (
        <section className="qw-settings-section">
          <div className="qw-mem-section-head">
            <h4>Proposed updates ({proposals.length})</h4>
            {proposals.length > 1 && (
              <span>
                <button className="qw-link-btn" disabled={busy} onClick={() => all((p) => api.memoryAccept(p.id))}>
                  Accept all
                </button>
                <button className="qw-link-btn" disabled={busy} onClick={() => all((p) => api.memoryReject(p.id))}>
                  Reject all
                </button>
              </span>
            )}
          </div>
          <ul className="qw-mem-list">
            {proposals.map((p) => (
              <Proposal key={p.id} p={p} busy={busy} run={run} />
            ))}
          </ul>
        </section>
      )}
      {err && <p className="qw-error-text">{err}</p>}

      {stores.map((s) => {
        const mine = entries.filter((e) => e.scope === s.scope && e.template === s.template);
        return (
          <section key={`${s.scope}-${s.template ?? ''}`} className="qw-settings-section">
            <h4 title={s.dir}>
              {scopeName(s)} <span className="qw-muted qw-small">({mine.length})</span>
            </h4>
            <p className="qw-small qw-muted qw-mem-help">{SCOPE_HELP[s.scope]}</p>
            {mine.length === 0 ? (
              <p className="qw-small qw-muted">Nothing yet.</p>
            ) : (
              <ul className="qw-mem-list">
                {mine.map((e) => (
                  <li key={key(e)} className={`qw-mem-card${applies[key(e)] ? '' : ' is-inactive'}`}>
                    <div className="qw-mem-head">
                      <strong>{e.name}</strong>
                      <span className="qw-mem-kind">{e.kind}</span>
                      <Tags t={e.appliesTo} />
                      {!applies[key(e)] && <span className="qw-muted qw-small">does not apply to this document</span>}
                      <button
                        className="qw-link-btn qw-mem-del"
                        disabled={busy}
                        onClick={() => {
                          if (confirm(`Delete the memory "${e.name}"?`)) run(() => api.memoryDelete(e.scope, e.name, e.template));
                        }}
                      >
                        Delete
                      </button>
                    </div>
                    <div className="qw-mem-text">{e.text}</div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
