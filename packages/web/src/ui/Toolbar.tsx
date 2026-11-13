import { useEffect, useRef, useState } from 'react';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import type { ExportFormat } from '@qwrite/core/types';
import { api } from '../api';
import { useAppState, useController } from './context';
import { CALLOUT_TYPES } from '../editor/nodeviews/BlockViews';
import { ReviewToolbar } from '../review/ui';

function Menu({ label, title, children }: { label: React.ReactNode; title?: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div className="qw-menu" ref={ref}>
      <button className="qw-tb-btn" title={title} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
        {label} <span className="qw-caret">▾</span>
      </button>
      {open && <div className="qw-menu-list">{children(() => setOpen(false))}</div>}
    </div>
  );
}

function Btn(props: { title: string; active?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      className={`qw-tb-btn${props.active ? ' is-active' : ''}`}
      title={props.title}
      disabled={props.disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

const STYLES = [
  { label: 'Normal', level: 0 },
  { label: 'Heading 1', level: 1 },
  { label: 'Heading 2', level: 2 },
  { label: 'Heading 3', level: 3 },
  { label: 'Heading 4', level: 4 },
];

function useFormatState(editor: Editor | null) {
  return useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e) return null;
      let level = 0;
      for (let l = 1; l <= 6; l++) if (e.isActive('heading', { level: l })) level = l;
      return {
        level,
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        underline: e.isActive('underline'),
        strike: e.isActive('strike'),
        code: e.isActive('code'),
        sup: e.isActive('superscript'),
        sub: e.isActive('subscript'),
        bullet: e.isActive('bulletList'),
        ordered: e.isActive('orderedList'),
        quote: e.isActive('blockquote'),
        link: e.isActive('link'),
        canUndo: e.can().undo(),
        canRedo: e.can().redo(),
      };
    },
  });
}

function SaveIndicator() {
  const state = useAppState((s) => s.saveState);
  const err = useAppState((s) => s.saveError);
  const connected = useAppState((s) => s.connected);
  const text = { saved: 'Saved', saving: 'Saving…', unsaved: 'Unsaved', error: 'Save failed' }[state];
  return (
    <span className={`qw-save qw-save-${state}`} title={err ?? (connected ? 'Connected' : 'Not connected to the server')}>
      {!connected && <span className="qw-offline">offline · </span>}
      {text}
    </span>
  );
}

