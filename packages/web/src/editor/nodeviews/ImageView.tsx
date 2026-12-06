/**
 * A picture without a caption (Pandoc's inline image): the same click-to-edit, right-click and drag-to-resize
 * as a figure (FigureView), including the cover's picture.
 */
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import type { PandocAttr } from '@qwrite/core/types';
import { useController } from '../../ui/context';
import { stringify } from '../../pandoc/text';
import { fileUrl } from '../schema';
import { openFor } from './common';
import { usePictureResize } from './resize';

export function ImageView(props: NodeViewProps) {
  const c = useController();
  const { src, alt, pattr } = props.node.attrs as { src: string; alt: unknown; pattr: PandocAttr };
  const r = usePictureResize(props, 'pattr');
  return (
    <NodeViewWrapper as="span" className={`qw-img${props.selected ? ' is-selected' : ''}`} ref={r.boxRef} style={{ width: r.width }}>
      <img
        className={`qw-inline-img${r.width ? ' is-sized' : ''}`}
        ref={r.imgRef}
        src={fileUrl(src)}
        alt={stringify(alt as Parameters<typeof stringify>[0])}
        draggable={false}
        title="Click to change the picture or its width"
        onClick={(e) => openFor(c, 'figureLabel', props, e.currentTarget)}
      />
      <span className="qw-resize" contentEditable={false} title="Drag to resize" onMouseDown={r.start} />
      {r.dragging !== null && (
        <span className="qw-resize-label" contentEditable={false}>
          {r.dragging}%
        </span>
      )}
    </NodeViewWrapper>
  );
}
