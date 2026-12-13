import { useEffect, useMemo, useState } from 'react';
import { useAppState, useController } from './context';
import { metaAuthors, metaString } from './Page';
import {
  addedValue,
  analyzeFrontMatter,
  editedValue,
  fieldText,
  newKeyError,
  rawYaml,
  summarize,
  yamlError,
  yamlInner,
  type FmField,
} from '../page/frontmatter';

interface Fields {
  title: string;
  subtitle: string;
  authors: string;
  date: string;
  abstract: string;
  purpose: string;
  links: string;
  format: string;
  bibliography: string;
}

/** Keys with their own controls at the top of the form (when their YAML is not read-only). */
const KNOWN: Record<string, keyof Fields> = {
  title: 'title',
  subtitle: 'subtitle',
  author: 'authors',
  date: 'date',
  abstract: 'abstract',
  format: 'format',
  bibliography: 'bibliography',
};

function formatOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && !Array.isArray(v)) return Object.keys(v).join(', ');
  if (Array.isArray(v)) return v.join(', ');
  return '';
}

function fieldsFrom(meta: Record<string, unknown>): Fields {
  const q = meta.qwrite && typeof meta.qwrite === 'object' && !Array.isArray(meta.qwrite) ? (meta.qwrite as Record<string, unknown>) : null;
  const rawLinks = q?.links;
  const links = Array.isArray(rawLinks)
    ? rawLinks.filter((x): x is string => typeof x === 'string').join('\n')
    : typeof rawLinks === 'string'
      ? rawLinks
      : '';
  const purpose = (typeof q?.purpose === 'string' ? q.purpose : '') || (typeof q?.about === 'string' ? q.about : '');
  return {
    title: metaString(meta.title),
    subtitle: metaString(meta.subtitle),
    authors: metaAuthors(meta.author).join('\n'),
    date: metaString(meta.date),
    abstract: metaString(meta.abstract),
    purpose,
    links,
    format: formatOf(meta.format),
    bibliography: Array.isArray(meta.bibliography) ? meta.bibliography.join(', ') : metaString(meta.bibliography),
  };
}

type Generic = Record<string, string | boolean>;

interface Added {
  key: string;
  value: string;
}

/** What undoes one save: the earlier values of the keys it changed, and the keys it added. */
interface UndoStep {
  set: Record<string, unknown>;
  unset: string[];
}

/**
 * Edit the YAML front matter (saved via PATCH /api/doc/frontmatter): only the fields changed are sent. A field
 * saves itself when you press Enter or leave it (a checkbox, list or remove button at once); Undo takes back the
 * saves one at a time.
 */
