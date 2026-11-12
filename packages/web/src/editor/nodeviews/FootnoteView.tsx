import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { useAppState, useController } from '../../ui/context';
import { stringify } from '../../pandoc/text';
import { openFor } from './common';
import type { PandocBlock } from '@qwrite/core/types';

function noteText(blocks: PandocBlock[]): string {
  return blocks
    .map((b) => (b.t === 'Para' || b.t === 'Plain' ? stringify(b.c) : `[${b.t}]`))
    .join(' ¶ ');
}

export function FootnoteView(props: NodeViewProps) {
  const c = useController();
  const footnotes = useAppState((s) => s.derived.footnotes);
  const pos = props.getPos();
  const idx = typeof pos === 'number' ? footnotes.indexOf(pos) : -1;
  const preview = noteText(props.node.attrs.blocks ?? []);
  return (
    <NodeViewWrapper
      as="sup"
      className={`qw-footnote${props.selected ? ' is-selected' : ''}`}
      title={preview || 'Empty footnote — click to edit'}
      onClick={(e: React.MouseEvent) => openFor(c, 'footnote', props, e.currentTarget)}
    >
      {idx >= 0 ? idx + 1 : '*'}
    </NodeViewWrapper>
  );
}
