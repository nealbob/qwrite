import { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { useController } from './context';

/** Source mode: the whole .qmd in CodeMirror 6. */
export function SourceEditor() {
  const c = useController();
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!host.current) return;
    let applyingRemote = false;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: c.sourceText,
        selection: { anchor: Math.min(c.sourceCursor, c.sourceText.length) },
        extensions: [
          lineNumbers(),
          history(),
          drawSelection(),
          highlightActiveLine(),
          markdown(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          EditorView.lineWrapping,
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !applyingRemote) c.onSourceChange(u.state.doc.toString());
          }),
        ],
      }),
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
    };
    return () => {
      c.sourceView = null;
      view.destroy();
    };
  }, [c]);

  return <div className="qw-source" ref={host} />;
}
