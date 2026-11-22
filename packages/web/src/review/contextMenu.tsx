/**
 * Right-click menu for the visual editor: Comment, Cut, Copy, Paste. It appears only when the click
 * lands inside a non-empty selection; anywhere else (e.g. on a misspelled word) the browser's own menu
 * opens, with its spelling suggestions. Shift+right-click always gets the browser menu. A web page
 * cannot add items to the browser menu, hence the two. Table cells keep their own menu.
 */
import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { useAppState, useController } from '../ui/context';

export function EditorContextMenu({ editor }: { editor: Editor | null }) {
  const c = useController();
  const mode = useAppState((s) => s.mode);
  const [menu, setMenu] = useState<{ x: number; y: number; hasSel: boolean } | null>(null);

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onMenu = (e: MouseEvent) => {
      if (e.shiftKey || e.defaultPrevented || c.store.get().mode !== 'visual') return;
      const { selection } = editor.state;
      const at = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
      // Outside a selection: leave the browser menu (spelling suggestions, native clipboard items).
      if (!at || selection.empty || at.pos < selection.from || at.pos > selection.to) return;
      e.preventDefault();
      editor.view.focus();
      setMenu({ x: e.clientX, y: e.clientY, hasSel: !editor.state.selection.empty });
    };
    dom.addEventListener('contextmenu', onMenu);
    return () => dom.removeEventListener('contextmenu', onMenu);
  }, [editor, c]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  if (!menu || !editor || mode !== 'visual') return null;
  const run = (fn: () => void | Promise<void>) => () => {
    setMenu(null);
    void fn();
  };
  const exec = (cmd: 'cut' | 'copy') =>
    run(() => {
      editor.view.focus();
      if (!document.execCommand(cmd)) c.toast(`Could not ${cmd}: use Ctrl+${cmd === 'cut' ? 'X' : 'C'}.`);
    });
  const paste = run(async () => {
    editor.view.focus();
    try {
      const text = await navigator.clipboard.readText();
      if (text) editor.view.pasteText(text);
    } catch {
      c.toast('The browser blocked clipboard access: use Ctrl+V.');
    }
  });
  const left = Math.min(menu.x, window.innerWidth - 230);
  const top = Math.min(menu.y, window.innerHeight - 210);
  return (
    <div className="qw-popover qw-ctxmenu" style={{ left, top }} onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      <button onClick={run(() => c.review.openComposer())}>
        <span>Comment</span>
        <kbd>Ctrl+Alt+M</kbd>
      </button>
      <hr />
      <button disabled={!menu.hasSel} onClick={exec('cut')}>
        <span>Cut</span>
        <kbd>Ctrl+X</kbd>
      </button>
      <button disabled={!menu.hasSel} onClick={exec('copy')}>
        <span>Copy</span>
        <kbd>Ctrl+C</kbd>
      </button>
      <button onClick={paste}>
        <span>Paste</span>
        <kbd>Ctrl+V</kbd>
      </button>
      <div className="qw-ctx-foot">Shift+right-click for the browser menu (spelling)</div>
    </div>
  );
}
