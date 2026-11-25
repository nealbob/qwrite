/**
 * The document's QWrite templates, shared by the page preview and the Template tab (TemplateEditor.tsx):
 * which template the document uses and which are available (the project's `_extensions/` and the ones
 * bundled with QWrite), one fetch for all; the Template tab's unsaved spec, so the page follows the form;
 * and switching the document to a template.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { TemplateResponse, TemplateSpec } from '@qwrite/core/types';
import { api } from '../api';
import type { DocController } from '../editor/controller';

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

export function useTemplateStatus(): TemplateResponse | null {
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
  const draft = useTemplateDraft();
  return useMemo(() => {
    if (!uses || !st?.used.length) return null;
    const out = Object.fromEntries(st.used.map((u) => [u.name, u.spec]));
    // The template editor's unsaved spec, so the page follows the form as it is edited.
    if (draft && draft.name in out) out[draft.name] = draft.spec;
    return out;
  }, [st, uses, draft]);
}

// --- the template editor's unsaved spec (TemplateEditor.tsx), for the page preview ---------------

let draft: { name: string; spec: TemplateSpec } | null = null;
const draftListeners = new Set<() => void>();

/** Preview `spec` for template `name` instead of the saved one (null: the saved one again). */
export function setTemplateDraft(d: { name: string; spec: TemplateSpec } | null): void {
  if (d === draft) return;
  draft = d;
  for (const l of draftListeners) l();
}

function useTemplateDraft() {
  return useSyncExternalStore(
    (l) => {
      draftListeners.add(l);
      return () => draftListeners.delete(l);
    },
    () => draft,
  );
}

// --- switching the document's template (the Template tab) ------------------------------------------

const formatNames = (f: unknown) => (typeof f === 'string' ? f : Array.isArray(f) ? f.map((e) => (typeof e === 'string' ? e : Object.keys(e ?? {})[0])).join(', ') : Object.keys((f as object) ?? {}).join(', '));

/** Make the document use template `name` (installing and generating it); returns a note for the user. */
export async function applyTemplateToDocument(c: DocController, name: string): Promise<string> {
  await c.flush();
  const r = await api.templateUse(name);
  await c.saveFrontMatter({ format: r.format }, []);
  await refreshTemplates();
  const files = r.generated?.written.length ? ` Generated ${r.generated.written.join(', ')}.` : '';
  return `${r.copied ? `Copied template "${name}" to ${r.dir}.` : `Using template "${name}" from ${r.dir}.`}${files} The document's format is now ${formatNames(r.format)}.`;
}

