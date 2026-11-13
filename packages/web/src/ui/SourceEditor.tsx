import { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo, undoDepth, redoDepth } from '@codemirror/commands';
import { useController } from './context';
import { sourceLanguage } from '../source/language';
import { quartoDecorations, quartoTheme } from '../source/quarto';
import { schemeById } from '../source/themes';
import { sourcePrefs } from '../source/prefs';
import { headingLevel, insertLink, wrapInline, type SourceCommand } from '../source/commands';
import { NO_SOURCE_FMT, sourceFmt } from '../source/state';

/** Source mode: the whole .qmd in CodeMirror 6. */
export function SourceEditor() {
  const c = useController();
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!host.current) return;
    let applyingRemote = false;
    const scheme = new Compartment();
    const numbers = new Compartment();
    const wrap = new Compartment();
    const prefsExt = () => {
      const p = sourcePrefs.get();
      return { scheme: schemeById(p.scheme).extension, numbers: p.lineNumbers ? lineNumbers() : [], wrap: p.wrap ? EditorView.lineWrapping : [] };
    };
    const first = prefsExt();
    const run = (view: EditorView, cmd: SourceCommand) => {
      const spec = cmd(view.state);
      if (spec) view.dispatch(spec);
      view.focus();
      return true;
    };
    const publish = (state: EditorState) => {
      const next = { level: headingLevel(state), canUndo: undoDepth(state) > 0, canRedo: redoDepth(state) > 0 };
      const cur = sourceFmt.get();
      if (cur.level !== next.level || cur.canUndo !== next.canUndo || cur.canRedo !== next.canRedo) sourceFmt.set(next);
    };
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: c.sourceText,
        selection: { anchor: Math.min(c.sourceCursor, c.sourceText.length) },
        extensions: [
          numbers.of(first.numbers),
          history(),
          drawSelection(),
          highlightActiveLine(),
          sourceLanguage(),
          scheme.of(first.scheme),
          quartoTheme,
          quartoDecorations,
          wrap.of(first.wrap),
          keymap.of([
            { key: 'Mod-b', run: (v) => run(v, wrapInline('bold')) },
            { key: 'Mod-i', run: (v) => run(v, wrapInline('italic')) },
            { key: 'Mod-u', run: (v) => run(v, wrapInline('underline')) },
            { key: 'Mod-e', run: (v) => run(v, wrapInline('code')) },
            { key: 'Mod-k', run: (v) => run(v, insertLink('https://')) },
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !applyingRemote) c.onSourceChange(u.state.doc.toString());
            if (u.docChanged || u.selectionSet) publish(u.state);
          }),
        ],
      }),
    });
    publish(view.state);
    const offPrefs = sourcePrefs.subscribe(() => {
      const p = prefsExt();
      view.dispatch({ effects: [scheme.reconfigure(p.scheme), numbers.reconfigure(p.numbers), wrap.reconfigure(p.wrap)] });
    });
    view.dispatch({ effects: EditorView.scrollIntoView(Math.min(c.sourceCursor, c.sourceText.length), { y: 'start', yMargin: 80 }) });
    view.focus();
    c.sourceView = {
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
    };
    return () => {
      offPrefs();
      c.sourceView = null;
      sourceFmt.set(NO_SOURCE_FMT);
      view.destroy();
    };
  }, [c]);

  return <div className={`qw-source`} ref={host} />;
}
