/**
 * The proof pane (docs/TEMPLATES_PLAN.md, phase 5): the real output, read-only, in a column beside the page.
 * The page view is close and fast to edit in; the proof is exact, because it is the export: the Typst PDF,
 * the Word file as Microsoft Word (or LibreOffice) lays it out, or the HTML page. A deck's outputs are its
 * Reveal.js slides, the PowerPoint file (as PowerPoint or LibreOffice lays it out) and the slides printed to PDF
 * (docs/SLIDES_PLAN.md). Server: server/src/proof.ts.
 *
 * It refreshes on demand, and (Auto) a few seconds after edits settle; it says when it is out of date. This is
 * the one place to choose an output: the page view is always a sheet laid out as the first paged format
 * (page/style.ts pageTarget), with page breaks on or off.
 */
import { RefreshCw, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { api, type ProofResult } from '../api';
import { useAppState, useController } from '../ui/context';
import { Store, useStore } from '../state/store';
import { defaultTarget, isDeck } from '../page/style';

export type ProofFormat = 'pdf' | 'docx' | 'html' | 'pptx';

interface ProofState {
  open: boolean;
  /** Null: the page view's format (the document's first). */
  format: ProofFormat | null;
  auto: boolean;
  width: number;
  busy: boolean;
  result: ProofResult | null;
  /** The document version the shown proof was made from. */
  version: string | null;
  /** A refresh was asked for while one was running. */
  again: boolean;
}

const KEY = 'qwrite.proof';
function saved(): Partial<ProofState> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
}
export const proofUi = new Store<ProofState>({ open: false, format: null, auto: true, width: 560, busy: false, result: null, version: null, again: false, ...saved() });
function persist() {
  const { open, format, auto, width } = proofUi.get();
  try {
    localStorage.setItem(KEY, JSON.stringify({ open, format, auto, width }));
  } catch {
    /* private mode */
  }
}
export function toggleProof(open = !proofUi.get().open) {
  proofUi.set({ open });
  persist();
}

const LABEL: Record<ProofFormat, string> = { pdf: 'PDF', docx: 'Word', html: 'HTML', pptx: 'PowerPoint' };
const DECK_LABEL: Record<ProofFormat, string> = { ...LABEL, html: 'Slides' };
const DOC_FORMATS: ProofFormat[] = ['pdf', 'docx', 'html'];
const DECK_FORMATS: ProofFormat[] = ['html', 'pptx', 'pdf'];

/** Render the proof now (after saving pending edits); a request during a render runs once it ends. */
async function refresh(c: ReturnType<typeof useController>, format: ProofFormat) {
  if (proofUi.get().busy) {
    proofUi.set({ again: true });
    return;
  }
  proofUi.set({ busy: true, again: false });
  try {
    await c.flush().catch(() => {});
    const version = c.store.get().payload?.version ?? null;
    const result = await api.proof(format);
    proofUi.set({ result, version: result.ok ? version : proofUi.get().version });
  } catch (e) {
    proofUi.set({ result: { ok: false, format, log: '', error: e instanceof Error ? e.message : String(e), ms: 0 } });
  } finally {
    proofUi.set({ busy: false });
    if (proofUi.get().again) void refresh(c, (proofUi.get().format ?? format) as ProofFormat);
  }
}

function Resize() {
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    const x0 = e.clientX;
    const w0 = proofUi.get().width;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('is-pane-resizing');
    const move = (ev: PointerEvent) => proofUi.set({ width: Math.max(280, Math.min(window.innerWidth * 0.7, w0 + (x0 - ev.clientX))) });
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      document.body.classList.remove('is-pane-resizing');
      persist();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
  };
  return <div className="qw-proof-resize" role="separator" aria-orientation="vertical" aria-label="Resize the proof" onPointerDown={start} />;
}

