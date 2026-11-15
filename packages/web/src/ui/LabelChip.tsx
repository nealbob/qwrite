import type { NodeViewProps } from '@tiptap/react';
import { useController } from './context';
import { chipText } from '../editor/labelPlugin';
import { openFor } from '../editor/nodeviews/common';

/**
 * The small label chip of a figure, table, equation or div. Hidden until the item is hovered or
 * has the cursor (see `.qw-labelable` in styles.css); clicking it opens the label popover.
 */
export function LabelChip({ label, props, tablePos }: { label: string; props: NodeViewProps; tablePos?: number }) {
  const c = useController();
  return (
    <button
      type="button"
      className="qw-label-chip"
      contentEditable={false}
      tabIndex={-1}
      title={label ? `Label @${label}: click to rename or remove` : 'Click to add a label for cross-references'}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (tablePos !== undefined) {
          const r = e.currentTarget.getBoundingClientRect();
          c.openPopover({ kind: 'label', pos: tablePos, rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } });
        } else openFor(c, 'label', props, e.currentTarget);
      }}
    >
      {chipText(label)}
    </button>
  );
}
