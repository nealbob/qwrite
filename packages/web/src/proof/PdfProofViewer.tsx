/**
 * In-app PDF.js viewer for the proof pane (PDF, Word, PowerPoint, and Slides-PDF proofs).
 *
 * Designed for seamless auto-refresh:
 * - Never unmounts when a new proof URL arrives: loads the new PDF in the background, pre-reads
 *   page dimensions, then swaps the document while preserving scroll and zoom.
 * - Double-buffered per-page canvas rendering: renders onto an offscreen canvas and copies onto
 *   the visible canvas only once complete, eliminating black/blank flashes.
 * - Includes PDF.js's TextLayer so users can select and copy text from proofs.
 * - Lazily renders visible pages (plus a buffer) via IntersectionObserver for fast multi-page docs.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import {
  GlobalWorkerOptions,
  TextLayer,
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  clampPdfScale,
  clampScroll,
  computeFitScale,
  scrollRatio,
  scrollTopAfterZoom,
  scrollTopForRatio,
  stepPdfZoom,
  type PageDim,
} from './pdfMath';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfZoomState {
  mode: 'fit' | 'custom';
  scale: number;
}

interface LoadedDoc {
  url: string;
  doc: PDFDocumentProxy;
  task: PDFDocumentLoadingTask;
  dims: PageDim[];
  /** Monotonic id so pages know a new PDF revision arrived even if page count is identical. */
  rev: number;
}

interface PdfProofViewerProps {
  url: string;
  /** Changing resetKey (e.g. switching documents or formats) resets scroll to top and clears old doc. */
  resetKey: string;
  zoom: PdfZoomState;
  onZoomChange: (next: PdfZoomState) => void;
  /** Called with the effective numeric scale (useful for displaying % in fit mode). */
  onEffectiveScale?: (scale: number) => void;
  /** Called when current visible page or total page count changes. */
  onPageChange?: (page: number, total: number) => void;
  /** When true, proportionally syncs vertical scroll with the editor (`main.qw-desk`). */
  syncScroll: boolean;
}

interface PageCanvasProps {
  doc: PDFDocumentProxy;
  rev: number;
  pageNumber: number;
  baseDim: PageDim;
  scale: number;
  visible: boolean;
  onMountEl: (pageNumber: number, el: HTMLDivElement | null) => void;
}

