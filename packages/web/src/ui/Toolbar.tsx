import { useEffect, useRef, useState } from 'react';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import type { CodeInfo, ExportFormat, RecentDoc } from '@qwrite/core/types';
import { api } from '../api';
import { COPY } from '../copy';
import { useAppState, useController } from './context';
import { CALLOUT_TYPES } from '../editor/nodeviews/BlockViews';
import { ReviewToolbar } from '../review/ui';
import { TableMenu, openInsertTable } from '../table/TableUI';
import { currentTableAlign, setTableAlign } from '../table/commands';
import { PageMenuItems, usesQwriteStyles } from './Page';
import { tocEnabled } from '../page/frontmatter';
import { insertLink, indent, outdent, setAlign as setSourceAlign, setHeading, setHeadingStyle, setTitleSpan, toggleList, toggleQuote, unwrapTableNote, wrapInline, wrapTableNote, type InlineKind } from '../source/commands';
import { applyStyle, currentStyle, parseStyleId, styleLabel } from '../editor/paraStyle';
import { currentAlign, setAlign, type Align } from '../editor/align';
import { requestTitle, titleUi } from '../page/title';
import { useStore } from '../state/store';
import { useSourceFmt } from '../source/state';
import { lookupMeta, metaKeys } from '../pandoc/shortcode';
import { isMac, modeKeyHint } from './modeKey';
import { MenuPanel } from './MenuPanel';
import { moveToOwnFolder, closeDocument, openFileDialog, openGuide, openPath, quitApp, revealDocument } from '../files/store';
import { openTemplateGallery } from '../files/TemplateGallery';
import { openSaveAsTemplate } from '../files/SaveAsTemplate';
import { proofUi, toggleProof } from '../proof/ProofPane';
import { focusNotes } from './NotesPane';

/** Show or hide the proof (the exported output beside the page). */
function ProofToggle({ disabled }: { disabled: boolean }) {
  const open = useStore(proofUi, (s) => s.open);
  return (
    <label className="qw-switch qw-proof-switch" title="Show the exported output beside the page">
      <button type="button" role="switch" aria-checked={open} className={`qw-switch-track${open ? ' is-on' : ''}`} disabled={disabled} onClick={() => toggleProof()}>
        <span className="qw-switch-knob" />
      </button>
      <span>Proof</span>
    </label>
  );
}

function ProofMenuItem() {
  const open = useStore(proofUi, (s) => s.open);
  return (
    <button role="menuitemcheckbox" aria-checked={open} onMouseDown={(e) => e.preventDefault()} onClick={() => toggleProof()}>
      <span className="qw-menu-check">{open ? '✓' : ''}</span>Proof: the exported output (beside the page)
    </button>
  );
}
import { setPanes, usePanes } from './panes';
import { openGitDialog, startSync } from '../git/store';
import { openSettings } from './settingsUi';
import { openStats } from '../stats/store';
import { openApplyTemplate } from '../files/ApplyTemplate';
import { openTemplateEditor } from './TemplateEditor';
import { desktop } from '../desktop';
import { deckSlideLevel, isDeck } from '../page/style';
import { PageBreakIcon } from './icons';
import { ToolbarStrip } from './ToolbarStrip';
import { setPagePrefs, usePagePrefs } from '../page/prefs';
import { AlignCenter, AlignLeft, AlignRight, Bold, BookOpenCheck, ChevronDown, ChevronRight, Code, Columns2, Equal, GalleryVerticalEnd, ImagePlus, Italic, Link, List, ListIndentDecrease, ListIndentIncrease, ListOrdered, Pilcrow, Redo2, Settings, SquareCode, Subscript, Superscript, Table, TextQuote, Underline, Undo2 } from 'lucide-react';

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
        {label}
        <ChevronDown className="qw-caret" aria-hidden />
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
        {label} {open ? <ChevronDown className="qw-caret" aria-hidden /> : <ChevronRight className="qw-caret" aria-hidden />}
      </button>
      {open && <div className="qw-menu-subitems">{children}</div>}
    </>
  );
}

