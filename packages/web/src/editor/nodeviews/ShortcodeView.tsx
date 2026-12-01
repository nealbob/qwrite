import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import { useEffect, useRef, useState } from 'react';
import { useAppState, useController } from '../../ui/context';
import { setPanes } from '../../ui/panes';
import { lookupMeta, metaKeyOf, parseShortcode } from '../../pandoc/shortcode';

/** Character offset in `el`'s text under the point (x, y), for putting the cursor where the user clicked. */
function offsetAt(el: HTMLElement, x: number, y: number): number | null {
  const doc = el.ownerDocument as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y);
    if (p) ((node = p.offsetNode), (offset = p.offset));
  } else if (doc.caretRangeFromPoint) {
    const r = doc.caretRangeFromPoint(x, y);
    if (r) ((node = r.startContainer), (offset = r.startOffset));
  }
  if (!node || !el.contains(node)) return null;
  // Text before the hit node inside the chip, plus the offset in it.
  let before = 0;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    if (t === node) return before + offset;
    before += t.textContent?.length ?? 0;
  }
  return null;
}

/** The front-matter value of a field the chip can edit as text: a top-level key holding text or a number. */
function editableValue(meta: Record<string, unknown> | undefined, key: string): string | null {
  if (key.includes('.')) return null;
  const v = meta?.[key];
  if (v == null) return '';
  return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
}

/**
 * A Quarto shortcode as an inline chip. `{{< meta key >}}` shows the current value from the front matter
 * (muted key when unset), labelled with its key on hover; a click edits a text field in place, with a
 * cursor (Enter or leaving it saves the front matter, Escape cancels); other fields (lists, nested keys)
 * open the Details tab. Any other shortcode shows its text.
 */
export function ShortcodeView(props: NodeViewProps) {
  const c = useController();
  const text = String(props.node.attrs.text ?? '');
  const key = metaKeyOf(text);
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const value = key !== null ? lookupMeta(meta, key) : null;
  const [editing, setEditing] = useState<{ text: string; caret: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const chip = useRef<HTMLSpanElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    const el = input.current;
    if (!editing || !el) return;
    el.focus();
    el.setSelectionRange(editing.caret, editing.caret);
    // Only on entering the editor (later renders keep the user's own cursor).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing !== null]);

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

  const startEdit = (e: React.MouseEvent) => {
    if (key === null || !props.editor.isEditable) return select();
    const current = editableValue(meta, key);
    e.preventDefault();
    e.stopPropagation();
    if (current === null) {
      // A list or nested value: edited in the Details tab.
      c.store.set({ leftTab: 'details' });
      setPanes({ left: true });
      return;
    }
    const at = chip.current ? offsetAt(chip.current, e.clientX, e.clientY) : null;
    cancelled.current = false;
    setEditing({ text: current, caret: Math.max(0, Math.min(current.length, at ?? current.length)) });
  };
  const commit = () => {
    const ed = editing;
    setEditing(null);
    if (!ed || key === null || cancelled.current) return;
    const next = ed.text.trim();
    if (next === (editableValue(meta, key) ?? '').trim()) return;
    void (next ? c.saveFrontMatter({ [key]: next }, []) : c.saveFrontMatter({}, [key])).catch((err) => c.toast(err instanceof Error ? err.message : String(err)));
  };

  let cls = 'qw-shortcode';
  let shown = text;
  let title = text;
  if (key !== null) {
    cls += ' qw-field';
    if (value !== null) {
      shown = value;
      title = `${key}: from the front matter. Click to edit.`;
    } else {
      cls += ' is-missing';
      shown = key;
      title = `${key}: not set in the front matter yet. Click to fill it in.`;
    }
  }
  // A paragraph holding only this chip is drawn as a page-break rule (styles.css, `p:has(> .qw-pagebreak:only-child)`).
  if (isBreak) cls += ' qw-pagebreak';
  if (editing) cls += ' is-editing';
  return (
    <NodeViewWrapper
      as="span"
      ref={chip}
      className={`${cls}${props.selected ? ' is-selected' : ''}`}
      title={editing ? undefined : title}
      data-key={key ?? undefined}
      onMouseDown={key !== null ? (e: React.MouseEvent) => e.preventDefault() : undefined}
      onClick={key !== null ? startEdit : select}
      data-shortcode={text}
    >
      {editing ? (
        <input
          ref={input}
          className="qw-field-input"
          value={editing.text}
          size={Math.max(2, editing.text.length + 1)}
          aria-label={`Front matter: ${key}`}
          onChange={(e) => setEditing({ ...editing, text: e.target.value })}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              input.current?.blur();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelled.current = true;
              input.current?.blur();
            }
          }}
          onBlur={commit}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        shown
      )}
      {isBreak && (
        <button type="button" className="qw-pagebreak-x" contentEditable={false} title="Remove page break" aria-label="Remove page break" onMouseDown={remove}>
          ×
        </button>
      )}
    </NodeViewWrapper>
  );
}
