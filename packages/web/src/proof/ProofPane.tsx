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
import { Link2, Minus, Plus, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ProofResult } from '../api';
import { useAppState, useController } from '../ui/context';
import { Store, useStore } from '../state/store';
import { defaultTarget, isDeck } from '../page/style';
import { PdfProofViewer, type PdfZoomState } from './PdfProofViewer';
import { HtmlProofViewer } from './HtmlProofViewer';
import { stepPdfZoom } from './pdfMath';

export type ProofFormat = 'pdf' | 'docx' | 'html' | 'pptx';

interface ProofState {
  open: boolean;
  /** Null: the page view's format (the document's first). */
  format: ProofFormat | null;
  auto: boolean;
  /** Proportionally sync vertical scroll between editor and PDF proof. */
  syncScroll: boolean;
  zoomMode: 'fit' | 'custom';
  zoomScale: number;
  width: number;
  busy: boolean;
  result: ProofResult | null;
  /** The document version the shown proof was made from. */
  version: string | null;
  /** Current visible page / total pages for PDF proofs (not persisted). */
  pageInfo: { page: number; total: number } | null;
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
export const proofUi = new Store<ProofState>({
  open: false,
  format: null,
  auto: true,
  syncScroll: false,
  zoomMode: 'fit',
  zoomScale: 1,
  width: 560,
  busy: false,
  result: null,
  version: null,
  pageInfo: null,
  again: false,
  ...saved(),
});
function persist() {
  const { open, format, auto, syncScroll, zoomMode, zoomScale, width } = proofUi.get();
  try {
    localStorage.setItem(KEY, JSON.stringify({ open, format, auto, syncScroll, zoomMode, zoomScale, width }));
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

/** Proof summary shown in the bottom status bar while the proof pane is open. */
export function ProofStatus() {
  const open = useStore(proofUi, (x) => x.open);
  const r = useStore(proofUi, (x) => x.result);
  const proofVersion = useStore(proofUi, (x) => x.version);
  const pageInfo = useStore(proofUi, (x) => x.pageInfo);
  const path = useAppState((x) => x.payload?.path ?? '');
  const version = useAppState((x) => x.payload?.version ?? null);
  const saveState = useAppState((x) => x.saveState);
  if (!open || !path || !r?.ok) return null;
  const stale = proofVersion !== null && (version !== proofVersion || saveState === 'unsaved' || saveState === 'saving');
  return (
    <span className="qw-status-proof">
      <span>{r.label}</span>
      <span className="qw-muted"> · {(r.ms / 1000).toFixed(1)} s</span>
      {pageInfo && <span className="qw-muted"> · p. {pageInfo.page}/{pageInfo.total}</span>}
      {stale && <span className="qw-proof-stale"> · out of date</span>}
    </span>
  );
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
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [effectiveScale, setEffectiveScale] = useState(1);

  const handleZoomChange = useCallback((next: PdfZoomState) => {
    proofUi.set({ zoomMode: next.mode, zoomScale: next.scale });
    persist();
  }, []);

  const handlePageChange = useCallback((page: number, total: number) => {
    const prev = proofUi.get().pageInfo;
    if (!prev || prev.page !== page || prev.total !== total) {
      proofUi.set({ pageInfo: { page, total } });
    }
  }, []);

  // First open, and a new document: a proof at once.
  useEffect(() => {
    if (s.open && path && !s.busy) {
      proofUi.set({ result: null, version: null, pageInfo: null });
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
    proofUi.set({ format: f, result: null, version: null, pageInfo: null });
    persist();
    void refresh(c, f);
  };
  const r = s.result;
  const isPdf = !!(r?.ok && r.name && r.name.endsWith('.pdf'));
  const isHtml = !!(r?.ok && r.name && r.name.endsWith('.html'));
  const fileUrl = r?.ok && r.name ? `/api/proof/file?name=${encodeURIComponent(r.name)}` : null;
  const zoom: PdfZoomState = { mode: s.zoomMode, scale: s.zoomScale };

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
        {isPdf && (
          <div className="qw-proof-controls">
            <div className="qw-proof-zoom" role="group" aria-label="Proof zoom">
              <button
                type="button"
                className="qw-proof-ctrl-btn"
                onClick={() => handleZoomChange({ mode: 'custom', scale: stepPdfZoom(effectiveScale, -1) })}
                aria-label="Zoom out proof"
                title="Zoom out"
              >
                <Minus size={12} aria-hidden />
              </button>
              <button
                type="button"
                className={`qw-proof-ctrl-btn qw-proof-zoom-val${s.zoomMode === 'fit' ? ' is-fit' : ''}`}
                onClick={() => handleZoomChange({ mode: 'fit', scale: 1 })}
                title="Fit proof to pane width"
              >
                {s.zoomMode === 'fit' ? 'Fit' : `${Math.round(effectiveScale * 100)}%`}
              </button>
              <button
                type="button"
                className="qw-proof-ctrl-btn"
                onClick={() => handleZoomChange({ mode: 'custom', scale: stepPdfZoom(effectiveScale, 1) })}
                aria-label="Zoom in proof"
                title="Zoom in"
              >
                <Plus size={12} aria-hidden />
              </button>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={s.syncScroll}
              className={`qw-proof-ctrl-btn qw-proof-sync${s.syncScroll ? ' is-active' : ''}`}
              onClick={() => {
                proofUi.set({ syncScroll: !s.syncScroll });
                persist();
              }}
              title="Sync scrolling between the editor and proof pane"
            >
              <Link2 size={12} aria-hidden /> Sync scroll
            </button>
          </div>
        )}
        <button className="qw-icon-btn qw-proof-close" onClick={() => toggleProof(false)} aria-label="Close the proof" title="Close the proof">
          <X size={16} aria-hidden />
        </button>
      </div>
      <div className="qw-proof-body">
        {isPdf && fileUrl && (
          <PdfProofViewer
            url={fileUrl}
            resetKey={`${path}::${format}`}
            zoom={zoom}
            onZoomChange={handleZoomChange}
            onEffectiveScale={setEffectiveScale}
            onPageChange={handlePageChange}
            syncScroll={s.syncScroll}
          />
        )}
        {isHtml && fileUrl && <HtmlProofViewer src={fileUrl} title={`Proof: ${labels[format]}`} />}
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
        {s.busy && !fileUrl && <p className="qw-muted qw-proof-wait">Rendering the {labels[format]} proof…</p>}
      </div>
    </aside>
  );
}
