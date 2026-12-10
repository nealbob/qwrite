import { desktop } from './desktop';

/**
 * Keeps the Windows Electron titleBarOverlay (min/max/close buttons) matched to
 * the active CSS `--qw-pane` and `--qw-ink` tokens whenever theme.css changes.
 */
export function syncTitleBarOverlay(): void {
  if (!desktop?.setTitleBarOverlay || typeof window === 'undefined') return;
  const styles = getComputedStyle(document.documentElement);
  const color = styles.getPropertyValue('--qw-pane').trim();
  const symbolColor = styles.getPropertyValue('--qw-ink').trim();
  if (/^#[0-9a-f]{6}$/i.test(color) || /^#[0-9a-f]{6}$/i.test(symbolColor)) {
    desktop.setTitleBarOverlay({
      ...(color ? { color } : {}),
      ...(symbolColor ? { symbolColor } : {}),
    });
  }
}
