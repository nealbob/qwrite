import { useAppState, useController } from './context';
import { suggestItems } from '../editor/suggest';

/** The inline @ suggestion list. */
export function SuggestMenu() {
  const c = useController();
  const s = useAppState((st) => st.suggest);
  const bib = useAppState((st) => st.bib);
  const xrefs = useAppState((st) => st.derived.xrefs);
  const mode = useAppState((st) => st.mode);
  if (!s.active || !s.rect || mode !== 'visual') return null;
  const items = suggestItems(s.query, bib, xrefs);
  if (!items.length) return null;
  const height = items.length * 27 + 10 + (s.bracket ? 24 : 0);
  const top = s.rect.bottom + 4 + height > window.innerHeight - 8 && s.rect.top - 4 - height > 8 ? s.rect.top - 4 - height : s.rect.bottom + 4;
  return (
    <ul className="qw-suggest" style={{ left: Math.max(8, Math.min(s.rect.left, window.innerWidth - 380)), top }} onMouseDown={(e) => e.preventDefault()}>
      {items.map((it, i) => (
        <li key={it.kind + it.key} className={i === s.index ? 'is-active' : ''} onClick={() => c.pickSuggestion(it.key)}>
          <span className={`qw-suggest-kind qw-suggest-${it.kind}`}>{it.kind === 'xref' ? 'ref' : 'cite'}</span>
          <span className="qw-suggest-key">@{it.label}</span>
          <span className="qw-suggest-detail">{it.detail}</span>
        </li>
      ))}
      {s.bracket && <li className="qw-suggest-hint">Add more with ; and a page with , p. 33 — type ] to finish the citation</li>}
    </ul>
  );
}

export function Toast() {
  const c = useController();
  const t = useAppState((s) => s.toast);
  if (!t) return null;
  return (
    <div className="qw-toast" role="status" key={t.id}>
      {t.text}
      {t.action && (
        <button
          className="qw-toast-action"
          onClick={() => {
            c.store.set({ toast: null });
            t.action!.run();
          }}
        >
          {t.action.label}
        </button>
      )}
    </div>
  );
}
