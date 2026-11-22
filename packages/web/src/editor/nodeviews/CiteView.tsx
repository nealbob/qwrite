import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { useAppState, useController } from '../../ui/context';
import { citeRawText } from '../schema';
import { citeData, isXrefCite, xrefText } from '../derived';
import { openFor } from './common';

export function CiteView(props: NodeViewProps) {
  const c = useController();
  const data = props.node.attrs.data;
  const raw = citeRawText(data);
  const xref = isXrefCite(data);
  const xrefs = useAppState((s) => s.derived.xrefs);
  const formatted = useAppState((s) => s.citeText[raw]);
  const missingKeys = useAppState((s) => s.missingKeys);
  const keys = citeData(data).citations.map((x) => x.citationId);

  let text: string;
  let missing: string[];
  if (xref) {
    const r = xrefText(data, xrefs);
    text = r.text;
    missing = r.missing;
  } else {
    text = formatted ?? raw;
    missing = keys.filter((k) => missingKeys.includes(k));
  }
  const cls = ['qw-cite', xref ? 'qw-xref' : 'qw-citation', missing.length ? 'qw-missing' : '', props.selected ? 'is-selected' : '']
    .filter(Boolean)
    .join(' ');
  const onClick = (e: React.MouseEvent) => {
    if (!xref) {
      // A citation: edit its style, prefixes and suffixes.
      if (props.editor.isEditable) openFor(c, 'cite', props, e.currentTarget);
      return;
    }
    const t = xrefs[keys[0]];
    if (t) c.scrollToPos(t.pos);
  };
  const tip = missing.length ? `Not found: ${missing.join(', ')} (${raw})` : raw;
  return (
    <NodeViewWrapper
      as="span"
      className={cls}
      title={xref ? tip : `${tip} · click to edit · Ctrl+Alt+C changes the style`}
      onClick={onClick}
    >
      {text}
    </NodeViewWrapper>
  );
}
