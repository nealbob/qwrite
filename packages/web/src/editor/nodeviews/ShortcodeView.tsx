import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import { useEffect, useRef, useState } from 'react';
import { useAppState, useController } from '../../ui/context';
import { setPanes } from '../../ui/panes';
import { editableMetaValue, lookupMeta, metaKeyOf, parseShortcode, setMetaField } from '../../pandoc/shortcode';
import { useReview } from '../../review/ui';
import { metaFieldSegments } from '../../review/metaChanges';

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
  // Text before the hit node inside the chip, plus the offset in it (skipping deleted redline text).
  let before = 0;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    if (t.parentElement?.closest('.qw-del')) {
      if (t === node) return before;
      continue;
    }
    if (t === node) return before + offset;
    before += t.textContent?.length ?? 0;
  }
  return null;
}

/**
 * Home / End / Up / Down, and Left / Right at the ends: inside an inline field the browser moves the caret
 * into the text around it. Handled here instead (to the start or end of the field). True when handled.
 */
function keepCaretInside(el: HTMLElement, e: React.KeyboardEvent): boolean {
  const sel = el.ownerDocument.getSelection();
  if (!sel || !sel.rangeCount) return false;
  const len = el.textContent?.length ?? 0;
  const r = sel.getRangeAt(0);
  const pre = el.ownerDocument.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  const at = pre.toString().length;
  const collapsed = r.collapsed;
  let to: number | null = null;
  if (e.key === 'Home' || e.key === 'ArrowUp') to = 0;
  else if (e.key === 'End' || e.key === 'ArrowDown') to = len;
  else if (e.key === 'ArrowLeft' && collapsed && at === 0) to = 0;
  else if (e.key === 'ArrowRight' && collapsed && at >= len) to = len;
  if (to === null) return false;
  e.preventDefault();
  const t = el.firstChild;
  const range = el.ownerDocument.createRange();
  if (t) range.setStart(t, Math.min(to, t.textContent?.length ?? 0));
  else range.setStart(el, 0);
  range.collapse(true);
  if (e.shiftKey && sel.anchorNode) sel.extend(range.startContainer, range.startOffset);
  else {
    sel.removeAllRanges();
    sel.addRange(range);
  }
  return true;
}

/** The front-matter value of a field the chip can edit as text (see editableMetaValue). */
function editableValue(meta: Record<string, unknown> | undefined, key: string): string | null {
  return editableMetaValue(meta, key);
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
  const payload = useAppState((s) => s.payload);
  const meta = payload?.meta as Record<string, unknown> | undefined;
  const value = key !== null ? lookupMeta(meta, key) : null;
  const reviewView = useReview((s) => s.view);
  const reviewFilter = useReview((s) => s.filter);
  const changes = useReview((s) => s.changes);
  const [editing, setEditing] = useState<{ text: string; caret: number } | null>(null);
  // An inline editable span, not an <input>: it wraps exactly like the text it replaces, so a long title
  // on a cover page stays where it is instead of jumping to a line of its own.
  const input = useRef<HTMLSpanElement>(null);
  const chip = useRef<HTMLSpanElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    const el = input.current;
    if (!editing || !el) return;
    el.textContent = editing.text;
    el.focus();
    const t = el.firstChild;
    const sel = el.ownerDocument.getSelection();
    if (sel) {
      const r = el.ownerDocument.createRange();
      if (t) r.setStart(t, Math.min(editing.caret, t.textContent?.length ?? 0));
      else r.setStart(el, 0);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }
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
    const typed = input.current?.textContent ?? ed?.text ?? '';
    setEditing(null);
    if (!ed || key === null || cancelled.current) return;
    const next = typed.replace(/\s+/g, ' ').trim();
    if (next === (editableValue(meta, key) ?? '').trim()) return;
    const change = setMetaField(meta, key, next || null);
    if (!change) return;
    const save = change.value === null || change.value === undefined ? c.saveFrontMatter({}, [change.top]) : c.saveFrontMatter({ [change.top]: change.value }, []);
    void save.catch((err) => c.toast(err instanceof Error ? err.message : String(err)));
  };

  const changeSegs =
    key !== null && !editing && reviewView === 'markup'
      ? metaFieldSegments(payload, key, changes, reviewFilter, c.review.book())
      : null;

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
        <span
          ref={input}
          className="qw-field-input"
          // plaintext-only: no bold or pasted formatting, just the field's text.
          contentEditable={'plaintext-only' as unknown as boolean}
          suppressContentEditableWarning
          role="textbox"
          spellCheck
          aria-label={`Front matter: ${key}`}
          onKeyDown={(e) => {
            e.stopPropagation();
            // The browser would carry the caret out of the field into the text around it: keep it inside.
            if (input.current && keepCaretInside(input.current, e)) return;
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
      ) : changeSegs ? (
        changeSegs.map((seg, i) =>
          seg.kind === 'text' ? (
            <span key={i}>{seg.text}</span>
          ) : seg.kind === 'del' ? (
            <span key={i} className={`qw-del ${seg.cls}`} data-change={seg.changeId} title={`Deleted by ${seg.author}`}>
              {seg.text}
            </span>
          ) : (
            <span key={i} className={`qw-ins ${seg.cls}`} data-change={seg.changeId} title={`Inserted by ${seg.author}`}>
              {seg.text}
            </span>
          ),
        )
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
