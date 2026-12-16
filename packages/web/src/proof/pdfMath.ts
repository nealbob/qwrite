/**
 * Pure math helpers for the PDF.js proof viewer (zoom stepping, fit-to-width scaling, scroll clamping,
 * and proportional scroll synchronization). Kept DOM-free for unit testing.
 */

export const PDF_ZOOM_STEPS = [0.5, 0.67, 0.75, 0.85, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

export const MIN_PDF_SCALE = 0.25;
export const MAX_PDF_SCALE = 4;

/** Horizontal padding (left + right) around pages inside the proof scroll container. */
export const PDF_FIT_PADDING_PX = 28;

export interface PageDim {
  width: number;
  height: number;
}

/** Clamp a numeric scale into the safe rendering range. */
export function clampPdfScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.max(MIN_PDF_SCALE, Math.min(MAX_PDF_SCALE, scale));
}

/** Compute the fit-to-width scale for a container width and base page width (at scale 1). */
export function computeFitScale(containerWidth: number, pageWidth: number, padding = PDF_FIT_PADDING_PX): number {
  if (containerWidth <= padding || pageWidth <= 0) return 1;
  return clampPdfScale((containerWidth - padding) / pageWidth);
}

/** Step zoom up (+1) or down (-1) from the current effective scale along PDF_ZOOM_STEPS. */
export function stepPdfZoom(currentScale: number, dir: 1 | -1): number {
  const eps = 0.015;
  if (dir > 0) {
    const next = PDF_ZOOM_STEPS.find((s) => s > currentScale + eps);
    return next ?? PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1];
  }
  for (let i = PDF_ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (PDF_ZOOM_STEPS[i] < currentScale - eps) return PDF_ZOOM_STEPS[i];
  }
  return PDF_ZOOM_STEPS[0];
}

/** Clamp a scroll offset so it never exceeds the scrollable range. */
export function clampScroll(offset: number, scrollSize: number, clientSize: number): number {
  const max = Math.max(0, scrollSize - clientSize);
  if (!Number.isFinite(offset) || offset <= 0) return 0;
  return Math.min(offset, max);
}

/** Scroll ratio in [0, 1] for proportional editor <-> proof sync. */
export function scrollRatio(scrollTop: number, scrollHeight: number, clientHeight: number): number {
  const max = scrollHeight - clientHeight;
  if (max <= 0) return 0;
  return Math.max(0, Math.min(1, scrollTop / max));
}

/** Target scrollTop for a follower container given a leader's scroll ratio in [0, 1]. */
export function scrollTopForRatio(ratio: number, scrollHeight: number, clientHeight: number): number {
  const max = Math.max(0, scrollHeight - clientHeight);
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return Math.min(max, ratio * max);
}

/**
 * Given a zoom change from `oldScale` to `newScale`, compute the new scrollTop that keeps the
 * document point at `anchorY` (relative to the container top, e.g. container.clientHeight / 2)
 * stationary on screen.
 */
export function scrollTopAfterZoom(scrollTop: number, anchorY: number, oldScale: number, newScale: number): number {
  if (oldScale <= 0 || newScale <= 0) return scrollTop;
  const docY = (scrollTop + anchorY) / oldScale;
  return Math.max(0, docY * newScale - anchorY);
}
