import { useEffect, useMemo, useState } from 'react';
import { useAppState, useController } from './context';
import { metaAuthors, metaString } from './Page';

interface Fields {
  title: string;
  subtitle: string;
  authors: string;
  date: string;
  abstract: string;
  format: string;
  bibliography: string;
}

function formatOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && !Array.isArray(v)) return Object.keys(v).join(', ');
  if (Array.isArray(v)) return v.join(', ');
  return '';
}

function fieldsFrom(meta: Record<string, unknown>): Fields {
  return {
    title: metaString(meta.title),
    subtitle: metaString(meta.subtitle),
    authors: metaAuthors(meta.author).join('\n'),
    date: metaString(meta.date),
    abstract: metaString(meta.abstract),
    format: formatOf(meta.format),
    bibliography: Array.isArray(meta.bibliography) ? meta.bibliography.join(', ') : metaString(meta.bibliography),
  };
}

/** Edit the YAML front matter (saved via PATCH /api/doc/frontmatter). */
export function FrontMatterForm() {
  const c = useController();
  const meta = useAppState((s) => s.payload?.meta);
  const initial = useMemo(() => fieldsFrom(meta ?? {}), [meta]);
  const [f, setF] = useState<Fields>(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => setF(initial), [initial]);
  if (!meta) return null;

  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setF({ ...f, [k]: e.target.value });

  const save = async () => {
    const setv: Record<string, unknown> = {};
    const unset: string[] = [];
    const str = (key: string, field: keyof Fields) => {
      if (f[field] === initial[field]) return;
      const v = f[field].trim();
      if (v) setv[key] = v;
      else if (key in meta) unset.push(key);
    };
    str('title', 'title');
    str('subtitle', 'subtitle');
    str('date', 'date');
    str('abstract', 'abstract');
    if (f.authors !== initial.authors) {
      const list = f.authors.split('\n').map((s) => s.trim()).filter(Boolean);
      // Keep structured author entries (affiliations etc.) for names that remain.
      const orig = meta.author == null ? [] : Array.isArray(meta.author) ? meta.author : [meta.author];
      const structured = orig.some((o) => o && typeof o === 'object');
      const authors = list.map((name) => orig.find((o) => metaString(o) === name) ?? (structured ? { name } : name));
      if (authors.length) setv.author = authors.length === 1 && !structured ? authors[0] : authors;
      else if ('author' in meta) unset.push('author');
    }
    if (f.format !== initial.format) {
      if (f.format) setv.format = f.format;
      else if ('format' in meta) unset.push('format');
    }
    if (f.bibliography !== initial.bibliography) {
      const list = f.bibliography.split(',').map((s) => s.trim()).filter(Boolean);
      if (list.length) setv.bibliography = list.length === 1 ? list[0] : list;
      else if ('bibliography' in meta) unset.push('bibliography');
    }
    if (!Object.keys(setv).length && !unset.length) return;
    setBusy(true);
    setErr('');
    try {
      await c.saveFrontMatter(setv, unset);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const changed = JSON.stringify(f) !== JSON.stringify(initial);
  const complexFormat = !!meta.format && typeof meta.format === 'object';
  return (
    <form
      className="qw-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label>
        Title
        <input className="qw-input" value={f.title} onChange={set('title')} />
      </label>
      <label>
        Subtitle
        <input className="qw-input" value={f.subtitle} onChange={set('subtitle')} />
      </label>
      <label>
        Authors <span className="qw-muted">(one per line)</span>
        <textarea className="qw-input" rows={3} value={f.authors} onChange={set('authors')} />
      </label>
      <label>
        Date
        <input className="qw-input" value={f.date} onChange={set('date')} placeholder="e.g. 2026-11-13 or today" />
      </label>
      <label>
        Abstract
        <textarea className="qw-input" rows={6} value={f.abstract} onChange={set('abstract')} />
      </label>
      <label>
        Output format
        <select className="qw-input" value={['html', 'pdf', 'docx', ''].includes(f.format) ? f.format : '__keep'}
          onChange={(e) => setF({ ...f, format: e.target.value === '__keep' ? initial.format : e.target.value })}
        >
          {!['html', 'pdf', 'docx', ''].includes(f.format) && <option value="__keep">{f.format}</option>}
          <option value="">(default)</option>
          <option value="html">HTML</option>
          <option value="pdf">PDF</option>
          <option value="docx">Word</option>
        </select>
        {complexFormat && <span className="qw-muted qw-small">Format has options in the YAML; choosing here replaces them.</span>}
      </label>
      <label>
        Bibliography <span className="qw-muted">(comma separated)</span>
        <input className="qw-input" value={f.bibliography} onChange={set('bibliography')} placeholder="refs.bib" />
      </label>
      {err && <p className="qw-error-text">{err}</p>}
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" type="submit" disabled={!changed || busy}>
          {busy ? 'Saving…' : 'Save details'}
        </button>
        <button className="qw-btn" type="button" disabled={!changed || busy} onClick={() => setF(initial)}>
          Revert
        </button>
      </div>
    </form>
  );
}