export function FrontMatterForm() {
  const c = useController();
  const meta = useAppState((s) => s.payload?.meta);
  const yamlSrc = useAppState((s) => {
    const b = s.payload?.blocks[0];
    return b?.kind === 'yaml' ? b.source : '';
  });
  const all = useMemo(() => analyzeFrontMatter(yamlInner(yamlSrc) ?? ''), [yamlSrc]);
  const readOnly = useMemo(() => new Set(all.filter((x) => x.kind === 'special').map((x) => x.key)), [all]);
  const tailored = (k: string) => k in KNOWN && !readOnly.has(k);
  const qwriteOnlyBg = useMemo(() => {
    const q = meta?.qwrite;
    if (!q || typeof q !== 'object' || Array.isArray(q)) return false;
    const keys = Object.keys(q as Record<string, unknown>);
    return keys.length > 0 && keys.every((k) => k === 'purpose' || k === 'about' || k === 'links');
  }, [meta]);
  const generic = useMemo(
    () => all.filter((x) => (!(x.key in KNOWN) || x.kind === 'special') && !(x.key === 'qwrite' && qwriteOnlyBg)),
    [all, qwriteOnlyBg],
  );
  const initial = useMemo(() => fieldsFrom(meta ?? {}), [meta]);
  const initialG = useMemo(() => Object.fromEntries(generic.filter((x) => x.kind !== 'special').map((x) => [x.key, fieldText(x)])) as Generic, [generic]);
  const [f, setF] = useState<Fields>(initial);
  const [g, setG] = useState<Generic>(initialG);
  const [removed, setRemoved] = useState<string[]>([]);
  const [added, setAdded] = useState<Added[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const [undo, setUndo] = useState<UndoStep[]>([]);
  const [saved, setSaved] = useState(false);
  // A save asked for by a change that has not been drawn yet (a checkbox, a remove): it runs after the render.
  const [saveReq, setSaveReq] = useState(0);
  const requestSave = () => setSaveReq((n) => n + 1);
  const path = useAppState((s) => s.payload?.path ?? '');
  useEffect(() => setUndo([]), [path]);
  const reset = () => {
    setF(initial);
    setG(initialG);
    setRemoved([]);
    setAdded([]);
    setFieldErr({});
  };
  useEffect(reset, [initial, initialG]);
  useEffect(() => {
    if (saveReq) void save();
  }, [saveReq]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 1500);
    return () => clearTimeout(t);
  }, [saved]);
  if (!meta) return null;

  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setF({ ...f, [k]: e.target.value });
  const setGen = (k: string, v: string | boolean) => {
    setG({ ...g, [k]: v });
    if (fieldErr[k]) setFieldErr({ ...fieldErr, [k]: '' });
  };

  const save = async () => {
    const setv: Record<string, unknown> = {};
    const unset: string[] = [];
    const errs: Record<string, string> = {};
    const str = (key: string, field: keyof Fields) => {
      if (!tailored(key) || f[field] === initial[field]) return;
      const v = f[field].trim();
      if (v) setv[key] = v;
      else if (key in meta) unset.push(key);
    };
    str('title', 'title');
    str('subtitle', 'subtitle');
    str('date', 'date');
    str('abstract', 'abstract');
    if (tailored('author') && f.authors !== initial.authors) {
      const list = f.authors.split('\n').map((s) => s.trim()).filter(Boolean);
      // Keep structured author entries (affiliations etc.) for names that remain.
      const orig = meta.author == null ? [] : Array.isArray(meta.author) ? meta.author : [meta.author];
      const structured = orig.some((o) => o && typeof o === 'object');
      const authors = list.map((name) => orig.find((o) => metaString(o) === name) ?? (structured ? { name } : name));
      if (authors.length) setv.author = authors.length === 1 && !structured ? authors[0] : authors;
      else if ('author' in meta) unset.push('author');
    }
    if (tailored('format') && f.format !== initial.format) {
      if (f.format) setv.format = f.format;
      else if ('format' in meta) unset.push('format');
    }
    if (tailored('bibliography') && f.bibliography !== initial.bibliography) {
      const list = f.bibliography.split(',').map((s) => s.trim()).filter(Boolean);
      if (list.length) setv.bibliography = list.length === 1 ? list[0] : list;
      else if ('bibliography' in meta) unset.push('bibliography');
    }
    // Document purpose & linked reference material for AI assistants (stored under `qwrite:`).
    if (f.purpose !== initial.purpose || f.links !== initial.links) {
      const prevQ = meta.qwrite && typeof meta.qwrite === 'object' && !Array.isArray(meta.qwrite) ? { ...(meta.qwrite as Record<string, unknown>) } : {};
      const purposeVal = f.purpose.trim();
      const linkList = f.links
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      delete prevQ.about;
      if (purposeVal) prevQ.purpose = purposeVal;
      else delete prevQ.purpose;
      if (linkList.length) prevQ.links = linkList;
      else delete prevQ.links;
      if (Object.keys(prevQ).length) setv.qwrite = prevQ;
      else if ('qwrite' in meta) unset.push('qwrite');
    }
    // Other fields: only those edited, as typed values or (maps, lists of maps) as YAML text kept verbatim.
    for (const x of generic) {
      if (removed.includes(x.key)) {
        unset.push(x.key);
        continue;
      }
      if (x.kind === 'special' || g[x.key] === initialG[x.key]) continue;
      const e = editedValue(x, g[x.key]);
      if ('error' in e) errs[x.key] = e.error;
      else setv[x.key] = 'raw' in e ? rawYaml(e.raw) : e.set;
    }
    const taken = new Set([...all.map((x) => x.key)].filter((k) => !removed.includes(k)));
    for (const a of added) {
      const k = a.key.trim();
      const kErr = newKeyError(k, taken);
      const e = addedValue(a.value);
      if (kErr) errs[`+${k}`] = kErr;
      else if ('error' in e) errs[`+${k}`] = e.error;
      else setv[k] = 'raw' in e ? rawYaml(e.raw) : e.set;
      taken.add(k);
    }
    setFieldErr(errs);
    if (Object.keys(errs).length) {
      setErr('Some fields need fixing before saving.');
      return;
    }
    if (!Object.keys(setv).length && !unset.length) return;
    setBusy(true);
    setErr('');
    // The way back: each key's earlier value, or its removal when it is new.
    const back: UndoStep = { set: {}, unset: [] };
    for (const k of [...Object.keys(setv), ...unset]) {
      if (k in meta) back.set[k] = meta[k];
      else back.unset.push(k);
    }
    try {
      await c.saveFrontMatter(setv, unset);
      setUndo((u) => [...u.slice(-49), back]);
      setSaved(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const undoLast = async () => {
    const step = undo[undo.length - 1];
    if (!step || busy) return;
    setBusy(true);
    setErr('');
    try {
      await c.saveFrontMatter(step.set, step.unset);
      setUndo((u) => u.slice(0, -1));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const changed = JSON.stringify(f) !== JSON.stringify(initial) || JSON.stringify(g) !== JSON.stringify(initialG) || removed.length > 0 || added.length > 0;
  const complexFormat = !!meta.format && typeof meta.format === 'object';
  return (
    <form
      className="qw-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onBlur={(e) => {
        // Leaving a field saves it; moving within the "Add field" row does not (it is added with its Add button).
        const t = e.target as HTMLElement;
        if (t.closest('.qw-fm-addrow') || t.tagName === 'BUTTON') return;
        if (changed) void save();
      }}
    >
      {tailored('title') && (
        <label>
          Title
          <input className="qw-input" value={f.title} onChange={set('title')} />
        </label>
      )}
      {tailored('subtitle') && (
        <label>
          Subtitle
          <input className="qw-input" value={f.subtitle} onChange={set('subtitle')} />
        </label>
      )}
      {tailored('author') && (
        <label>
          Authors <span className="qw-muted">(one per line)</span>
          <textarea className="qw-input" rows={3} value={f.authors} onChange={set('authors')} />
        </label>
      )}
      {tailored('date') && (
        <label>
          Date
          <input className="qw-input" value={f.date} onChange={set('date')} placeholder="e.g. 2026-11-13 or today" />
        </label>
      )}
      {tailored('abstract') && (
        <label>
          Abstract
          <textarea className="qw-input" rows={6} value={f.abstract} onChange={set('abstract')} />
        </label>
      )}
      {tailored('format') && (
        <label>
          Output format
          <select className="qw-input" value={['html', 'pdf', 'docx', ''].includes(f.format) ? f.format : '__keep'}
            onChange={(e) => {
              setF({ ...f, format: e.target.value === '__keep' ? initial.format : e.target.value });
              requestSave();
            }}
          >
            {!['html', 'pdf', 'docx', ''].includes(f.format) && <option value="__keep">{f.format}</option>}
            <option value="">(default)</option>
            <option value="html">HTML</option>
            <option value="pdf">PDF</option>
            <option value="docx">Word</option>
          </select>
          {complexFormat && <span className="qw-muted qw-small">Format has options in the YAML; choosing here replaces them.</span>}
        </label>
      )}
      {tailored('bibliography') && (
        <label>
          Bibliography <span className="qw-muted">(comma separated)</span>
          <input className="qw-input" value={f.bibliography} onChange={set('bibliography')} placeholder="refs.bib" />
        </label>
      )}
      <div className="qw-fm-sep">Purpose &amp; linked material</div>
      <label>
        <span>
          Purpose {!f.purpose.trim() && <span className="qw-missing-note">(required)</span>}
        </span>
        <textarea
          className="qw-input"
          rows={3}
          required
          value={f.purpose}
          onChange={set('purpose')}
          placeholder="Why is this document being crafted, who is the audience, and what context applies? (e.g. Journal article for JQAS drawing on analysis in ../scripts/model.R)"
        />
      </label>
      <label>
        Linked files or URLs <span className="qw-muted">(one per line; code, data, notes)</span>
        <textarea
          className="qw-input qw-mono"
          rows={2}
          value={f.links}
          onChange={set('links')}
          placeholder={'../scripts/analysis.R\ndata/summary.csv'}
        />
        <span className="qw-muted qw-small">Local paths listed here can be read by assistants via <code>read_linked_file</code>.</span>
      </label>
      {generic.length > 0 && <div className="qw-fm-sep">Other fields</div>}
      {generic.map((x) => (
        <GenericField
          key={x.key}
          field={x}
          value={g[x.key]}
          onChange={(v) => {
            setGen(x.key, v);
            if (typeof v === 'boolean') requestSave();
          }}
          removed={removed.includes(x.key)}
          onRemove={(r) => {
            setRemoved(r ? [...removed, x.key] : removed.filter((k) => k !== x.key));
            requestSave();
          }}
          error={fieldErr[x.key]}
        />
      ))}
      {added.map((a, i) => (
        <div key={i} className="qw-fm-added">
          <div className="qw-fm-head">
            <span className="qw-fm-key">{a.key.trim() || 'new field'}</span>
            <span className="qw-muted qw-small">new</span>
            <button type="button" className="qw-fm-remove" title="Don't add this field" aria-label="Don't add this field" onClick={() => setAdded(added.filter((_, j) => j !== i))}>
              ×
            </button>
          </div>
          <textarea className="qw-input qw-mono" rows={Math.min(6, a.value.split('\n').length)} value={a.value}
            onChange={(e) => setAdded(added.map((b, j) => (j === i ? { ...b, value: e.target.value } : b)))}
          />
          {fieldErr[`+${a.key.trim()}`] && <p className="qw-error-text">{fieldErr[`+${a.key.trim()}`]}</p>}
        </div>
      ))}
      <AddField taken={new Set([...all.map((x) => x.key), ...added.map((a) => a.key.trim())].filter((k) => !removed.includes(k)))} onAdd={(a) => {
          setAdded([...added, a]);
          requestSave();
        }} />
      {err && <p className="qw-error-text">{err}</p>}
      <div className="qw-row qw-fm-status">
        <button className="qw-btn" type="button" disabled={!undo.length || busy} onClick={() => void undoLast()} title="Take back the last change to the details">
          Undo
        </button>
        <span className="qw-muted qw-small" aria-live="polite">
          {busy ? 'Saving…' : saved ? 'Saved' : 'Changes save when you press Enter or leave a field.'}
        </span>
      </div>
    </form>
  );
}

/** One front-matter key not covered by the controls above, edited by the kind of its value. */
function GenericField(props: {
  field: FmField;
  value: string | boolean | undefined;
  onChange: (v: string | boolean) => void;
  removed: boolean;
  onRemove: (removed: boolean) => void;
  error?: string;
}) {
  const { field: x, value, onChange, removed, onRemove, error } = props;
  const text = typeof value === 'string' ? value : '';
  const head = (
    <div className="qw-fm-head">
      <span className="qw-fm-key">{x.key}</span>
      {x.kind === 'list' && <span className="qw-muted qw-small">(one per line)</span>}
      {removed ? (
        <button type="button" className="qw-link-btn qw-small" onClick={() => onRemove(false)}>
          Undo remove
        </button>
      ) : (
        <button type="button" className="qw-fm-remove" title={`Remove ${x.key}`} aria-label={`Remove ${x.key}`} onClick={() => onRemove(true)}>
          ×
        </button>
      )}
    </div>
  );
  if (removed) {
    return (
      <div className="qw-fm-generic is-removed">
        {head}
        <span className="qw-muted qw-small">Removing…</span>
      </div>
    );
  }
  let control: React.ReactNode;
  switch (x.kind) {
    case 'special':
      control = (
        <>
          <pre className="qw-fm-readonly">{x.snippet}</pre>
          <span className="qw-muted qw-small">Uses YAML tags or anchors: edit it in the source view.</span>
        </>
      );
      break;
    case 'boolean':
      control = (
        <label className="qw-fm-check">
          <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} /> {value === true ? 'true' : 'false'}
        </label>
      );
      break;
    case 'number':
      control = <input className="qw-input" type="number" step="any" value={text} onChange={(e) => onChange(e.target.value)} aria-label={x.key} />;
      break;
    case 'string':
      control = <input className="qw-input" value={text} onChange={(e) => onChange(e.target.value)} aria-label={x.key} />;
      break;
    case 'text':
    case 'list':
      control = <textarea className="qw-input" rows={Math.min(8, Math.max(2, text.split('\n').length))} value={text} onChange={(e) => onChange(e.target.value)} aria-label={x.key} />;
      break;
    case 'yaml': {
      const yErr = yamlError(text);
      control = (
        <details className="qw-fm-yaml" open={!!error || undefined}>
          <summary>{summarize(x.value)}</summary>
          <textarea
            className="qw-input qw-mono"
            rows={Math.min(14, Math.max(3, text.split('\n').length + 1))}
            spellCheck={false}
            value={text}
            onChange={(e) => onChange(e.target.value)}
            aria-label={`${x.key} (YAML)`}
          />
          {yErr && <p className="qw-error-text">Not valid YAML: {yErr}</p>}
        </details>
      );
      break;
    }
  }
  return (
    <div className={`qw-fm-generic qw-fm-${x.kind}`}>
      {head}
      {control}
      {error && <p className="qw-error-text">{error}</p>}
    </div>
  );
}

/** "Add field": a name and a value (YAML for lists, maps, numbers and true/false; else plain text). */
function AddField({ taken, onAdd }: { taken: Set<string>; onAdd: (a: Added) => void }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [err, setErr] = useState('');
  if (!open) {
    return (
      <button type="button" className="qw-link-btn qw-fm-add" onClick={() => setOpen(true)}>
        + Add field
      </button>
    );
  }
  const add = () => {
    const v = addedValue(value);
    const e = newKeyError(key, taken) ?? ('error' in v ? v.error : null);
    if (e) {
      setErr(e);
      return;
    }
    onAdd({ key: key.trim(), value });
    setKey('');
    setValue('');
    setErr('');
    setOpen(false);
  };
  return (
    <div className="qw-fm-addrow">
      <input className="qw-input qw-mono" placeholder="name, e.g. lang" value={key} onChange={(e) => setKey(e.target.value)} aria-label="New field name" autoFocus
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
        }}
      />
      <textarea className="qw-input" rows={2} placeholder="value, e.g. en-GB, true or [a, b] (Enter adds it)" value={value} onChange={(e) => setValue(e.target.value)} aria-label="New field value"
        onKeyDown={(e) => {
          // Enter adds the field (Shift+Enter: a new line, for a list or a map).
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            add();
          }
        }}
      />
      {err && <p className="qw-error-text">{err}</p>}
      <div className="qw-row">
        <button type="button" className="qw-btn" onClick={add}>
          Add
        </button>
        <button type="button" className="qw-btn" onClick={() => { setOpen(false); setErr(''); }}>
          Cancel
        </button>
      </div>
    </div>
  );
}
