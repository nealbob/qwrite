/**
 * The parts of a citation editor shared by the citation popover and the Insert citation dialog:
 * the style switch, the references with their prefix and suffix, and a live preview.
 */
import { useEffect, useState, type Ref } from 'react';
import { api } from '../api';
import { CITE_STYLES, citeMarkdown, type CiteItem, type CiteModel } from '../editor/citeModel';
import { useAppState } from './context';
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
                  <button type="button" className="qw-btn qw-btn-sm" disabled={i === 0} title="Move up" aria-label="Move up" onClick={() => move(i, -1)}>
                    ↑
                  </button>
                  <button type="button" className="qw-btn qw-btn-sm" disabled={i === model.items.length - 1} title="Move down" aria-label="Move down" onClick={() => move(i, 1)}>
                    ↓
                  </button>
                  <button type="button" className="qw-btn qw-btn-sm" title="Remove this reference" aria-label="Remove" onClick={() => remove(i)}>
                    ✕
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
