import type { NodeViewProps } from '@tiptap/react';
import type { DocController } from '../controller';
import type { PopoverTarget } from '../../state/app';

export function rectOf(el: Element) {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, bottom: r.bottom, right: r.right };
}

/** Open a popover for the node behind a node view. */
export function openFor(c: DocController, kind: PopoverTarget['kind'], props: NodeViewProps, el: Element) {
  const pos = props.getPos();
  if (typeof pos !== 'number') return;
  c.openPopover({ kind, pos, rect: rectOf(el) });
}
