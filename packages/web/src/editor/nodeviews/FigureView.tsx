import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import type { PandocAttr } from '@qwrite/core/types';
import { useAppState, useController } from '../../ui/context';
import { fileUrl } from '../schema';
import { openFor } from './common';
import { usePictureResize } from './resize';
import { LabelChip } from '../../ui/LabelChip';

export function FigureView(props: NodeViewProps) {
  const c = useController();
  const { src, pattr } = props.node.attrs as { src: string; pattr: PandocAttr };
  const label = pattr[0];
  const num = useAppState((s) => (label ? s.derived.xrefs[label]?.number : undefined));
  const r = usePictureResize(props, 'imgAttr');

  return (
    <NodeViewWrapper as="figure" className={`qw-figure${props.selected ? ' is-selected' : ''}`}>
      <div className="qw-figure-img" ref={r.boxRef} contentEditable={false} style={{ width: r.width }}>
        <img ref={r.imgRef} src={fileUrl(src)} alt="" draggable={false} title="Click to change the image or its width" onClick={(e) => openFor(c, 'figureLabel', props, e.currentTarget)} />
        <span className="qw-resize" title="Drag to resize" onMouseDown={r.start} />
        {r.dragging !== null && <span className="qw-resize-label">{r.dragging}%</span>}
      </div>
      <LabelChip label={label} props={props} />
      <figcaption>
        <span className="qw-figure-num" contentEditable={false}>
          {label ? `Figure ${num ?? '?'}:` : 'Figure:'}
        </span>{' '}
        <NodeViewContent<'span'> as="span" className="qw-caption" />
      </figcaption>
    </NodeViewWrapper>
  );
}
