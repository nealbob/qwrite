import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import { useAppState } from '../../ui/context';
import { lookupMeta, metaKeyOf, parseShortcode } from '../../pandoc/shortcode';

/**
 * A Quarto shortcode as an inline, non-editable chip. `{{< meta key >}}` shows
 * the current value from the front matter (muted key when unset); any other
 * shortcode shows its text.
 */
export function ShortcodeView(props: NodeViewProps) {
  const text = String(props.node.attrs.text ?? '');
  const key = metaKeyOf(text);
  const meta = useAppState((s) => s.payload?.meta);
  const value = key !== null ? lookupMeta(meta, key) : null;
  const select = () => {
    const pos = props.getPos();
    if (typeof pos !== 'number') return;
    const { view } = props.editor;
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    view.focus();
  };
  const isBreak = parseShortcode(text).name === 'pagebreak';
  const remove = (e: { preventDefault(): void; stopPropagation(): void }) => {
    e.preventDefault();
    e.stopPropagation();
    const pos = props.getPos();
    if (typeof pos !== 'number') return;
    const { view } = props.editor;
    const $p = view.state.doc.resolve(pos);
    const para = $p.parent;
    // Remove the whole paragraph when the chip is all it holds; otherwise just the chip.
    const tr = para.childCount === 1 && $p.depth === 1
      ? view.state.doc.childCount === 1
        ? view.state.tr.replaceWith($p.before(1), $p.after(1), view.state.schema.nodes.paragraph.create())
        : view.state.tr.delete($p.before(1), $p.after(1))
      : view.state.tr.delete(pos, pos + props.node.nodeSize);
    view.dispatch(tr);
    view.focus();
  };
  let cls = 'qw-shortcode';
  let shown = text;
  let title = text;
  if (key !== null) {
    cls += ' qw-field';
    if (value !== null) {
      shown = value;
      title = `Field: ${text}`;
    } else {
      cls += ' is-missing';
      shown = key;
      title = `Field: ${text} ("${key}" is not set in the document details)`;
    }
  }
  // A paragraph holding only this chip is drawn as a page-break rule (styles.css, `p:has(> .qw-pagebreak:only-child)`).
  if (isBreak) cls += ' qw-pagebreak';
  return (
    <NodeViewWrapper as="span" className={`${cls}${props.selected ? ' is-selected' : ''}`} title={title} onClick={select} data-shortcode={text}>
      {shown}
      {isBreak && (
        <button type="button" className="qw-pagebreak-x" contentEditable={false} title="Remove page break" aria-label="Remove page break" onMouseDown={remove}>
          ×
        </button>
      )}
    </NodeViewWrapper>
  );
}
