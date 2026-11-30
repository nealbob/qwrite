/**
 * The parts of a citation editor shared by the citation popover and the Insert citation dialog:
 * the style switch, the references with their prefix and suffix, and a live preview.
 */
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useEffect, useState, type Ref } from 'react';
import type { ZoteroHit } from '@qwrite/core/types';
import { api } from '../api';
import { CITE_STYLES, citeMarkdown, type CiteItem, type CiteModel } from '../editor/citeModel';
import { useAppState, useController } from './context';
import { bibAuthorYear } from './bibFormat';

export function CiteFields({
  model,
  setModel,
  firstRef,
  onEnter,
}: {
  model: CiteModel;
  setModel: (m: CiteModel) => void;
  /** Gets the first editable field (to focus it). */
  firstRef?: Ref<HTMLInputElement>;
  /** Enter in a field (apply / insert). */
  onEnter?: () => void;
}) {
  const bib = useAppState((s) => s.bib);
  const byKey = new Map(bib.map((e) => [e.id, e]));
  const setItem = (i: number, patch: Partial<CiteItem>) => setModel({ ...model, items: model.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const move = (i: number, d: number) => {
    const items = model.items.slice();
    [items[i], items[i + d]] = [items[i + d], items[i]];
    setModel({ ...model, items });
  };
  const remove = (i: number) => setModel({ ...model, items: model.items.filter((_, j) => j !== i) });
  const keyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && onEnter) {
      e.preventDefault();
      onEnter();
    }
  };
  return (
    <>
      <div className="qw-seg" role="radiogroup" aria-label="Citation style">
        {CITE_STYLES.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={model.style === s.id} className={model.style === s.id ? 'is-active' : ''} title={s.hint} onClick={() => setModel({ ...model, style: s.id })}>
            {s.label}
          </button>
        ))}
      </div>
      <ol className="qw-cite-items">
        {model.items.map((it, i) => {
          const e = byKey.get(it.key);
          const noPrefix = model.style === 'intext' && i === 0;
          return (
            <li key={it.key}>
              <div className="qw-cite-head">
                <span className="qw-mono">@{it.key}</span>
                <span className={e ? 'qw-muted qw-small' : 'qw-error-text'}>{e ? bibAuthorYear(e) : 'not in the bibliography'}</span>
                <span className="qw-cite-tools">
                  <button type="button" className="qw-btn qw-btn-sm qw-btn-icon" disabled={i === 0} title="Move up" aria-label="Move up" onClick={() => move(i, -1)}>
                    <ChevronUp aria-hidden />
                  </button>
                  <button type="button" className="qw-btn qw-btn-sm qw-btn-icon" disabled={i === model.items.length - 1} title="Move down" aria-label="Move down" onClick={() => move(i, 1)}>
                    <ChevronDown aria-hidden />
                  </button>
                  <button type="button" className="qw-btn qw-btn-sm qw-btn-icon" title="Remove this reference" aria-label="Remove" onClick={() => remove(i)}>
                    <X aria-hidden />
                  </button>
                </span>
              </div>
              <div className="qw-cite-fields">
                <input
                  ref={i === 0 && !noPrefix ? firstRef : undefined}
                  className="qw-input"
                  aria-label={`Prefix for ${it.key}`}
                  placeholder={noPrefix ? '(no prefix for Author (Year))' : 'Prefix, e.g. see'}
                  disabled={noPrefix}
                  value={noPrefix ? '' : it.prefix}
                  onChange={(ev) => setItem(i, { prefix: ev.target.value })}
                  onKeyDown={keyDown}
                />
                <input
                  ref={i === 0 && noPrefix ? firstRef : undefined}
                  className="qw-input"
                  aria-label={`Suffix for ${it.key}`}
                  placeholder="Page or suffix, e.g. p. 33"
                  value={it.suffix}
                  onChange={(ev) => setItem(i, { suffix: ev.target.value })}
                  onKeyDown={keyDown}
                />
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** The citation as it will read in the document's citation style, and its markdown. */
export function CitePreview({ model, empty }: { model: CiteModel; empty: string }) {
  const md = citeMarkdown(model);
  const [preview, setPreview] = useState<{ md: string; text: string } | null>(null);
  useEffect(() => {
    if (!md) return;
    let live = true;
    const t = setTimeout(() => {
      api
        .renderCitations({ cites: [md] })
        .then((r) => live && setPreview({ md, text: r.rendered[0] ?? md }))
        .catch(() => live && setPreview({ md, text: md }));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [md]);
  return (
    <div className="qw-cite-preview">
      {md ? (
        <>
          <div>{preview?.md === md ? preview.text : '…'}</div>
          <code className="qw-muted qw-small">{md}</code>
        </>
      ) : (
        <span className="qw-muted qw-small">{empty}</span>
      )}
    </div>
  );
}

/** Zotero items matching a search (debounced; [] when no library is connected). */
export function useLibraryHits(q: string): ZoteroHit[] {
  const c = useController();
  const connected = useAppState((s) => !!s.zotero?.connected);
  const [hits, setHits] = useState<{ q: string; hits: ZoteroHit[] }>({ q: '', hits: [] });
  useEffect(() => {
    if (!connected || q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(() => void c.searchLibrary(q).then((h) => live && setHits({ q, hits: h })), 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, connected, c]);
  return connected && hits.q === q ? hits.hits : [];
}

/** A list of Zotero hits; picking one imports it into the bibliography and hands back its key. */
export function LibraryHits({ hits, onKey, exclude = [], className }: { hits: ZoteroHit[]; onKey: (key: string) => void; exclude?: string[]; className?: string }) {
  const c = useController();
  const [busy, setBusy] = useState('');
  // Imported here since the search ran (its hits do not know yet).
  const [imported, setImported] = useState<Record<string, string>>({});
  const list = hits
    .map((h) => (imported[h.id] ? { ...h, inBib: imported[h.id] } : h))
    .filter((h) => !(h.inBib && exclude.includes(h.inBib)) && !(h.citationKey && exclude.includes(h.citationKey)));
  if (!list.length) return null;
  const pick = async (h: ZoteroHit) => {
    if (h.inBib) return onKey(h.inBib);
    setBusy(h.id);
    const k = await c.importFromLibrary(h.id);
    setBusy('');
    if (k) {
      setImported((m) => ({ ...m, [h.id]: k }));
      onKey(k);
    }
  };
  return (
    <div className={`qw-library-hits${className ? ' ' + className : ''}`}>
      <div className="qw-library-title">From Zotero</div>
      <ul>
        {list.map((h) => (
          <li key={h.id} onMouseDown={(e) => e.preventDefault()} onClick={() => void pick(h)} title={h.inBib ? `Already in the bibliography as @${h.inBib}` : 'Adds it to the bibliography'}>
            <span className="qw-library-who">{[h.authors, h.year].filter(Boolean).join(' ') || h.citationKey || 'Untitled'}</span>
            <span className="qw-library-what">
              {h.title}
              {h.library !== 'My Library' && <span className="qw-muted"> · {h.library}</span>}
            </span>
            <span className="qw-library-state">{busy === h.id ? 'Adding…' : h.inBib ? `@${h.inBib}` : '+ add'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
