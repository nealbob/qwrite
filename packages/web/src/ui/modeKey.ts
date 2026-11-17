/** Global Visual/Source switch shortcut: Ctrl/Cmd+Shift+E or F4. */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** "Ctrl+Shift+E or F4", with the Mac modifier symbols on macOS. */
export const modeKeyHint = isMac ? '⌘⇧E or F4' : 'Ctrl+Shift+E or F4';

/** Whether a key event is the mode-switch shortcut. */
export function isModeSwitchKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): boolean {
  if (e.key === 'F4') return !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
  return (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e';
}
