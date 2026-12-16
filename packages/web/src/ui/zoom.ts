/**
 * Zoom keys: Ctrl/⌘ with = (or +), - and 0, and Ctrl/⌘ + mouse wheel (or a trackpad pinch).
 * Visual mode zooms the page (View > Zoom, kept per document); source mode changes the source
 * editor's font size (Settings > Editor), so the two are independent. The browser's own page zoom
 * is held off while a document is open, so the toolbar and panes keep their size.
 */
import type { DocController } from '../editor/controller';
import { getPagePrefs, setPagePrefs, stepZoom } from '../page/prefs';
import { DEFAULT_SOURCE_FONT_SIZE, setSourcePrefs, sourcePrefs, stepSourceFontSize } from '../source/prefs';

type ZoomAction = 1 | -1 | 0;

/** The zoom action a key press asks for, if any. */
export function zoomKey(e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'key'>): ZoomAction | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.key === '=' || e.key === '+') return 1;
  if (e.key === '-' || e.key === '_') return -1;
  if (e.key === '0') return 0;
  return null;
}

export function applyZoom(c: DocController, action: ZoomAction): void {
  const s = c.store.get();
  if (!s.payload) return;
  if (s.mode === 'source') {
    const size = sourcePrefs.get().fontSize;
    setSourcePrefs({ fontSize: action === 0 ? DEFAULT_SOURCE_FONT_SIZE : stepSourceFontSize(size, action) });
    return;
  }
  const path = s.payload.path;
  const zoom = getPagePrefs(path).zoom;
  setPagePrefs(path, { zoom: action === 0 ? 1 : stepZoom(zoom, action) });
}

/** Installs the key and wheel handlers; returns the uninstaller. */
export function installZoom(c: DocController): () => void {
  const onKey = (e: KeyboardEvent) => {
    const a = zoomKey(e);
    if (a === null || !c.store.get().payload) return;
    e.preventDefault();
    e.stopPropagation();
    applyZoom(c, a);
  };
  // A wheel notch is ~100 px of delta; a trackpad pinch sends many small ones: step once per 60 px.
  let acc = 0;
  let last = 0;
  const onWheel = (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey) || !c.store.get().payload) return;
    // Let the proof pane handle its own Ctrl/⌘ + wheel zoom.
    if (e.target instanceof Element && e.target.closest('.qw-proof')) return;
    e.preventDefault();
    const now = performance.now();
    if (now - last > 400) acc = 0;
    last = now;
    acc += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
    if (Math.abs(acc) < 60) return;
    applyZoom(c, acc < 0 ? 1 : -1);
    acc = 0;
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('wheel', onWheel, { passive: false, capture: true });
  return () => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('wheel', onWheel, { capture: true });
  };
}