export function ProofPane() {
  const c = useController();
  const s = useStore(proofUi, (x) => x);
  const path = useAppState((x) => x.payload?.path ?? '');
  const meta = useAppState((x) => x.payload?.meta) as Record<string, unknown> | undefined;
  const version = useAppState((x) => x.payload?.version ?? null);
  const deck = isDeck(meta);
  const formats = deck ? DECK_FORMATS : DOC_FORMATS;
  const labels = deck ? DECK_LABEL : LABEL;
  // A choice that this kind of document does not offer (Word for a deck, PowerPoint for a document) falls back.
  const format: ProofFormat = s.format && formats.includes(s.format) ? s.format : deck ? 'html' : (defaultTarget(meta) as ProofFormat);
  const saveState = useAppState((x) => x.saveState);
  // Edits not saved yet count too: the proof is made from the saved text.
  const stale = !!s.result?.ok && s.version !== null && (version !== s.version || saveState === 'unsaved' || saveState === 'saving');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // First open, and a new document: a proof at once.
  useEffect(() => {
    if (s.open && path && !s.busy) {
      proofUi.set({ result: null, version: null });
      void refresh(c, format);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.open, path]);
  // Auto: a few seconds after the edits settle.
  useEffect(() => {
    if (!s.open || !s.auto || !version || version === s.version || s.busy) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void refresh(c, format), 3500);
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, s.open, s.auto, s.version, s.busy]);

  if (!s.open || !path) return null;
  const pick = (f: ProofFormat) => {
    proofUi.set({ format: f, result: null, version: null });
    persist();
    void refresh(c, f);
  };
  const r = s.result;
  const src = r?.ok && r.name ? `/api/proof/file?name=${encodeURIComponent(r.name)}${r.name.endsWith('.pdf') ? '#view=FitH&navpanes=0' : ''}` : null;
  return (
    <aside className="qw-proof" style={{ width: s.width }} aria-label="Proof: the exported output">
      <Resize />
      <div className="qw-proof-head">
        <div className="qw-proof-formats" role="radiogroup" aria-label="Output">
          {formats.map((f) => (
            <button key={f} role="radio" aria-checked={f === format} className={f === format ? 'is-active' : ''} onClick={() => f !== format && pick(f)}>
              {labels[f]}
            </button>
          ))}
        </div>
        <button className="qw-btn qw-btn-sm" disabled={s.busy} onClick={() => void refresh(c, format)} title="Render the proof again">
          <RefreshCw size={13} aria-hidden className={s.busy ? 'qw-spin' : undefined} /> {s.busy ? 'Rendering…' : 'Refresh'}
        </button>
        <label className="qw-proof-auto qw-small" title="Render again a few seconds after you stop editing">
          <input type="checkbox" checked={s.auto} onChange={(e) => (proofUi.set({ auto: e.target.checked }), persist())} /> Auto
        </label>
        <button className="qw-icon-btn" onClick={() => toggleProof(false)} aria-label="Close the proof" title="Close the proof">
          <X size={16} aria-hidden />
        </button>
      </div>
      <div className="qw-proof-status qw-small">
        {r?.ok && <span>{r.label}</span>}
        {r?.ok && <span className="qw-muted"> · {(r.ms / 1000).toFixed(1)} s</span>}
        {stale && <span className="qw-proof-stale"> · out of date</span>}
        {!r && !s.busy && <span className="qw-muted">No proof yet.</span>}
      </div>
      <div className="qw-proof-body">
        {src && (
          <iframe
            key={src}
            className="qw-proof-frame"
            src={src}
            title={`Proof: ${labels[format]}`}
            sandbox={r?.name?.endsWith('.html') ? 'allow-scripts allow-popups allow-forms' : undefined}
          />
        )}
        {r && !r.ok && (
          <div className="qw-proof-error">
            <p className="qw-error-text">{r.error}</p>
            {r.log && (
              <details>
                <summary className="qw-small">Log</summary>
                <pre className="qw-small">{r.log}</pre>
              </details>
            )}
          </div>
        )}
        {s.busy && !src && <p className="qw-muted qw-proof-wait">Rendering the {labels[format]} proof…</p>}
      </div>
    </aside>
  );
}
