import { useEffect, useRef, useState } from 'react';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import type { ExportFormat, RecentDoc } from '@qwrite/core/types';
import { api } from '../api';
import { useAppState, useController } from './context';
import { CALLOUT_TYPES } from '../editor/nodeviews/BlockViews';
import { ReviewToolbar } from '../review/ui';
import { TableMenu, openInsertTable } from '../table/TableUI';
import { PageMenuItems } from './Page';
import { insertLink, indent, outdent, setHeading, toggleList, toggleQuote, wrapInline, type InlineKind } from '../source/commands';
import { useSourceFmt } from '../source/state';
import { setSourcePrefs, useSourcePrefs } from '../source/prefs';
import { SCHEMES } from '../source/themes';
import { lookupMeta, metaKeys } from '../pandoc/shortcode';
import { MenuPanel } from './MenuPanel';
import { closeDocument, openFileDialog, openPath, revealDocument } from '../files/store';
import { GitIndicator } from '../git/GitUI';
import { openGitDialog, startSync } from '../git/store';

function Menu({ label, title, children, disabled }: { label: React.ReactNode; title?: string; disabled?: boolean; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', h);
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('mousedown', h);
      window.removeEventListener('keydown', k);
    };
  }, [open]);
  return (
    <div className="qw-menu" ref={ref}>
      <button ref={btn} className="qw-tb-btn" title={title} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
        {label} <span className="qw-caret">▾</span>
      </button>
      {open && <MenuPanel anchor={btn}>{children(() => setOpen(false))}</MenuPanel>}
    </div>
  );
}