function ExportMenu() {
  const c = useController();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (format: ExportFormat, trackChanges = false) => {
    setBusy(format);
    try {
      await c.flush();
      const res = await api.exportDoc({ format, trackChanges });
      if (res.ok && res.url) window.open(res.url, '_blank', 'noopener');
      else c.store.set({ dialog: 'exportLog', exportLog: res.log || 'Export failed.' });
    } catch (e) {
      c.store.set({ dialog: 'exportLog', exportLog: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Menu label={busy ? 'Exporting…' : 'Export'} title="Render with Quarto">
      {(close) => (
        <>
          {(
            [
              ['PDF', 'pdf', false],
              ['Word', 'docx', false],
              ['Word with tracked changes', 'docx', true],
              ['HTML', 'html', false],
            ] as const
          ).map(([label, f, tc]) => (
            <button
              key={label}
              disabled={!!busy}
              onClick={() => {
                close();
                void run(f, tc);
              }}
            >
              {label}
            </button>
          ))}
        </>
      )}
    </Menu>
  );
}

export function Toolbar({ editor }: { editor: Editor | null }) {
  const c = useController();
  const mode = useAppState((s) => s.mode);
  const name = useAppState((s) => s.payload?.name ?? '');
  const f = useFormatState(editor);
  const visual = mode === 'visual' && !!editor && !!f;
  const chain = () => editor!.chain().focus();
  const linkPopover = () => {
    if (!editor) return;
    const { from } = editor.state.selection;
    const r = editor.view.coordsAtPos(from);
    c.openPopover({ kind: 'link', pos: from, rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } });
  };

  return (
    <div className="qw-toolbar">
      <span className="qw-docname" title={name}>
        {name || 'qwrite'}
      </span>
      <div className="qw-tb-group">
        <Btn title="Undo (Ctrl+Z)" disabled={!visual || !f?.canUndo} onClick={() => chain().undo().run()}>
          ↶
        </Btn>
        <Btn title="Redo (Ctrl+Y)" disabled={!visual || !f?.canRedo} onClick={() => chain().redo().run()}>
          ↷
        </Btn>
      </div>
      {visual && f && (
        <>
          <div className="qw-tb-group">
            <select
              className="qw-style-select"
              value={f.level}
              title="Paragraph style"
              onChange={(e) => {
                const l = Number(e.target.value);
                if (l === 0) chain().setParagraph().run();
                else chain().setHeading({ level: l as 1 | 2 | 3 | 4 }).run();
              }}
            >
              {STYLES.map((s) => (
                <option key={s.level} value={s.level}>
                  {s.label}
                </option>
              ))}
              {f.level > 4 && <option value={f.level}>Heading {f.level}</option>}
            </select>
          </div>
          <div className="qw-tb-group">
            <Btn title="Bold (Ctrl+B)" active={f.bold} onClick={() => chain().toggleBold().run()}>
              <b>B</b>
            </Btn>
            <Btn title="Italic (Ctrl+I)" active={f.italic} onClick={() => chain().toggleItalic().run()}>
              <i>I</i>
            </Btn>
            <Btn title="Underline (Ctrl+U)" active={f.underline} onClick={() => chain().toggleUnderline().run()}>
              <u>U</u>
            </Btn>
            <Btn title="Strikethrough (Ctrl+Shift+S)" active={f.strike} onClick={() => chain().toggleStrike().run()}>
              <s>S</s>
            </Btn>
            <Btn title="Code (Ctrl+E)" active={f.code} onClick={() => chain().toggleCode().run()}>
              <code>{'</>'}</code>
            </Btn>
            <Btn title="Superscript (Ctrl+.)" active={f.sup} onClick={() => chain().toggleMark('superscript').run()}>
              x<sup>2</sup>
            </Btn>
            <Btn title="Subscript (Ctrl+,)" active={f.sub} onClick={() => chain().toggleMark('subscript').run()}>
              x<sub>2</sub>
            </Btn>
            <Btn title="Link (Ctrl+K)" active={f.link} onClick={linkPopover}>
              Link
            </Btn>
          </div>
          <div className="qw-tb-group">
            <Btn title="Bulleted list" active={f.bullet} onClick={() => chain().toggleBulletList().run()}>
              • List
            </Btn>
            <Btn title="Numbered list" active={f.ordered} onClick={() => chain().toggleOrderedList().run()}>
              1. List
            </Btn>
            <Btn title="Decrease indent (Shift+Tab)" onClick={() => chain().liftListItem('listItem').run()}>
              ⇤
            </Btn>
            <Btn title="Increase indent (Tab)" onClick={() => chain().sinkListItem('listItem').run()}>
              ⇥
            </Btn>
            <Btn title="Block quote" active={f.quote} onClick={() => chain().toggleBlockquote().run()}>
              ❝
            </Btn>
          </div>
          <div className="qw-tb-group">
            <Menu label="Insert">
              {(close) => {
                const item = (label: string, fn: () => void) => (
                  <button
                    key={label}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      close();
                      fn();
                    }}
                  >
                    {label}
                  </button>
                );
                return (
                  <>
                    {item('Citation…', () => c.store.set({ dialog: 'cite' }))}
                    {item('Cross-reference…', () => c.store.set({ dialog: 'xref' }))}
                    {item('Footnote', () => c.insertFootnote())}
                    {item('Inline math', () => c.insertMath(false))}
                    {item('Display equation', () => c.insertMath(true))}
                    {item('Image / figure…', () => c.store.set({ dialog: 'figure' }))}
                    <div className="qw-menu-sep" />
                    {CALLOUT_TYPES.map((t) => item(`Callout: ${t}`, () => c.insertCallout(t)))}
                    <div className="qw-menu-sep" />
                    {item('Code block', () => c.insertCodeBlock())}
                    {item('Horizontal rule', () => chain().setHorizontalRule().run())}
                  </>
                );
              }}
            </Menu>
          </div>
        </>
      )}
      <ReviewToolbar />
      <div className="qw-tb-spacer" />
      <div className="qw-tb-group">
        <div className="qw-mode-toggle" role="group" aria-label="Editing mode">
          <button className={mode === 'visual' ? 'is-active' : ''} onClick={() => void c.setMode('visual')}>
            Visual
          </button>
          <button className={mode === 'source' ? 'is-active' : ''} onClick={() => void c.setMode('source')}>
            Source
          </button>
        </div>
        <ExportMenu />
        <SaveIndicator />
      </div>
    </div>
  );
}
