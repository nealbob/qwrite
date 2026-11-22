/**
 * File > Template…: which qwrite template the document uses, the templates available (the project's
 * `_extensions/` and the ones bundled with qwrite), "Use template" and "Regenerate". The spec itself
 * (`_extensions/<name>/qwrite-template.yml`) is edited in a text editor ("Show spec in folder").
 *
 * Also `useTemplateSpecs()`: the specs of the templates the document's formats use, for the page preview.
 * The dialog mounts itself (openTemplateDialog), so nothing else has to render it.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import type { TemplateResponse, TemplateSpec } from '@qwrite/core/types';
import { api } from '../api';
import type { DocController } from '../editor/controller';
import { ControllerContext, useAppState, useController } from './context';
import { Modal } from './Dialogs';

// --- shared template status (one fetch for the preview and the dialog) -------------------------

let status: TemplateResponse | null = null;
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;
let queued: Promise<void> | null = null;

function emit() {
  for (const l of listeners) l();
}

/** Ask the server again (after the format changed, a template was used or regenerated, window focus). */
export function refreshTemplates(): Promise<void> {
  // A request already on its way may predate the change that prompted this call (e.g. the format
  // PATCH of "Use template"): run once more after it rather than sharing its stale answer.
  if (inflight) return (queued ??= inflight.then(() => ((queued = null), refreshTemplates())));
  inflight = api
    .template()
    .then(
      (r) => {
        status = r;
      },
      () => {
        status = null;
      },
    )
    .finally(() => {
      inflight = null;
      emit();
    });
  return inflight;
}

function useTemplateStatus(): TemplateResponse | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
  );
}

/** The `format:` keys as a change key. */
function formatKey(meta: Record<string, unknown> | undefined): string {
  const f = meta?.format;
  if (typeof f === 'string') return f;
  if (Array.isArray(f)) return JSON.stringify(f.map((e) => (e && typeof e === 'object' ? Object.keys(e) : e)));
  return f && typeof f === 'object' ? Object.keys(f).join(',') : '';
}

/**
 * Specs of the templates the document's formats use (`<name>-docx` etc.), by template name, for
 * `derivePageStyle`. Read again when the document or its `format:` changes and on window focus (the
 * spec may have been edited in another program).
 */
