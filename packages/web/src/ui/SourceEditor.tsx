import { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo, undoDepth, redoDepth } from '@codemirror/commands';
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { vim, Vim } from '@replit/codemirror-vim';
import { useController } from './context';
import { sourceLanguage } from '../source/language';
import { misspeltAt, quartoDecorations, quartoTheme, sourceSpellcheck } from '../source/quarto';
import { commentClick, hiddenComments } from '../source/hideComments';
import { schemeById } from '../source/themes';
import { sourcePrefs } from '../source/prefs';
import { headingLevel, insertLink, sourceAlign, sourceStyle, wrapInline, type SourceCommand } from '../source/commands';
import { NO_SOURCE_FMT, sourceFmt, sourceTick } from '../source/state';
import { citeExtensions, setCiteContext, type CiteContext } from '../source/cite';
import type { AppState } from '../state/app';
import type { DocController } from '../editor/controller';
import { cmFind, cmFindTarget } from '../find/cmFind';
import { registerFindTarget, unregisterFindTarget } from '../find/store';

/** CodeMirror's search keys, less the ones the app's find bar takes (Ctrl+F, F3, Ctrl+G and their Shift forms). */
const FIND_BAR_KEYS = new Set(['Mod-f', 'F3', 'Shift-F3', 'Mod-g', 'Shift-Mod-g']);
const editorSearchKeys = searchKeymap.filter((b) => !b.key || !FIND_BAR_KEYS.has(b.key));

/** What source-mode citation help needs from the app (state, and the Zotero search / import). */
const citeContextOf = (c: DocController): CiteContext => {
  const s: AppState = c.store.get();
  return {
    bib: s.bib,
    xrefs: s.derived.xrefs,
    loaded: s.bibFiles.length > 0,
    searchLibrary: (q) => c.searchLibrary(q),
    importFromLibrary: (id) => c.importFromLibrary(id),
  };
};

