import { useRef, useState } from 'react';
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import type { PandocAttr } from '@qwrite/core/types';
import { useAppState, useController } from '../../ui/context';
import { fileUrl, retryImage } from '../schema';
import { openFor } from './common';
import { LabelChip } from '../../ui/LabelChip';

function getKv(attr: PandocAttr, key: string): string | undefined {
  return attr[2].find(([k]) => k === key)?.[1];
}

export function setKv(attr: PandocAttr, key: string, value: string | null): PandocAttr {
  const kv = attr[2].filter(([k]) => k !== key);
  const idx = attr[2].findIndex(([k]) => k === key);
  if (value !== null) {
    if (idx >= 0) kv.splice(idx, 0, [key, value]);
    else kv.push([key, value]);
  }
  return [attr[0], attr[1], kv];
}

export function FigureView(props: NodeViewProps) {
  const c = useController();
  const { src, imgAttr, pattr } = props.node.attrs as { src: string; imgAttr: PandocAttr; pattr: PandocAttr };
  const label = pattr[0];
  const num = useAppState((s) => (label ? s.derived.xrefs[label]?.number : undefined));
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const width = dragWidth !== null ? `${dragWidth}%` : (getKv(imgAttr, 'width') ?? '');

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const fig = boxRef.current?.parentElement;
    const img = boxRef.current;
    if (!fig || !img) return;
    const full = fig.clientWidth;
    const startX = e.clientX;
    const startW = img.getBoundingClientRect().width;
    let pct = Math.round((startW / full) * 100);
    const move = (ev: MouseEvent) => {
      pct = Math.max(10, Math.min(100, Math.round(((startW + ev.clientX - startX) / full) * 100)));
      setDragWidth(pct);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setDragWidth(null);
      props.updateAttributes({ imgAttr: setKv(imgAttr, 'width', `${pct}%`) });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  return (
    <NodeViewWrapper as="figure" className={`qw-figure${props.selected ? ' is-selected' : ''}`}>
      <div className="qw-figure-img" ref={boxRef} contentEditable={false} style={{ width: width || undefined }}>
        <img
          ref={(el) => {
            if (el && !el.dataset.retry) {
              el.dataset.retry = '1';
              retryImage(el);
            }
          }}
          src={fileUrl(src)} alt="" draggable={false} title="Click to change the image or its width" onClick={(e) => openFor(c, 'figureLabel', props, e.currentTarget)} />
        <span className="qw-resize" title="Drag to resize" onMouseDown={startResize} />
        {dragWidth !== null && <span className="qw-resize-label">{dragWidth}%</span>}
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