/** Single PDF page slot with offscreen double-buffered canvas + selectable TextLayer. */
function PdfPageSlot({ doc, rev, pageNumber, baseDim, scale, visible, onMountEl }: PageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const lastRendered = useRef<{ rev: number; scale: number } | null>(null);

  const width = Math.max(1, Math.round(baseDim.width * scale));
  const height = Math.max(1, Math.round(baseDim.height * scale));

  useEffect(() => {
    if (!visible) return;
    if (lastRendered.current && lastRendered.current.rev === rev && Math.abs(lastRendered.current.scale - scale) < 0.001) {
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;

    void (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;

        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const offscreen = document.createElement('canvas');
        offscreen.width = Math.max(1, Math.floor(viewport.width * dpr));
        offscreen.height = Math.max(1, Math.floor(viewport.height * dpr));

        renderTask = page.render({
          canvas: offscreen,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
        if (cancelled) return;

        // Atomic swap onto the visible canvas: old pixels remain visible until this exact line.
        const dest = canvasRef.current;
        if (dest) {
          dest.width = offscreen.width;
          dest.height = offscreen.height;
          const ctx = dest.getContext('2d');
          if (ctx) {
            ctx.drawImage(offscreen, 0, 0);
          }
        }
        lastRendered.current = { rev, scale };

        // Render selectable text layer on top of the newly painted page.
        const textDiv = textLayerRef.current;
        if (textDiv && !cancelled) {
          const textContent = await page.getTextContent();
          if (cancelled) return;
          textDiv.replaceChildren();
          textLayer = new TextLayer({
            textContentSource: textContent,
            container: textDiv,
            viewport,
          });
          await textLayer.render();
        }
      } catch (e) {
        if (cancelled) return;
        const name = (e as { name?: string })?.name;
        if (name === 'RenderingCancelledException' || name === 'AbortException') return;
        // Ignore transient errors if the document was destroyed during a rapid refresh.
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [doc, rev, pageNumber, scale, visible]);

  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      onMountEl(pageNumber, el);
    },
    [onMountEl, pageNumber],
  );

  const pageStyle = {
    width: `${width}px`,
    height: `${height}px`,
    '--total-scale-factor': scale,
  } as CSSProperties;

  return (
    <div ref={setRef} className="qw-pdf-page" data-page={pageNumber} style={pageStyle}>
      <canvas ref={canvasRef} className="qw-pdf-canvas" />
      <div ref={textLayerRef} className="textLayer" />
    </div>
  );
}

export function PdfProofViewer({
  url,
  resetKey,
  zoom,
  onZoomChange,
  onEffectiveScale,
  onPageChange,
  syncScroll,
}: PdfProofViewerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageEls = useRef<Map<number, HTMLDivElement>>(new Map());
  const revRef = useRef(0);
  const [loaded, setLoaded] = useState<LoadedDoc | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2]));
  const pendingScrollRef = useRef<{ top: number; left: number } | null>(null);
  const lastResetKeyRef = useRef(resetKey);
  const lastScaleRef = useRef<number>(1);
  const activeTaskRef = useRef<PDFDocumentLoadingTask | null>(null);

  // Measure scroll container width for fit-to-width mode.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset scroll & clear stale doc when switching documents or proof formats.
  useEffect(() => {
    if (lastResetKeyRef.current === resetKey) return;
    lastResetKeyRef.current = resetKey;
    pendingScrollRef.current = { top: 0, left: 0 };
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
      scrollRef.current.scrollLeft = 0;
    }
    setLoaded((prev) => {
      if (prev) void prev.task.destroy();
      activeTaskRef.current = null;
      return null;
    });
    setVisiblePages(new Set([1, 2]));
  }, [resetKey]);

  // Load new PDF document in the background without clearing the currently displayed one.
  useEffect(() => {
    let cancelled = false;
    let committed = false;
    const task = getDocument({ url, disableRange: true, disableStream: true });
    setLoadError(null);

    void (async () => {
      try {
        const doc = await task.promise;
        if (cancelled) return;
        const dims: PageDim[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const p = await doc.getPage(i);
          if (cancelled) return;
          const vp = p.getViewport({ scale: 1 });
          dims.push({ width: vp.width, height: vp.height });
        }
        if (cancelled) return;

        // Capture current scroll position right before swapping documents so it stays rock-steady.
        const el = scrollRef.current;
        if (el && !pendingScrollRef.current) {
          pendingScrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
        }

        committed = true;
        const nextRev = ++revRef.current;
        setLoaded((prev) => {
          if (prev && prev.task !== task) void prev.task.destroy();
          activeTaskRef.current = task;
          return { url, doc, task, dims, rev: nextRev };
        });
      } catch (e) {
        if (cancelled) return;
        const name = (e as { name?: string })?.name;
        if (name === 'AbortException') return;
        setLoadError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      cancelled = true;
      if (!committed) void task.destroy();
    };
  }, [url]);

  // Destroy the active PDF.js task/document on unmount.
  useEffect(() => {
    return () => {
      if (activeTaskRef.current) {
        void activeTaskRef.current.destroy();
        activeTaskRef.current = null;
      }
    };
  }, []);

  // Compute effective numeric scale.
  const firstPageWidth = loaded?.dims[0]?.width ?? 0;
  const effectiveScale =
    zoom.mode === 'fit'
      ? computeFitScale(containerWidth, firstPageWidth)
      : clampPdfScale(zoom.scale);

  useEffect(() => {
    onEffectiveScale?.(effectiveScale);
  }, [effectiveScale, onEffectiveScale]);

  // Restore scroll position after a PDF refresh or zoom change.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !loaded) return;
    if (pendingScrollRef.current) {
      const { top, left } = pendingScrollRef.current;
      pendingScrollRef.current = null;
      el.scrollTop = clampScroll(top, el.scrollHeight, el.clientHeight);
      el.scrollLeft = clampScroll(left, el.scrollWidth, el.clientWidth);
    } else if (Math.abs(lastScaleRef.current - effectiveScale) > 0.001) {
      // Keep the viewport midpoint anchored when zooming.
      const anchorY = el.clientHeight / 2;
      const nextTop = scrollTopAfterZoom(el.scrollTop, anchorY, lastScaleRef.current, effectiveScale);
      el.scrollTop = clampScroll(nextTop, el.scrollHeight, el.clientHeight);
    }
    lastScaleRef.current = effectiveScale;
  }, [loaded, effectiveScale]);

  // Observe visible pages (with a vertical buffer) for lazy canvas rendering.
  const onMountEl = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) pageEls.current.set(pageNumber, el);
    else pageEls.current.delete(pageNumber);
  }, []);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !loaded) return;
    const io = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const num = Number((entry.target as HTMLElement).dataset.page);
            if (!num) continue;
            if (entry.isIntersecting) {
              if (!next.has(num)) {
                next.add(num);
                changed = true;
              }
            } else if (next.has(num)) {
              next.delete(num);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: '450px 0px' },
    );
    for (const el of pageEls.current.values()) io.observe(el);
    return () => io.disconnect();
  }, [loaded]);

  // Report current page number as the user scrolls.
  const reportCurrentPage = useCallback(() => {
    const root = scrollRef.current;
    if (!root || !loaded || !onPageChange) return;
    const total = loaded.dims.length;
    if (total === 0) return;
    const rootRect = root.getBoundingClientRect();
    const probeY = rootRect.top + Math.min(120, rootRect.height * 0.3);
    let bestPage = 1;
    let bestDist = Infinity;
    for (const [num, el] of pageEls.current.entries()) {
      const r = el.getBoundingClientRect();
      if (r.top <= probeY && r.bottom >= probeY) {
        bestPage = num;
        break;
      }
      const dist = Math.min(Math.abs(r.top - probeY), Math.abs(r.bottom - probeY));
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = num;
      }
    }
    onPageChange(bestPage, total);
  }, [loaded, onPageChange]);

  useEffect(() => {
    reportCurrentPage();
  }, [loaded, effectiveScale, reportCurrentPage]);

  // Ctrl/Cmd + wheel zoom directly inside the proof pane.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let acc = 0;
    let last = 0;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      const now = performance.now();
      if (now - last > 400) acc = 0;
      last = now;
      acc += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      if (Math.abs(acc) < 60) return;
      const dir: 1 | -1 = acc < 0 ? 1 : -1;
      acc = 0;
      onZoomChange({ mode: 'custom', scale: stepPdfZoom(effectiveScale, dir) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [effectiveScale, onZoomChange]);

  // Bidirectional proportional scroll sync with the editor (`main.qw-desk`).
  useEffect(() => {
    if (!syncScroll || !loaded) return;
    const pdfEl = scrollRef.current;
    const deskEl = document.querySelector<HTMLElement>('main.qw-desk');
    if (!pdfEl || !deskEl) return;

    let lock: 'desk' | 'pdf' | null = null;
    let lockTimer: ReturnType<typeof setTimeout> | undefined;
    const armLock = (src: 'desk' | 'pdf') => {
      lock = src;
      clearTimeout(lockTimer);
      lockTimer = setTimeout(() => {
        if (lock === src) lock = null;
      }, 80);
    };

    // Align proof immediately when Sync is turned on.
    const initialRatio = scrollRatio(deskEl.scrollTop, deskEl.scrollHeight, deskEl.clientHeight);
    armLock('desk');
    pdfEl.scrollTop = scrollTopForRatio(initialRatio, pdfEl.scrollHeight, pdfEl.clientHeight);

    const onDeskScroll = () => {
      if (lock === 'pdf') return;
      armLock('desk');
      const r = scrollRatio(deskEl.scrollTop, deskEl.scrollHeight, deskEl.clientHeight);
      pdfEl.scrollTop = scrollTopForRatio(r, pdfEl.scrollHeight, pdfEl.clientHeight);
    };
    const onPdfScroll = () => {
      if (lock === 'desk') return;
      armLock('pdf');
      const r = scrollRatio(pdfEl.scrollTop, pdfEl.scrollHeight, pdfEl.clientHeight);
      deskEl.scrollTop = scrollTopForRatio(r, deskEl.scrollHeight, deskEl.clientHeight);
    };

    deskEl.addEventListener('scroll', onDeskScroll, { passive: true });
    pdfEl.addEventListener('scroll', onPdfScroll, { passive: true });
    return () => {
      clearTimeout(lockTimer);
      deskEl.removeEventListener('scroll', onDeskScroll);
      pdfEl.removeEventListener('scroll', onPdfScroll);
    };
  }, [syncScroll, loaded]);

  return (
    <div ref={scrollRef} className="qw-pdf-scroll" onScroll={reportCurrentPage}>
      {loadError && !loaded && (
        <div className="qw-proof-error">
          <p className="qw-error-text">Could not display the PDF proof: {loadError}</p>
        </div>
      )}
      {loaded && (
        <div className="qw-pdf-pages">
          {loaded.dims.map((dim, idx) => {
            const pageNumber = idx + 1;
            return (
              <PdfPageSlot
                key={pageNumber}
                doc={loaded.doc}
                rev={loaded.rev}
                pageNumber={pageNumber}
                baseDim={dim}
                scale={effectiveScale}
                visible={visiblePages.has(pageNumber)}
                onMountEl={onMountEl}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