/** A toolbar button. An icon-only button gets its title as its accessible name. */
function Btn(props: { title: string; active?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      className={`qw-tb-btn qw-tb-icon${props.active ? ' is-active' : ''}`}
      title={props.title}
      aria-label={props.title.replace(/ \(.*\)$/, '')}
      aria-pressed={props.active === undefined ? undefined : props.active}
      disabled={props.disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** Paragraph styles (ids: see editor/paraStyle.ts). */
const STYLES = ['0', '1', '2', '3', '4'];
const UNNUMBERED_STYLES = ['1u', '2u', '3u'];

function useFormatState(editor: Editor | null) {
  return useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e) return null;
      let level = 0;
      for (let l = 1; l <= 6; l++) if (e.isActive('heading', { level: l })) level = l;
      return {
        level,
        style: currentStyle(e.state),
        align: ((e.state.selection as { node?: { type: { name: string } } }).node?.type.name === 'qwTable' ? currentTableAlign(e.state) : null) ?? currentAlign(e.state),
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        underline: e.isActive('underline'),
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

/** Slide (decks only, docs/SLIDES_PLAN.md phase 3): new slides, builds, layouts and notes, written as Quarto. */
function SlideMenu({ disabled }: { disabled: boolean }) {
  const c = useController();
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const level = deckSlideLevel(meta);
  return (
    <Menu label="Slide" disabled={disabled}>
      {(close) => {
        const item = menuItem(close);
        return (
          <>
            {item('New slide', () => c.insertSlide(level), { title: `A heading ${'#'.repeat(level)} starts a slide` })}
            {level > 1 && item('New section', () => c.insertSlide(level - 1), { title: `A heading ${'#'.repeat(level - 1)}: a section title slide` })}
            {item('Cover slide', () => c.insertCoverSlide(), {
              title: 'A ::: {.cover} block first in the text: the title slide, with your own text alongside the title, subtitle and authors (as fields)',
            })}
            <div className="qw-menu-sep" />
            {item('Appears on a click', () => c.toggleBuild('fragment'), { title: 'Wrap the paragraph or list in ::: {.fragment} (again to remove). Reveal.js only: PowerPoint and PDF show it at once.' })}
            {item('List one item at a time', () => c.toggleBuild('incremental'), { title: 'Wrap the list in ::: {.incremental} (again to remove). Reveal.js only.' })}
            <div className="qw-menu-sep" />
            {item('Two columns', () => c.insertColumns(), { title: ':::: columns with two columns, 50% each (PowerPoint: the Two Content layout)' })}
            {item('Speaker notes', () => (c.store.get().mode === 'source' ? c.insertNotes(level) : focusNotes()), { title: "The slide's ::: notes, in the notes pane under the slide (in Source: added at the slide's end)" })}
            <div className="qw-menu-sep" />
            {item('Slide settings…', () => {
              c.store.set({ leftTab: 'template' });
              setPanes({ left: true });
            }, { title: 'Styles > Current slide: transition, background and other settings of the slide shown' })}
          </>
        );
      }}
    </Menu>
  );
}

function FileMenu() {
  const c = useController();
  const hasDoc = useAppState((s) => !!s.payload);
  const deck = useAppState((s) => isDeck(s.payload?.meta as Record<string, unknown> | undefined));
  const saveState = useAppState((s) => s.saveState);
  const [busy, setBusy] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentDoc[] | null>(null);
  const [code, setCode] = useState<CodeInfo | null>(null);
  const loadCode = () => api.codeInfo().then(setCode, () => setCode(null));
  const toggleRunCode = () => {
    if (code) void api.patchCode({ exportRunsCode: !code.settings.exportRunsCode }).then(setCode, (e) => c.toast(e instanceof Error ? e.message : String(e)));
  };
  const run = async (format: ExportFormat, trackChanges = false) => {
    setBusy(format);
    try {
      await c.flush();
      const res = await api.exportDoc({ format, trackChanges });
      // Desktop app: open the file itself (a .docx in Word, a PDF in its viewer); browser: the download URL.
      if (res.ok && desktop && res.outputPath) await desktop.openPath(res.outputPath);
      else if (res.ok && res.url) window.open(res.url, '_blank', 'noopener');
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
        const item = (label: React.ReactNode, fn: () => void, opts: { disabled?: boolean; hint?: string; title?: string; key?: string } = {}) => (
          <button
            key={opts.key ?? String(label)}
            title={opts.title}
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
            <Sub label="New">
              {item('New document…', () => openFileDialog('new'))}
              {item('New presentation…', () => openTemplateGallery({ kind: 'slides' }))}
              {item('New from template…', () => openTemplateGallery())}
            </Sub>
            {item('Open…', () => openFileDialog('open'))}
            <Sub label="Open recent" onOpen={() => api.fsRecent().then((r) => setRecent(r.recent)).catch(() => setRecent([]))}>
              {recent === null && <span className="qw-menu-note">Loading…</span>}
              {recent?.length === 0 && <span className="qw-menu-note">No recent documents</span>}
              {/* A document is a folder: listed by its folder's name, with the folder that is in. */}
              {recent?.slice(0, 12).map((r) => item(r.label ?? r.name, () => void openPath(c, r.path).catch((e) => c.toast(e instanceof Error ? e.message : String(e))), { hint: r.where ?? r.path, title: r.path, key: r.path }))}
            </Sub>
            <div className="qw-menu-sep" />
            {item('Save', () => void c.flush().catch(() => {}), { disabled: !hasDoc, hint: 'Ctrl+S' })}
            <span className="qw-menu-note">{hasDoc ? saveLabel : ''}</span>
            {item('Save a copy as…', () => openFileDialog('saveas'), { disabled: !hasDoc })}
            {item('Save as template…', () => openSaveAsTemplate())}
            {item('Move to its own folder', () => void moveToOwnFolder(c).catch((e) => c.toast(e instanceof Error ? e.message : String(e))), { disabled: !hasDoc })}
            {item('Apply template…', () => openApplyTemplate(), { disabled: !hasDoc })}
            {item('Styles…', () => openTemplateEditor(c), { disabled: !hasDoc })}
            {item('Document statistics…', () => openStats(), { disabled: !hasDoc })}
            <Sub label="Export" disabled={!hasDoc} onOpen={() => void loadCode()}>
              {code?.engine && !code.disabledByDocument && (
                <>
                  <button
                    role="menuitemcheckbox"
                    aria-checked={code.settings.exportRunsCode}
                    title="Quarto runs the document's code chunks and puts their output in the exported file. Interpreters: Settings > Code."
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={toggleRunCode}
                  >
                    <span className="qw-menu-check">{code.settings.exportRunsCode ? '✓' : ''}</span>
                    Run {code.languages.map((l) => (l === 'r' ? 'R' : l === 'python' ? 'Python' : l)).join(', ')} code
                  </button>
                  <div className="qw-menu-sep" />
                </>
              )}
              {(deck
                ? ([
                    ['Slides (Reveal.js)', 'html', false],
                    ['PowerPoint', 'pptx', false],
                    ['PDF', 'pdf', false],
                  ] as const)
                : ([
                    ['PDF', 'pdf', false],
                    ['Word', 'docx', false],
                    ['Word with tracked changes', 'docx', true],
                    ['HTML', 'html', false],
                  ] as const)
              ).map(([label, f, tc]) => item(label, () => void run(f, tc), { disabled: !!busy }))}
            </Sub>
            <div className="qw-menu-sep" />
            {item('Commit changes…', () => openGitDialog('commit'), { disabled: !hasDoc })}
            {item('Sync', () => void startSync(c), { disabled: !hasDoc, hint: 'fetch, merge, push' })}
            {item('Clone repository…', () => openGitDialog('clone'))}
            <div className="qw-menu-sep" />
            {item('Show in folder', () => void revealDocument(c), { disabled: !hasDoc })}
            {item('Close document', () => void closeDocument(c).catch((e) => c.toast(e instanceof Error ? e.message : String(e))), { disabled: !hasDoc })}
            <div className="qw-menu-sep" />
            {item('Getting Started guide', () => void openGuide(c).catch((e) => c.toast(e instanceof Error ? e.message : String(e))), {
              title: 'Open a fresh editable copy of the Getting Started guide',
            })}
            {item('Writing memory…', () => openSettings('memory'))}
            {item('Settings…', () => openSettings('editor'))}
            {item('Quit QWrite', () => void quitApp(c))}
          </>
        );
      }}
    </Menu>
  );
}

/** Panes and page-view options (the source-mode options are in Settings > Editor). */
function ViewMenu() {
  const left = usePanes((p) => p.left);
  const right = usePanes((p) => p.right);
  return (
    <Menu label="View" title="Panes and page view options">
      {(close) => (
        <>
          <div className="qw-menu-head">Panes</div>
          <button role="menuitemcheckbox" aria-checked={left} onMouseDown={(e) => e.preventDefault()} onClick={() => setPanes({ left: !left })}>
            <span className="qw-menu-check">{left ? '✓' : ''}</span>Outline and details (left)
          </button>
          <button role="menuitemcheckbox" aria-checked={right} onMouseDown={(e) => e.preventDefault()} onClick={() => setPanes({ right: !right })}>
            <span className="qw-menu-check">{right ? '✓' : ''}</span>Review and source control (right)
          </button>
          <ProofMenuItem />
          <div className="qw-menu-sep" />
          <PageMenuItems />
          {menuItem(close)('Source mode options…', () => openSettings('editor'), { title: 'Colours, font size, line numbers, soft wrap, Vim (Settings > Editor)' })}
        </>
      )}
    </Menu>
  );
}

/** A menu entry that closes its menu, then runs. */
const menuItem =
  (close: () => void) =>
  (label: string, fn: () => void, opts: { disabled?: boolean; hint?: string; title?: string } = {}) => (
    <button
      key={label}
      disabled={opts.disabled}
      title={opts.title}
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

export { tocEnabled };

export function Toolbar({ editor }: { editor: Editor | null }) {
  const c = useController();
  const mode = useAppState((s) => s.mode);
  const name = useAppState((s) => s.payload?.name ?? '');
  const docPath = useAppState((s) => s.payload?.path ?? '');
  const pagePrefs = usePagePrefs(docPath);
  const meta = useAppState((s) => s.payload?.meta);
  const ready = useAppState((s) => !!s.payload);
  // In source mode the derived data is from the last visual session; the source command checks the text itself.
  const hasRefs = useAppState((s) => s.mode === 'visual' && s.derived.refsPos !== null);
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
  const inTitle = useStore(titleUi, (s) => s.focused) && !source;
  const style = inTitle ? 'title' : source ? sf.style : (f?.style ?? '0');
  /** Insert > Title: the title field at the top of the page (front matter `title:`), focused. */
  const insertTitle = () => {
    if (source) {
      // No title field in source mode: add a placeholder title to the front matter (edit it there).
      if (meta?.title == null) void c.saveFrontMatter({ title: 'Title' }, []).catch((e) => c.toast(e instanceof Error ? e.message : String(e)));
      else c.toast('The document already has a title (front matter title:).');
      return;
    }
    // On a qwrite template the title is printed only where the text has it: a title block.
    if (!isDeck(meta as Record<string, unknown> | undefined) && usesQwriteStyles(meta as Record<string, unknown> | undefined)) {
      void c.insertTitleBlock();
      return;
    }
    requestTitle();
  };
  const applyParaStyle = (id: string) => {
    const p = parseStyleId(id);
    if (source) {
      if (p.kind === 'heading') c.sourceView?.run(setHeadingStyle(p.level, p.unnumbered));
      else if (p.kind === 'note') c.sourceView?.run(wrapTableNote());
      else if (p.kind === 'doc-title') c.sourceView?.run(setTitleSpan(p.part === 'subtitle' ? 'tb-subtitle' : 'tb-title'));
      else if (p.kind === 'normal') c.sourceView?.run(sf.level === 0 && sf.style === 'note' ? unwrapTableNote() : setHeading(0));
      return;
    }
    if (!editor) return;
    const tr = applyStyle(editor.state, id);
    if (tr) editor.view.dispatch(tr.scrollIntoView());
    editor.view.focus();
  };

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
  const insertImage = () => c.store.set({ dialog: 'figure' });
  const pageBreakKey = isMac ? '⌘↵' : 'Ctrl+Enter';
  // On a qwrite template the table of contents is a ::: {.toc-here} div placed in the text (Quarto's toc: is not printed).
  const placedToc = !isDeck(meta as Record<string, unknown> | undefined) && usesQwriteStyles(meta as Record<string, unknown> | undefined);
  const tocPlaced = useAppState((s) => s.mode === 'visual' && s.derived.tocPos !== null);
  const hasToc = placedToc ? tocPlaced : tocEnabled(meta as Record<string, unknown> | undefined);
  /** Table of contents: placed at the cursor (qwrite template); else turn it on (toc: true), or go to it when it is on. */
  const tocAction = () => {
    if (placedToc) {
      c.insertToc();
      return;
    }
    if (!hasToc) {
      void c.saveFrontMatter({ toc: true }, []).catch((e) => c.toast(e instanceof Error ? e.message : String(e)));
      return;
    }
    if (source) {
      c.toast('The table of contents is on (front matter toc: true). Quarto puts it after the title.');
      return;
    }
    const el = document.querySelector('.qw-toc');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else c.toast('The table of contents appears once the document has headings.');
  };
  const v = (k: keyof NonNullable<typeof f>) => !source && !!f && !!f[k];
  const align: Align = source ? sf.align : (f?.align ?? 'left');
  /** Left / Centre / Right: on a selected table aligns the table on the page; otherwise aligns the selected paragraphs. */
  const alignTo = (a: Align) => () => {
    if (source) {
      c.sourceView?.run(setSourceAlign(a));
      return;
    }
    if (!editor) return;
    if ((editor.state.selection as { node?: { type: { name: string } } }).node?.type.name === 'qwTable') {
      setTableAlign(a)(editor.state, editor.view.dispatch);
      editor.view.focus();
      return;
    }
    const tr = setAlign(editor.state, a);
    if (tr) editor.view.dispatch(tr);
    editor.view.focus();
  };
  const rightOpen = usePanes((p) => p.right);
  const fields = metaKeys(meta);
  const deck = isDeck(meta as Record<string, unknown> | undefined);

  return (
    <div className="qw-toolbar">
      {/* On Windows the desktop app draws its own title bar: this row is it, with Windows'
          minimise / maximise / close buttons laid over its right end. */}
      <div className={desktop?.platform === 'win32' ? 'qw-titlebar qw-titlebar-window' : 'qw-titlebar'}>
        <div className="qw-title-left">
          <img className="qw-app-mark" src="./favicon.png" alt="" aria-hidden />
          <div className="qw-tb-menus">
            <FileMenu />
            <ViewMenu />
            <Menu label="Insert" disabled={!on}>
              {(close) => {
                const item = menuItem(close);
                return (
                  <>
                    {item('Title', () => insertTitle())}
                    {!deck && item('Table of contents', tocAction, { hint: hasToc && placedToc ? '— go to existing' : undefined, title: placedToc ? 'The table of contents here (::: {.toc-here}), generated from the headings' : 'Add a table of contents (front matter toc: true)' })}
                    {!deck && item(hasRefs ? 'Reference list' : 'Reference list here', () => c.insertRefs(), { hint: hasRefs ? '— go to existing' : undefined })}
                    <div className="qw-menu-sep" />
                    {item('Image / figure…', insertImage)}
                    {item('Table…', openInsertTable)}
                    {item('Display equation', () => c.insertMath(true))}
                    {item('Inline math', () => c.insertMath(false))}
                    <div className="qw-menu-sep" />
                    {CALLOUT_TYPES.map((t) => item(`Callout: ${t}`, () => c.insertCallout(t)))}
                    <div className="qw-menu-sep" />
                    {item('Code block', () => c.insertCodeBlock())}
                    {item('Horizontal rule', () => c.insertRule())}
                    {item('Two columns', () => c.insertColumns(), { title: ':::: columns with two columns, 50% each' })}
                    {deck
                      ? item('New slide', () => c.insertSlide(deckSlideLevel(meta as Record<string, unknown> | undefined)))
                      : item('Page break', () => c.insertPageBreak(), { hint: source ? undefined : pageBreakKey })}
                    <div className="qw-menu-sep" />
                    {item('Line block (verse, addresses)', () => c.insertLineBlock())}
                    {item('Definition list', () => c.insertDefinitionList())}
                    <div className="qw-menu-sep" />
                    <Sub label="Metadata field" disabled={!fields.length}>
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
                  </>
                );
              }}
            </Menu>
            {deck && <SlideMenu disabled={!on} />}
            <Menu label="References" disabled={!on}>
              {(close) => {
                const item = menuItem(close);
                const err = (e: unknown) => c.toast(e instanceof Error ? e.message : String(e));
                return (
                  <>
                    {item('Citation…', () => c.store.set({ dialog: 'cite' }))}
                    {item('Cross-reference…', () => c.store.set({ dialog: 'xref' }))}
                    {item('Footnote', () => c.insertFootnote())}
                    <div className="qw-menu-sep" />
                    {item(hasRefs ? 'Reference list' : 'Reference list here', () => c.insertRefs(), {
                      hint: hasRefs ? '— go to existing' : undefined,
                      title: hasRefs ? 'The document already has a reference list div (::: {#refs}): go to it' : 'Place the reference list here, with its heading (::: {#refs}), instead of at the end of the document',
                    })}
                    {item('Table of contents', tocAction, {
                      hint: placedToc ? (hasToc ? '— go to existing' : '— here') : hasToc ? (source ? '— on' : '— go to existing') : '— add',
                      title: placedToc
                        ? 'The table of contents at the cursor (::: {.toc-here}), generated from the headings'
                        : hasToc
                        ? 'The document has a table of contents (front matter toc: true), generated from the headings after the title: go to it'
                        : 'Add a table of contents (front matter toc: true). Quarto puts it after the title, generated from the headings.',
                    })}
                    {hasToc &&
                      placedToc &&
                      item('Remove table of contents', () => c.removeToc())}
                    {hasToc &&
                      !placedToc &&
                      item('Remove table of contents', () => void c.saveFrontMatter({}, ['toc']).catch(err), {
                        disabled: meta?.toc === undefined,
                        title: meta?.toc === undefined ? 'The table of contents is set under format: in the front matter: remove it there' : 'Remove toc: from the front matter',
                      })}
                    <div className="qw-menu-sep" />
                    {item('Link / URL…', linkAction, { hint: isMac ? '⌘K' : 'Ctrl+K' })}
                  </>
                );
              }}
            </Menu>
            <TableMenu editor={editor} />
          </div>
        </div>
        <div className="qw-title-line">
          <span className="qw-docname" title={name}>
            {name || COPY.appName}
          </span>
          {ready && <SaveIndicator />}
        </div>
        <div className="qw-title-right">
          <button className="qw-tb-btn qw-tb-icon qw-settings-btn" title={COPY.toolbar.settingsTitle} aria-label={COPY.toolbar.settingsTitle} onMouseDown={(e) => e.preventDefault()} onClick={() => openSettings('editor')}>
            <Settings aria-hidden />
          </button>
          {ready && (
            <>
              <div className="qw-mode-toggle" role="group" aria-label={COPY.toolbar.modeAria}>
                <button className={mode === 'visual' ? 'is-active' : ''} disabled={!ready} title={mode === 'source' ? `Switch to Visual (${modeKeyHint})` : undefined} onClick={() => void c.setMode('visual')}>
                  {COPY.toolbar.visualEditor}
                </button>
                <button className={mode === 'source' ? 'is-active' : ''} disabled={!ready} title={mode === 'visual' ? `Switch to Source (${modeKeyHint})` : undefined} onClick={() => void c.setMode('source')}>
                  {COPY.toolbar.sourceEditor}
                </button>
              </div>
              <ProofToggle disabled={!ready} />
            </>
          )}
        </div>
      </div>
      {ready && <div className="qw-formatbar">
        <ToolbarStrip>
        <div className="qw-tb-group">
          <Btn title="Undo (Ctrl+Z)" disabled={!on || !(source ? sf.canUndo : f?.canUndo)} onClick={() => (source ? c.sourceView?.undo() : chain().undo().run())}>
            <Undo2 aria-hidden />
          </Btn>
          <Btn title="Redo (Ctrl+Y)" disabled={!on || !(source ? sf.canRedo : f?.canRedo)} onClick={() => (source ? c.sourceView?.redo() : chain().redo().run())}>
            <Redo2 aria-hidden />
          </Btn>
        </div>
        <div className="qw-tb-group">
          <select
            className="qw-style-select"
            value={style}
            disabled={!on && !inTitle}
            title={inTitle ? 'Paragraph style (the title is the front matter title: field)' : 'Paragraph style'}
            onBlur={() => titleUi.set({ focused: false })}
            onChange={(e) => {
              const id = e.target.value;
              if (inTitle || id === 'title') {
                // Styles do not apply to the title: back to it.
                titleUi.set({ focused: false });
                return;
              }
              applyParaStyle(id);
            }}
          >
            <option value="0">{styleLabel('0')}</option>
            {!deck && (
              <>
                <option value="tb-title">{styleLabel('tb-title')}</option>
                <option value="tb-subtitle">{styleLabel('tb-subtitle')}</option>
              </>
            )}
            {STYLES.filter((id) => id !== '0').map((id) => (
              <option key={id} value={id}>
                {styleLabel(id)}
              </option>
            ))}
            <optgroup label="Unnumbered">
              {UNNUMBERED_STYLES.map((id) => (
                <option key={id} value={id}>
                  {styleLabel(id)}
                </option>
              ))}
            </optgroup>
            <option value="note">{styleLabel('note')}</option>
            {![...STYLES, ...UNNUMBERED_STYLES, 'note', 'tb-title', 'tb-subtitle'].includes(style) && <option value={style}>{styleLabel(style)}</option>}
          </select>
        </div>
        <div className="qw-tb-group">
          <Btn title="Bold (Ctrl+B)" disabled={!on} active={v('bold')} onClick={inline('bold', () => chain().toggleBold().run())}>
            <Bold aria-hidden />
          </Btn>
          <Btn title="Italic (Ctrl+I)" disabled={!on} active={v('italic')} onClick={inline('italic', () => chain().toggleItalic().run())}>
            <Italic aria-hidden />
          </Btn>
          <Btn title="Underline (Ctrl+U)" disabled={!on} active={v('underline')} onClick={inline('underline', () => chain().toggleUnderline().run())}>
            <Underline aria-hidden />
          </Btn>
          <Btn title="Code (Ctrl+E)" disabled={!on} active={v('code')} onClick={inline('code', () => chain().toggleCode().run())}>
            <Code aria-hidden />
          </Btn>
          <Btn title="Superscript (Ctrl+.)" disabled={!on} active={v('sup')} onClick={inline('sup', () => chain().toggleMark('superscript').run())}>
            <Superscript aria-hidden />
          </Btn>
          <Btn title="Subscript (Ctrl+,)" disabled={!on} active={v('sub')} onClick={inline('sub', () => chain().toggleMark('subscript').run())}>
            <Subscript aria-hidden />
          </Btn>
        </div>
        <div className="qw-tb-group">
          <Btn title="Bulleted list" disabled={!on} active={v('bullet')} onClick={() => act(() => chain().toggleBulletList().run(), toggleList('bullet'))}>
            <List aria-hidden />
          </Btn>
          <Btn title="Numbered list" disabled={!on} active={v('ordered')} onClick={() => act(() => chain().toggleOrderedList().run(), toggleList('ordered'))}>
            <ListOrdered aria-hidden />
          </Btn>
          <Btn title="Decrease indent (Shift+Tab)" disabled={!on} onClick={() => act(() => chain().liftListItem('listItem').run(), outdent())}>
            <ListIndentDecrease aria-hidden />
          </Btn>
          <Btn title="Increase indent (Tab)" disabled={!on} onClick={() => act(() => chain().sinkListItem('listItem').run(), indent())}>
            <ListIndentIncrease aria-hidden />
          </Btn>
        </div>
        <div className="qw-tb-group">
          <Btn title="Align left" disabled={!on} active={on && align === 'left'} onClick={alignTo('left')}>
            <AlignLeft aria-hidden />
          </Btn>
          <Btn title="Centre (::: {.center})" disabled={!on} active={on && align === 'center'} onClick={alignTo('center')}>
            <AlignCenter aria-hidden />
          </Btn>
          <Btn title="Align right (::: {.right})" disabled={!on} active={on && align === 'right'} onClick={alignTo('right')}>
            <AlignRight aria-hidden />
          </Btn>
          <Btn title="Block quote" disabled={!on} active={v('quote')} onClick={() => act(() => chain().toggleBlockquote().run(), toggleQuote())}>
            <TextQuote aria-hidden />
          </Btn>
          <Btn
            title="Show formatting marks (paragraph marks, page breaks, labels, fields, headers/footers)"
            disabled={!ready || source}
            active={!source && pagePrefs.formattingMarks}
            onClick={() => setPagePrefs(docPath, { formattingMarks: !pagePrefs.formattingMarks })}
          >
            <Pilcrow aria-hidden />
          </Btn>
        </div>
        <div className="qw-tb-group">
          <Btn title="Image / figure" disabled={!on} onClick={insertImage}>
            <ImagePlus aria-hidden />
          </Btn>
          <Btn title="Table" disabled={!on} onClick={openInsertTable}>
            <Table aria-hidden />
          </Btn>
          <Btn title="Code block" disabled={!on} onClick={() => c.insertCodeBlock()}>
            <SquareCode aria-hidden />
          </Btn>
          <Btn title="Two columns (drag the line between them to resize)" disabled={!on} onClick={() => c.insertColumns()}>
            <Columns2 aria-hidden />
          </Btn>
          {deck ? (
            <Btn title="New slide" disabled={!on} onClick={() => c.insertSlide(deckSlideLevel(meta as Record<string, unknown> | undefined))}>
              <GalleryVerticalEnd aria-hidden />
            </Btn>
          ) : (
            <Btn title={source ? 'Page break' : `Page break (${pageBreakKey})`} disabled={!on} onClick={() => c.insertPageBreak()}>
              <PageBreakIcon aria-hidden />
            </Btn>
          )}
          <Btn title="Equation" disabled={!on} onClick={() => c.insertMath(true)}>
            <Equal aria-hidden />
          </Btn>
          <Btn title={`Link / URL (${isMac ? '⌘K' : 'Ctrl+K'})`} disabled={!on} active={v('link')} onClick={linkAction}>
            <Link aria-hidden />
          </Btn>
          <Btn title="Citation" disabled={!on} onClick={() => c.store.set({ dialog: 'cite' })}>
            <BookOpenCheck aria-hidden />
          </Btn>
        </div>
        </ToolbarStrip>
        {/* Review controls sit over the right pane, which shows the changes and comments they act on. */}
        <div className={`qw-tb-review${rightOpen ? ' is-over-pane' : ''}`}>
          <ReviewToolbar />
        </div>
      </div>}
    </div>
  );
}