export function useTemplateSpecs(path: string, meta: Record<string, unknown> | undefined): Record<string, TemplateSpec> | null {
  const key = formatKey(meta);
  const uses = /-(docx|typst|html|pdf)\b/.test(key);
  useEffect(() => {
    if (!path || !uses) return;
    void refreshTemplates();
    const onFocus = () => void refreshTemplates();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [path, key, uses]);
  const st = useTemplateStatus();
  return useMemo(() => (uses && st?.used.length ? Object.fromEntries(st.used.map((u) => [u.name, u.spec])) : null), [st, uses]);
}

// --- dialog -------------------------------------------------------------------------------------

function TemplateDialog({ onClose }: { onClose: () => void }) {
  const c = useController();
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const st = useTemplateStatus();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => void refreshTemplates(), [formatKey(meta)]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (label: string, fn: () => Promise<string>) => {
    setBusy(label);
    setMsg(null);
    try {
      setMsg({ text: await fn() });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(null);
      await refreshTemplates();
    }
  };

  const use = (name: string) =>
    act(name, async () => {
      await c.flush();
      const r = await api.templateUse(name);
      await c.saveFrontMatter({ format: r.format }, []);
      const files = r.generated?.written.length ? ` Generated ${r.generated.written.join(', ')}.` : '';
      return `${r.copied ? `Copied template "${name}" to ${r.dir}.` : `Using template "${name}" from ${r.dir}.`}${files} The document's format is now ${Object.keys(r.format as object).join(', ')}.`;
    });

  const regenerate = (name: string) =>
    act(`regen:${name}`, async () => {
      const { results } = await api.templateGenerate(name);
      const r = results[0];
      const warn = r?.warnings.length ? ` Warnings: ${r.warnings.join('; ')}` : '';
      return `${r?.written.length ? `Wrote ${r.written.join(', ')}.` : 'Everything was up to date.'}${warn}`;
    });

  const used = st?.used ?? [];
  const usedNames = new Set(used.map((u) => u.name));
  return (
    <Modal title="Template" onClose={onClose} wide>
      <div className="qw-form" style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
        <h4>This document</h4>
        {!st && <p className="qw-muted">Loading…</p>}
        {st && !used.length && (
          <p className="qw-muted">
            No qwrite template: the document's formats ({formatKey(meta) || 'none set'}) use Quarto's defaults
            {st.missing.length ? ` or a Quarto extension qwrite cannot regenerate (${st.missing.join(', ')})` : ''}.
          </p>
        )}
        {used.map((u) => (
          <div key={u.name} className="qw-row" style={{ alignItems: 'flex-start', gap: 12 }}>
            <div style={{ flex: 1 }}>
              <b>{u.spec.title}</b> <span className="qw-muted">({u.formats.join(', ')})</span>
              <div className="qw-small qw-muted">{u.dir}</div>
              {u.stale && <div className="qw-small">The generated files are older than qwrite-template.yml: regenerate (exports do it automatically).</div>}
              {u.errors.map((e) => (
                <div key={e} className="qw-small qw-git-err">
                  {e}
                </div>
              ))}
              {u.warnings.map((w) => (
                <div key={w} className="qw-small qw-muted">
                  {w}
                </div>
              ))}
            </div>
            <button className="qw-btn" disabled={!!busy} onClick={() => void regenerate(u.name)}>
              {busy === `regen:${u.name}` ? 'Regenerating…' : 'Regenerate'}
            </button>
            <button className="qw-btn" onClick={() => void api.templateReveal(u.name).catch((e) => setMsg({ text: String(e), error: true }))}>
              Show spec in folder
            </button>
          </div>
        ))}
        <h4>Available templates</h4>
        {st && !st.available.length && <p className="qw-muted">None found.</p>}
        <ul className="qw-picklist">
          {st?.available.map((t) => (
            <li key={`${t.source}:${t.name}`} className="qw-row" style={{ alignItems: 'flex-start', gap: 12, padding: '6px 4px' }}>
              <div style={{ flex: 1 }}>
                <b>{t.title}</b> <span className="qw-muted">{t.name}-docx / -typst / -html · {t.source === 'bundled' ? 'bundled with qwrite' : 'in this project'}</span>
                {t.description && <div className="qw-small">{t.description}</div>}
              </div>
              <button className="qw-btn qw-btn-primary" disabled={!!busy || usedNames.has(t.name)} onClick={() => void use(t.name)}>
                {busy === t.name ? 'Applying…' : usedNames.has(t.name) ? 'In use' : 'Use template'}
              </button>
            </li>
          ))}
        </ul>
        <p className="qw-small qw-muted">
          "Use template" copies a bundled template to <code>_extensions/&lt;name&gt;/</code> next to the document, generates its Word reference document,
          Typst and HTML files, and sets the document's <code>format:</code> to <code>&lt;name&gt;-docx</code> / <code>-typst</code> / <code>-html</code> (other
          front matter is kept). Commit the <code>_extensions</code> folder so <code>quarto render</code> works without qwrite. Edit the template in{' '}
          <code>qwrite-template.yml</code>.
        </p>
        {msg && <p className={msg.error ? 'qw-git-err' : 'qw-small'}>{msg.text}</p>}
      </div>
    </Modal>
  );
}

let open = false;

/** Show the Template dialog (mounted on its own root; closes itself). */
export function openTemplateDialog(c: DocController): void {
  if (open) return;
  open = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const close = () => {
    open = false;
    root.unmount();
    host.remove();
  };
  root.render(
    <ControllerContext.Provider value={c}>
      <TemplateDialog onClose={close} />
    </ControllerContext.Provider>,
  );
}
