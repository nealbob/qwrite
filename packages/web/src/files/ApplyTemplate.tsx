/**
 * File > Apply template…: give the open document another template's styles, and if asked its cover, title block,
 * imprint and contents, or its whole text. The document's YAML is kept; the old text is saved beside the document
 * first. Server: `POST /api/template/apply` (server/src/applyTemplate.ts).
 */
import { useState } from 'react';
import { frontParts } from '@qwrite/core';
import type { ApplyTemplateMode, TemplateInfo, TemplatePart } from '@qwrite/core/types';
import { api } from '../api';
import { Store, useStore } from '../state/store';
import { Modal } from '../ui/Dialogs';
import { isDeck } from '../page/style';
import { useAppState, useController } from '../ui/context';
import { stylesReplaced } from '../ui/TemplateEditor';
import { CardPage, TemplateSource, useTemplates } from './TemplateGallery';

const ui = new Store<{ open: boolean }>({ open: false });
export const openApplyTemplate = () => ui.set({ open: true });
const close = () => ui.set({ open: false });

const NAMES: Record<TemplatePart, string> = { cover: 'cover page', 'title-block': 'title block', imprint: 'imprint page', contents: 'table of contents' };

export function listParts(parts: TemplatePart[]): string {
  const n = parts.map((p) => NAMES[p]);
  return n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}` : (n[0] ?? '');
}

function Dialog() {
  const c = useController();
  const { templates: all, error } = useTemplates();
  // A document only takes document templates, a deck only slide ones.
  const deck = useAppState((s) => isDeck(s.payload?.meta as Record<string, unknown> | undefined));
  const templates = all?.filter((x) => (x.kind === 'slides') === deck);
  const text = useAppState((s) => s.payload?.text ?? '');
  const has = frontParts(text);
  const [t, setT] = useState<TemplateInfo | null>(null);
  const [mode, setMode] = useState<ApplyTemplateMode>('styles');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const apply = async () => {
    if (!t) return;
    setBusy(true);
    setErr('');
    try {
      const r = await c.applyRemote(() => api.templateApply(t.name, mode));
      await stylesReplaced();
      close();
      c.toast(`Applied “${r.title}”.${r.backup ? ` Your earlier text is in ${r.backup.split(/[\\/]/).pop()}.` : ''}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const option = (m: ApplyTemplateMode, label: string, note: string) => (
    <label className="qw-at-option">
      <input type="radio" name="qw-at-mode" checked={mode === m} onChange={() => setMode(m)} />
      <span>
        {label}
        <span className="qw-small qw-muted">{note}</span>
      </span>
    </label>
  );

  return (
    <Modal title={t ? `Apply “${t.title}”` : 'Apply template'} onClose={close} wide>
      {!t && (
        <>
          {error && <p className="qw-error-text">{error}</p>}
          {!templates && !error && <p className="qw-muted qw-small">Loading templates…</p>}
          <ul className="qw-tg-grid" aria-label="Templates">
            {templates?.map((x) => (
              <li key={`${x.source}:${x.name}`}>
                <button className="qw-tg-card" title={x.description} onClick={() => (setT(x), setMode('styles'))}>
                  <CardPage t={x} />
                  <span className="qw-tg-name">{x.title}</span>
                  <TemplateSource t={x} />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {t && (
        <>
          <div className="qw-at-options">
            {option('styles', 'Styles only', 'Fonts, sizes, colours, page and cover design. Your text does not change; changes you made in the Styles panel are replaced.')}
            {!!t.parts?.length &&
              option('front', `Styles and ${listParts(t.parts)}`, has.length ? `Replaces this document's ${listParts(has)}. The rest of your text does not change.` : 'Added at the start of this document. Your text does not change.')}
            {t.starter && option('all', 'Everything', "Replaces this document's whole text with the template's.")}
          </div>
          {mode !== 'styles' && <p className="qw-small">The YAML keeps its values; fields the template needs are added. Your text as it is now is first saved beside the document.</p>}
          {err && <div className="qw-error-text">{err}</div>}
          <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
            <button className="qw-btn" onClick={() => setT(null)} disabled={busy}>
              Back
            </button>
            <button className="qw-btn qw-btn-primary" onClick={() => void apply()} disabled={busy}>
              {busy ? 'Applying…' : 'Apply'}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

export function ApplyTemplateDialog() {
  const open = useStore(ui, (s) => s.open);
  return open ? <Dialog /> : null;
}
