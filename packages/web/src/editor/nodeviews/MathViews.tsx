import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { useAppState, useController } from '../../ui/context';
import { renderTex } from '../katex';
import { openFor } from './common';
import { LabelChip } from '../../ui/LabelChip';

export function MathInlineView(props: NodeViewProps) {
  const c = useController();
  const { tex, display } = props.node.attrs;
  return (
    <NodeViewWrapper
      as="span"
      className={`qw-math${props.selected ? ' is-selected' : ''}`}
      title="Click to edit the TeX"
      onClick={(e: React.MouseEvent) => openFor(c, 'math', props, e.currentTarget)}
    >
      <span dangerouslySetInnerHTML={{ __html: renderTex(tex, display) }} />
    </NodeViewWrapper>
  );
}

export function EquationView(props: NodeViewProps) {
  const c = useController();
  const { tex, label } = props.node.attrs;
  const num = useAppState((s) => (label ? s.derived.xrefs[label]?.number : undefined));
  return (
    <NodeViewWrapper
      className={`qw-equation${props.selected ? ' is-selected' : ''}`}
      title="Click to edit the equation"
      onClick={(e: React.MouseEvent) => openFor(c, 'equation', props, e.currentTarget)}
    >
      <div className="qw-equation-body" dangerouslySetInnerHTML={{ __html: renderTex(tex, true) }} />
      {label && <span className="qw-equation-num">({num ?? '?'})</span>}
      <LabelChip label={label ?? ''} props={props} />
    </NodeViewWrapper>
  );
}
