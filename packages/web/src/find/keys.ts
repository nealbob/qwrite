/**
 * App-wide keys for find / replace and Select all (capture phase, so they work wherever the focus is and
 * before ProseMirror, CodeMirror or Vim see them):
 *  - Ctrl/⌘+F: open the find bar (seeded with the selected text), or focus it again.
 *  - Ctrl+H (and ⌥⌘F on macOS, where ⌘H hides the app): the same, with the replace row.
 *  - F3 / Shift+F3, Ctrl/⌘+G / Shift+Ctrl/⌘+G: next / previous match.
 *  - Ctrl/⌘+A outside a text field or an editor: select all in the editor that is showing, rather than
 *    every word of the app's menus and panes. In a dialog, it selects the dialog's own text.
 */
import type { DocController } from '../editor/controller';
import { isMac } from '../ui/modeKey';
import { findTarget, findUi, openFind } from './store';

/** Whether the key event's target edits text itself (where Ctrl+A keeps its native meaning). */
export function editsText(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(type);
  }
  return el.isContentEditable || !!el.closest('.cm-editor, [contenteditable="true"], [contenteditable=""]');
}

type Keyish = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/** What a key press asks of find, if anything. */
export function findKey(e: Keyish, mac = isMac): 'find' | 'replace' | 'next' | 'prev' | null {
  const mod = mac ? e.metaKey : e.ctrlKey;
  const k = e.key.toLowerCase();
  if (e.key === 'F3' && !e.ctrlKey && !e.metaKey && !e.altKey) return e.shiftKey ? 'prev' : 'next';
  if (mod && !e.altKey && k === 'g') return e.shiftKey ? 'prev' : 'next';
  if (mod && !e.shiftKey && !e.altKey && k === 'f') return 'find';
  if (mac ? e.metaKey && e.altKey && !e.shiftKey && (k === 'f' || e.key === 'ƒ') : e.ctrlKey && !e.shiftKey && !e.altKey && k === 'h') return 'replace';
  // On macOS, Ctrl+H stays a text-editing key (delete backward), so it is not taken there.
  return null;
}

/** Whether a key press is Select all (Ctrl/⌘+A). */
export function isSelectAll(e: Keyish, mac = isMac): boolean {
  return (mac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a';
}

export function installFindKeys(c: DocController): () => void {
  const onKey = (e: KeyboardEvent) => {
    const loaded = !!c.store.get().payload;
    if (isSelectAll(e)) {
      if (editsText(e.target)) return;
      e.preventDefault();
      const target = e.target as HTMLElement | null;
      const dialog = target?.closest?.('[role="dialog"], [aria-modal="true"]');
      if (dialog) {
        const r = document.createRange();
        r.selectNodeContents(dialog);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
        return;
      }
      if (loaded) findTarget(c.store.get().mode)?.selectAll();
      return;
    }
    const action = findKey(e);
    if (!action || !loaded) return;
    e.preventDefault();
    e.stopPropagation();
    const t = findTarget(c.store.get().mode);
    if (action === 'find' || action === 'replace') {
      // Seed with the editor's selected text, unless the focus is already in the find bar.
      const inBar = !!(e.target as HTMLElement | null)?.closest?.('.qw-find');
      const seed = inBar ? '' : (t?.selectedText() ?? '');
      openFind({ replace: action === 'replace', seed: seed.length <= 200 ? seed : '' });
      return;
    }
    if (!findUi.get().open || !findUi.get().query) {
      openFind({ replace: false });
      return;
    }
    t?.step(action === 'next' ? 1 : -1);
  };
  window.addEventListener('keydown', onKey, true);
  return () => window.removeEventListener('keydown', onKey, true);
}