/** Search panel: follow the scheme's colours instead of the light default. */
const searchTheme = EditorView.baseTheme({
  '.cm-panels': { background: 'inherit', color: 'inherit', fontFamily: 'var(--qw-ui-font, system-ui, sans-serif)' },
  '.cm-panels-top': { borderBottom: '1px solid rgba(128,128,128,0.4)' },
  '.cm-panel.cm-search': { padding: '6px 28px 6px 8px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': { background: 'transparent', color: 'inherit', border: '1px solid rgba(128,128,128,0.45)', borderRadius: '3px' },
  '.cm-panel.cm-search button': { backgroundImage: 'none', cursor: 'pointer' },
  '.cm-panel.cm-search button:hover': { background: 'rgba(128,128,128,0.2)' },
  '.cm-panel.cm-search label': { fontSize: '90%' },
});

/** Source mode: the whole .qmd in CodeMirror 6. */
export function SourceEditor({ active = true }: { active?: boolean }) {
  const c = useController();
  const host = useRef<HTMLDivElement>(null);
  /** Hooks into the view for the activation effect below (the view itself lives as long as the component). */
  const life = useRef<{ activate: () => void; deactivate: () => void } | null>(null);

  useEffect(() => {
    if (!host.current) return;
    let applyingRemote = false;
    const scheme = new Compartment();
    const numbers = new Compartment();
    const wrap = new Compartment();
    const vimC = new Compartment();
    const spell = new Compartment();
    const hide = new Compartment();
    // :w saves now (otherwise autosave only)
    Vim.defineEx('write', 'w', () => void c.flush().catch(() => {}));
    const prefsExt = () => {
      const p = sourcePrefs.get();
      return {
        scheme: schemeById(p.scheme).extension,
        numbers: p.lineNumbers ? lineNumbers() : [],
        wrap: p.wrap ? EditorView.lineWrapping : [],
        vim: p.vim ? vim() : [],
        spell: sourceSpellcheck(p.spellcheck),
        hide: hiddenComments(p.hideComments),
      };
    };
    const run = (view: EditorView, cmd: SourceCommand) => {
      const spec = cmd(view.state);
      if (spec) view.dispatch(spec);
      view.focus();
      return true;
    };
    const publish = (state: EditorState) => {
      const next = { level: headingLevel(state), style: sourceStyle(state), align: sourceAlign(state), canUndo: undoDepth(state) > 0, canRedo: redoDepth(state) > 0 };
      const cur = sourceFmt.get();
      if (cur.level !== next.level || cur.style !== next.style || cur.align !== next.align || cur.canUndo !== next.canUndo || cur.canRedo !== next.canRedo) sourceFmt.set(next);
      sourceTick.set({ n: sourceTick.get().n + 1, cursor: state.selection.main.head });
    };
    const makeState = (doc: string, anchor: number) => {
      const first = prefsExt();
      return EditorState.create({
        doc,
        selection: { anchor: Math.min(anchor, doc.length) },
        extensions: [
          vimC.of(first.vim), // before the other keymaps
          numbers.of(first.numbers),
          history(),
          search({ top: true }),
          highlightSelectionMatches(),
          cmFind(),
          searchTheme,
          drawSelection(),
          highlightActiveLine(),
          sourceLanguage(),
          scheme.of(first.scheme),
          quartoTheme,
          quartoDecorations,
          spell.of(first.spell),
          hide.of(first.hide),
          commentClick.of((id) => {
            c.store.set({ sideTab: 'comments' });
            c.review.activateThread(id, false);
          }),
          citeExtensions(citeContextOf(c)),
          wrap.of(first.wrap),
          keymap.of([
            { key: 'Mod-b', run: (v) => run(v, wrapInline('bold')) },
            { key: 'Mod-i', run: (v) => run(v, wrapInline('italic')) },
            { key: 'Mod-u', run: (v) => run(v, wrapInline('underline')) },
            { key: 'Mod-e', run: (v) => run(v, wrapInline('code')) },
            { key: 'Mod-k', run: (v) => run(v, insertLink('https://')) },
            ...editorSearchKeys,
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !applyingRemote) c.onSourceChange(u.state.doc.toString());
            if (u.docChanged || u.selectionSet) publish(u.state);
          }),
        ],
      });
    };
    const el = host.current;
    const setFontSize = () => (el.style.fontSize = `${sourcePrefs.get().fontSize}px`);
    setFontSize();
    const view = new EditorView({ parent: el, state: makeState(c.sourceText, c.sourceCursor) });
    const findTarget = cmFindTarget(view);
    const offPrefs = sourcePrefs.subscribe(() => {
      const p = prefsExt();
      setFontSize();
      view.dispatch({ effects: [scheme.reconfigure(p.scheme), numbers.reconfigure(p.numbers), wrap.reconfigure(p.wrap), vimC.reconfigure(p.vim), spell.reconfigure(p.spell), hide.reconfigure(p.hide)] });
      view.requestMeasure();
    });
    // The bibliography or the labels changed: completions, hover cards and missing-key marks follow.
    let citeCtx = citeContextOf(c);
    const offStore = c.store.subscribe(() => {
      const next = citeContextOf(c);
      if (next.bib === citeCtx.bib && next.xrefs === citeCtx.xrefs && next.loaded === citeCtx.loaded) return;
      citeCtx = next;
      view.dispatch({ effects: setCiteContext.of(next) });
    });
    const handle: NonNullable<typeof c.sourceView> = {
      getCursor: () => view.state.selection.main.head,
      setText: (text, keepCursor) => {
        const head = view.state.selection.main.head;
        applyingRemote = true;
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
          selection: keepCursor ? { anchor: Math.min(head, text.length) } : undefined,
        });
        applyingRemote = false;
      },
      run: (cmd) => run(view, cmd),
      undo: () => {
        undo(view);
        view.focus();
      },
      redo: () => {
        redo(view);
        view.focus();
      },
      selectionText: () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
      goTo: (pos) => {
        const at = Math.min(pos, view.state.doc.length);
        view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'start', yMargin: 60 }) });
        view.focus();
      },
      misspeltAt: (x, y) => {
        const pos = view.posAtCoords({ x, y }, false);
        return misspeltAt(view, pos);
      },
      replace: (from, to, text) => {
        view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.spell' });
        view.focus();
      },
    };
    life.current = {
      // Shown (again): the view is kept while Visual mode is up, so catch it up with the controller's
      // text (a no-op when nothing changed) and put the cursor where the visual selection was.
      activate: () => {
        const text = c.sourceText;
        const cur = view.state.doc;
        const same = cur.length === text.length && cur.toString() === text;
        const anchor = Math.min(c.sourceCursor, text.length);
        // New text: start a fresh state (so Undo cannot reach back into edits of the old text).
        if (!same) view.setState(makeState(text, anchor));
        view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'start', yMargin: 80 }) });
        publish(view.state);
        c.sourceView = handle;
        registerFindTarget('source', findTarget);
        view.focus();
      },
      deactivate: () => {
        c.sourceView = null;
        unregisterFindTarget('source', findTarget);
        sourceFmt.set(NO_SOURCE_FMT);
      },
    };
    return () => {
      offPrefs();
      offStore();
      life.current = null;
      c.sourceView = null;
      unregisterFindTarget('source', findTarget);
      sourceFmt.set(NO_SOURCE_FMT);
      view.destroy();
    };
  }, [c]);

  useEffect(() => {
    if (!active) return;
    life.current?.activate();
    return () => life.current?.deactivate();
  }, [active, c]);

  return <div className="qw-source" ref={host} />;
}
