import { useAppState, useController } from './context';

export function metaString(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(metaString).join(', ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return metaString(o.name ?? o.text ?? o.literal ?? '');
  }
  return '';
}

export function metaAuthors(v: unknown): string[] {
  if (v == null) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr.map((a) => metaString(a)).filter(Boolean);
}

/** The document's title block, as it would print. */
export function TitleBlock() {
  const c = useController();
  const meta = useAppState((s) => s.payload?.meta);
  if (!meta) return null;
  const title = metaString(meta.title);
  const subtitle = metaString(meta.subtitle);
  const authors = metaAuthors(meta.author ?? meta.authors);
  const date = metaString(meta.date);
  const abstract = metaString(meta.abstract);
  const empty = !title && !subtitle && !authors.length && !date && !abstract;
  return (
    <header className={`qw-titleblock${empty ? ' is-empty' : ''}`} onDoubleClick={() => c.store.set({ sideTab: 'details' })}>
      <button className="qw-edit-details" onClick={() => c.store.set({ sideTab: 'details' })}>
        Edit details
      </button>
      {empty && <div className="qw-titleblock-hint">Untitled document — add a title, authors and abstract</div>}
      {title && <h1 className="qw-title">{title}</h1>}
      {subtitle && <p className="qw-subtitle">{subtitle}</p>}
      {authors.length > 0 && <p className="qw-authors">{authors.join(', ')}</p>}
      {date && <p className="qw-date">{date}</p>}
      {abstract && (
        <div className="qw-abstract">
          <div className="qw-abstract-head">Abstract</div>
          {abstract.split(/\n\s*\n/).map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
      )}
    </header>
  );
}

/** Live reference list at the end of the page (not editable). */
export function ReferencesSection() {
  const html = useAppState((s) => s.bibliographyHtml);
  if (!html) return null;
  return (
    <section className="qw-references" contentEditable={false} aria-label="References">
      <h2>References</h2>
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </section>
  );
}
