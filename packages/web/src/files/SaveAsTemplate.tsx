/**
 * File > Save as template…: the open document becomes a new template in My templates (`~/.qwrite/templates`),
 * offered by File > New from template in any folder. A snapshot: no existing document changes. The look is
 * the document's template with the Template tab's unsaved changes, the document's own page and font
 * settings and its cover settings; the starting document is its text (or only its headings). Server:
 * `POST /api/template/save-as` (server/src/saveTemplate.ts).
 */
import { useState } from 'react';
import { api } from '../api';
import { Store, useStore } from '../state/store';
import { Modal } from '../ui/Dialogs';
import { useController } from '../ui/context';
import { unsavedTemplateDraft } from '../ui/TemplateEditor';
import { refreshTemplates, useTemplateStatus } from '../ui/templateStatus';

const ui = new Store<{ open: boolean }>({ open: false });
export const openSaveAsTemplate = () => ui.set({ open: true });
const close = () => ui.set({ open: false });

/** "Annual Report (blue)" → "annual-report-blue". */
export function slugOf(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function Dialog() {
  const c = useController();
  const st = useTemplateStatus();
  const used = st?.used[0];
  const [title, setTitle] = useState(used ? `${used.spec.title} (mine)` : 'My template');
  const [name, setName] = useState<string | null>(null);
  const [description, setDescription] = useState(used?.spec.description ?? '');
  const [keepText, setKeepText] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [exists, setExists] = useState(false);
  const slug = name ?? slugOf(title);
  const ok = /^[a-z0-9][a-z0-9_-]*$/i.test(slug);
  const draft = unsavedTemplateDraft(used?.name ?? null);

  const save = async (replace = false) => {
    setBusy(true);
    setErr('');
    try {
      await c.flush().catch(() => {});
      const r = await api.templateSaveAs({ name: slug, title: title.trim() || slug, description: description.trim(), keepText, spec: draft, replace });
      close();
      void refreshTemplates();
      const extra = r.warnings.length ? ` (${r.warnings.join('; ')})` : '';
      c.toast(`Saved “${title.trim() || slug}” to My templates: File > New from template offers it in any folder.${extra}`);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (/already has/.test(m)) setExists(true);
      else setErr(m);
      setBusy(false);
    }
  };

  return (
    <Modal title="Save as template" onClose={close}>
      <form
        className="qw-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok && !busy) void save();
        }}
      >
        <p className="qw-small qw-muted">
          A new template in <strong>My templates</strong>, made from this document: its look{used ? ` (from “${used.spec.title}”` : ''}
          {used ? `${draft ? ', with your unsaved changes in the Template tab' : ''})` : ''} with its own page, font and cover settings, and its text as the starting
          point for new documents. Documents you have already written do not change.
        </p>
        <label>
          Title
          <input className="qw-input" value={title} onChange={(e) => (setTitle(e.target.value), setExists(false))} autoFocus />
        </label>
        <label>
          Name <span className="qw-muted">(folder and formats: {ok ? slug : 'name'}-docx …)</span>
          <input className="qw-input" value={slug} onChange={(e) => (setName(e.target.value), setExists(false))} />
        </label>
        {!ok && <div className="qw-error-text">Use letters, digits, - and _ only.</div>}
        <label>
          Description <span className="qw-muted">(shown on its card)</span>
          <textarea className="qw-input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <fieldset className="qw-te-radio">
          <legend className="qw-small">Starting document</legend>
          <label className="qw-te-check qw-small">
            <input type="radio" checked={keepText} onChange={() => setKeepText(true)} /> This document&apos;s text as it is
          </label>
          <label className="qw-te-check qw-small">
            <input type="radio" checked={!keepText} onChange={() => setKeepText(false)} /> Only its headings (and cover, contents and references), with the text cleared
          </label>
        </fieldset>
        {exists && <div className="qw-missing-note">My templates already has “{slug}”. Replace it? Documents made from it do not change.</div>}
        {err && <div className="qw-error-text" style={{ whiteSpace: 'pre-wrap' }}>{err}</div>}
        <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="qw-btn" onClick={close}>
            Cancel
          </button>
          {exists ? (
            <button type="button" className="qw-btn qw-btn-primary" disabled={busy} onClick={() => void save(true)}>
              Replace
            </button>
          ) : (
            <button type="submit" className="qw-btn qw-btn-primary" disabled={busy || !ok}>
              {busy ? 'Saving…' : 'Save template'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

export function SaveAsTemplateDialog() {
  const open = useStore(ui, (s) => s.open);
  return open ? <Dialog /> : null;
}