/** A menu section that expands in place ("Export ▸"). */
function Sub({ label, children, onOpen, disabled }: { label: string; children: React.ReactNode; onOpen?: () => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="qw-menu-sub"
        disabled={disabled}
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {label} <span className="qw-caret">{open ? '▾' : '▸'}</span>
      </button>
      {open && <div className="qw-menu-subitems">{children}</div>}
    </>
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

/** Fixed width, so the controls to its left never move when the text changes. */
function SaveIndicator() {
  const state = useAppState((s) => s.saveState);
  const err = useAppState((s) => s.saveError);
  const connected = useAppState((s) => s.connected);
  const text = { saved: 'Saved', saving: 'Saving…', unsaved: 'Unsaved', error: 'Save failed' }[state];
  return (
    <span className={`qw-save qw-save-${state}`} title={err ?? (connected ? 'Connected. Changes are saved automatically.' : 'Not connected to the server')}>
      {!connected && <span className="qw-offline">offline · </span>}
      {text}
    </span>
  );
}

function FileMenu() {
  const c = useController();
  const hasDoc = useAppState((s) => !!s.payload);
  const saveState = useAppState((s) => s.saveState);
  const [busy, setBusy] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentDoc[] | null>(null);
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
  const saveLabel = { saved: 'All changes saved (autosave)', saving: 'Saving…', unsaved: 'Saving soon (autosave)', error: 'Save failed: try again' }[saveState];
  return (
    <Menu label={busy ? 'Exporting…' : 'File'} title="File">
      {(close) => {
        const item = (label: React.ReactNode, fn: () => void, opts: { disabled?: boolean; hint?: string } = {}) => (
          <button
            key={String(label)}
            disabled={opts.disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              close();
              fn();
            }}
          >
            {label}
            {opts.hint && <span className="qw-menu-hint">{opts.hint}</span>}
          </button>
        );
        return (
          <>
            {item('New…', () => openFileDialog('new'))}
            {item('Open…', () => openFileDialog('open'))}
            <Sub label="Open recent" onOpen={() => api.fsRecent().then((r) => setRecent(r.recent)).catch(() => setRecent([]))}>
              {recent === null && <span className="qw-menu-note">Loading…</span>}
              {recent?.length === 0 && <span className="qw-menu-note">No recent documents</span>}
              {recent?.map((r) => item(r.name, () => void openPath(c, r.path).catch((e) => c.toast(e instanceof Error ? e.message : String(e))), { hint: r.path }))}
            </Sub>
            <div className="qw-menu-sep" />
            {item('Save', () => void c.flush().catch(() => {}), { disabled: !hasDoc, hint: 'Ctrl+S' })}
            <span className="qw-menu-note">{hasDoc ? saveLabel : ''}</span>
            {item('Save a copy as…', () => openFileDialog('saveas'), { disabled: !hasDoc })}
            <Sub label="Export" disabled={!hasDoc}>
              {(
                [
                  ['PDF', 'pdf', false],
                  ['Word', 'docx', false],
                  ['Word with tracked changes', 'docx', true],
                  ['HTML', 'html', false],
                ] as const
              ).map(([label, f, tc]) => item(label, () => void run(f, tc), { disabled: !!busy }))}
            </Sub>
            <div className="qw-menu-sep" />
            {item('Commit to branch…', () => openGitDialog('commit'), { disabled: !hasDoc })}
            {item('Sync', () => void startSync(c), { disabled: !hasDoc, hint: 'fetch, merge, push' })}
            {item('Repository settings…', () => openGitDialog('settings'), { disabled: !hasDoc })}
            {item('Clone repository…', () => openGitDialog('clone'))}
            <div className="qw-menu-sep" />
            {item('Show in folder', () => void revealDocument(c), { disabled: !hasDoc })}
            {item('Close document', () => void closeDocument(c).catch((e) => c.toast(e instanceof Error ? e.message : String(e))), { disabled: !hasDoc })}
          </>
        );
      }}
    </Menu>
  );
}

/** Source-view preferences: colour scheme, line numbers, soft wrap (persisted in localStorage). */
function ViewMenu() {
  const scheme = useSourcePrefs((p) => p.scheme);
  const numbers = useSourcePrefs((p) => p.lineNumbers);
  const wrap = useSourcePrefs((p) => p.wrap);
  return (
    <Menu label="View" title="Page and source view options">
      {() => (
        <>
          <PageMenuItems />
          <div className="qw-menu-head">Source mode colours</div>
          {SCHEMES.map((s) => (
            <button key={s.id} role="menuitemradio" aria-checked={scheme === s.id} onMouseDown={(e) => e.preventDefault()} onClick={() => setSourcePrefs({ scheme: s.id })}>
              <span className="qw-menu-check">{scheme === s.id ? '●' : ''}</span>
              {s.label}
            </button>
          ))}
          <div className="qw-menu-sep" />
          <button role="menuitemcheckbox" aria-checked={numbers} onMouseDown={(e) => e.preventDefault()} onClick={() => setSourcePrefs({ lineNumbers: !numbers })}>
            <span className="qw-menu-check">{numbers ? '✓' : ''}</span>Line numbers
          </button>
          <button role="menuitemcheckbox" aria-checked={wrap} onMouseDown={(e) => e.preventDefault()} onClick={() => setSourcePrefs({ wrap: !wrap })}>
            <span className="qw-menu-check">{wrap ? '✓' : ''}</span>Soft wrap
          </button>
        </>
      )}
    </Menu>
  );
}

export function Toolbar({ editor }: { editor: Editor | null }) {
  const c = useController();
  const mode = useAppState((s) => s.mode);
  const name = useAppState((s) => s.payload?.name ?? '');
  const meta = useAppState((s) => s.payload?.meta);
  const ready = useAppState((s) => !!s.payload);
  const f = useFormatState(editor);
  const sf = useSourceFmt((s) => s);
  const source = mode === 'source';
  // Every button exists in both modes (so the bar never changes shape); each acts on the
  // ProseMirror document in visual mode and on the markdown text in source mode.
  const on = ready && (source || (!!editor && !!f));
  const chain = () => editor!.chain().focus();
  const src = (cmd: Parameters<NonNullable<typeof c.sourceView>['run']>[0]) => () => c.sourceView?.run(cmd);
  const act = (visual: () => void, cmd: Parameters<NonNullable<typeof c.sourceView>['run']>[0]) => (source ? src(cmd)() : visual());
  const inline = (kind: InlineKind, visual: () => void) => () => act(visual, wrapInline(kind));
  const level = source ? sf.level : (f?.level ?? 0);

  const linkAction = () => {
    if (source) {
      const url = window.prompt('Link address', 'https://');
      if (url) c.sourceView?.run(insertLink(url.trim()));
      return;
    }
    if (!editor) return;
    const { from } = editor.state.selection;
    const r = editor.view.coordsAtPos(from);
    c.openPopover({ kind: 'link', pos: from, rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } });
  };
  const v = (k: keyof NonNullable<typeof f>) => !source && !!f && !!f[k];
  const fields = metaKeys(meta);

  return (
    <div className="qw-toolbar">
      <FileMenu />
      <ViewMenu />
      <span className="qw-docname" title={name}>
        {name || 'qwrite'}
      </span>
      <div className="qw-tb-group">
        <div className="qw-mode-toggle" role="group" aria-label="Editing mode">
          <button className={mode === 'visual' ? 'is-active' : ''} disabled={!ready} onClick={() => void c.setMode('visual')}>
            Visual
          </button>
          <button className={mode === 'source' ? 'is-active' : ''} disabled={!ready} onClick={() => void c.setMode('source')}>
            Source
          </button>
        </div>
      </div>
      <div className="qw-tb-group">
        <Btn title="Undo (Ctrl+Z)" disabled={!on || !(source ? sf.canUndo : f?.canUndo)} onClick={() => (source ? c.sourceView?.undo() : chain().undo().run())}>
          ↶
        </Btn>
        <Btn title="Redo (Ctrl+Y)" disabled={!on || !(source ? sf.canRedo : f?.canRedo)} onClick={() => (source ? c.sourceView?.redo() : chain().redo().run())}>
          ↷
        </Btn>
      </div>
      <div className="qw-tb-group">
        <select
          className="qw-style-select"
          value={level}
          disabled={!on}
          title="Paragraph style"
          onChange={(e) => {
            const l = Number(e.target.value);
            act(() => (l === 0 ? chain().setParagraph().run() : chain().setHeading({ level: l as 1 | 2 | 3 | 4 }).run()), setHeading(l));
          }}
        >
          {STYLES.map((s) => (
            <option key={s.level} value={s.level}>
              {s.label}
            </option>
          ))}
          {level > 4 && <option value={level}>Heading {level}</option>}
        </select>
      </div>
      <div className="qw-tb-group">
        <Btn title="Bold (Ctrl+B)" disabled={!on} active={v('bold')} onClick={inline('bold', () => chain().toggleBold().run())}>
          <b>B</b>
        </Btn>
        <Btn title="Italic (Ctrl+I)" disabled={!on} active={v('italic')} onClick={inline('italic', () => chain().toggleItalic().run())}>
          <i>I</i>
        </Btn>
        <Btn title="Underline (Ctrl+U)" disabled={!on} active={v('underline')} onClick={inline('underline', () => chain().toggleUnderline().run())}>
          <u>U</u>
        </Btn>
        <Btn title="Strikethrough (Ctrl+Shift+S)" disabled={!on} active={v('strike')} onClick={inline('strike', () => chain().toggleStrike().run())}>
          <s>S</s>
        </Btn>
        <Btn title="Code (Ctrl+E)" disabled={!on} active={v('code')} onClick={inline('code', () => chain().toggleCode().run())}>
          <code>{'</>'}</code>
        </Btn>
        <Btn title="Superscript (Ctrl+.)" disabled={!on} active={v('sup')} onClick={inline('sup', () => chain().toggleMark('superscript').run())}>
          x<sup>2</sup>
        </Btn>
        <Btn title="Subscript (Ctrl+,)" disabled={!on} active={v('sub')} onClick={inline('sub', () => chain().toggleMark('subscript').run())}>
          x<sub>2</sub>
        </Btn>
        <Btn title="Link (Ctrl+K)" disabled={!on} active={v('link')} onClick={linkAction}>
          Link
        </Btn>
      </div>
      <div className="qw-tb-group">
        <Btn title="Bulleted list" disabled={!on} active={v('bullet')} onClick={() => act(() => chain().toggleBulletList().run(), toggleList('bullet'))}>
          • List
        </Btn>
        <Btn title="Numbered list" disabled={!on} active={v('ordered')} onClick={() => act(() => chain().toggleOrderedList().run(), toggleList('ordered'))}>
          1. List
        </Btn>
        <Btn title="Decrease indent (Shift+Tab)" disabled={!on} onClick={() => act(() => chain().liftListItem('listItem').run(), outdent())}>
          ⇤
        </Btn>
        <Btn title="Increase indent (Tab)" disabled={!on} onClick={() => act(() => chain().sinkListItem('listItem').run(), indent())}>
          ⇥
        </Btn>
        <Btn title="Block quote" disabled={!on} active={v('quote')} onClick={() => act(() => chain().toggleBlockquote().run(), toggleQuote())}>
          ❝
        </Btn>
      </div>
      <div className="qw-tb-group">
        <Menu label="Insert" disabled={!on}>
          {(close) => {
            const item = (label: string, fn: () => void, disabled = false) => (
              <button
                key={label}
                disabled={disabled}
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
                {item('Table…', openInsertTable)}
                <Sub label="Document field…" disabled={!fields.length}>
                  {fields.map((k) => (
                    <button
                      key={k}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        close();
                        c.insertMetaField(k);
                      }}
                    >
                      {k}
                      <span className="qw-menu-hint">{(lookupMeta(meta, k) ?? '').slice(0, 28)}</span>
                    </button>
                  ))}
                </Sub>
                <div className="qw-menu-sep" />
                {CALLOUT_TYPES.map((t) => item(`Callout: ${t}`, () => c.insertCallout(t)))}
                <div className="qw-menu-sep" />
                {item('Code block', () => c.insertCodeBlock())}
                {item('Horizontal rule', () => c.insertRule())}
                <div className="qw-menu-sep" />
                {item('Line block (verse, addresses)', () => c.insertLineBlock())}
                {item('Definition list', () => c.insertDefinitionList())}
              </>
            );
          }}
        </Menu>
        <TableMenu editor={editor} />
      </div>
      <ReviewToolbar />
      <div className="qw-tb-spacer" />
      <div className="qw-tb-group qw-tb-right">
        <GitIndicator />
        <SaveIndicator />
      </div>
    </div>
  );
}
