import { useMemo } from 'react';
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import type { PandocAttr, PandocBlock, PandocInline } from '@qwrite/core/types';
import { useAppState } from '../../ui/context';
import { blocksToHtml, inlinesToHtml, tableToHtml } from '../../pandoc/html';
import { renderTex } from '../katex';
import { fileUrl } from '../schema';
import { tableLabel } from '../derived';
import { setKv } from './FigureView';
import { LabelChip } from '../../ui/LabelChip';

export const CALLOUT_TYPES = ['note', 'tip', 'warning', 'important', 'caution'];
const htmlOpts = { math: renderTex, image: fileUrl };

function calloutType(attr: PandocAttr): string {
  for (const c of attr[1]) {
    const m = /^callout-(\w+)$/.exec(c);
    if (m) return m[1];
  }
  return 'note';
}

export function CalloutView(props: NodeViewProps) {
  const pattr = props.node.attrs.pattr as PandocAttr;
  const type = calloutType(pattr);
  const title = pattr[2].find(([k]) => k === 'title')?.[1] ?? '';
  const setType = (t: string) => {
    const classes = pattr[1].filter((c) => !/^callout(-\w+)?$/.test(c));
    props.updateAttributes({ pattr: [pattr[0], [`callout-${t}`, ...classes], pattr[2]] });
  };
  const setTitle = (t: string) => props.updateAttributes({ pattr: setKv(pattr, 'title', t ? t : null) });
  return (
    <NodeViewWrapper className={`qw-callout qw-callout-${type}`}>
      {pattr[0] && <LabelChip label={pattr[0]} props={props} />}
      <div className="qw-callout-head" contentEditable={false}>
        <select value={type} onChange={(e) => setType(e.target.value)} title="Callout type">
          {CALLOUT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t[0].toUpperCase() + t.slice(1)}
            </option>
          ))}
        </select>
        <input className="qw-callout-title" placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <NodeViewContent className="qw-callout-body" />
    </NodeViewWrapper>
  );
}

function attrLabel(a: PandocAttr): string {
  return [...a[1].map((c) => `.${c}`), ...a[2].map(([k, v]) => `${k}="${v}"`)].filter(Boolean).join(' ');
}

export function DivView(props: NodeViewProps) {
  return (
    <NodeViewWrapper className="qw-div">
      {props.node.attrs.pattr[0] && <LabelChip label={props.node.attrs.pattr[0]} props={props} />}
      <div className="qw-div-label" contentEditable={false}>
        {attrLabel(props.node.attrs.pattr) || 'div'}
      </div>
      <NodeViewContent />
    </NodeViewWrapper>
  );
}

/** Caption inlines without a trailing Quarto {#tbl-x} label. */
function stripLabel(inl: PandocInline[]): PandocInline[] {
  const out = [...inl];
  const last = out[out.length - 1];
  if (last?.t === 'Str' && /^\{#tbl-[^}]*\}$/.test(last.c)) {
    out.pop();
    while (out.length && (out[out.length - 1].t === 'Space' || out[out.length - 1].t === 'SoftBreak')) out.pop();
  }
  return out;
}

export function TableView(props: NodeViewProps) {
  const json = props.node.attrs.json as PandocBlock;
  const label = tableLabel(json);
  const num = useAppState((s) => (label ? s.derived.xrefs[label]?.number : undefined));
  const html = useMemo(() => {
    const capBlocks: PandocBlock[] = json?.c?.[1]?.[1] ?? [];
    const capInl: PandocInline[] = capBlocks.length && (capBlocks[0].t === 'Plain' || capBlocks[0].t === 'Para') ? capBlocks[0].c : [];
    const capText = inlinesToHtml(stripLabel(capInl), htmlOpts);
    const prefix = label ? `<span class="qw-table-num">Table ${num ?? '?'}:</span> ` : '';
    return tableToHtml(json, htmlOpts, capText || prefix ? prefix + capText : '');
  }, [json, label, num]);
  return (
    <NodeViewWrapper className={`qw-table${props.selected ? ' is-selected' : ''}`} title="Tables are read-only in this version: edit in source mode">
      <div contentEditable={false} dangerouslySetInnerHTML={{ __html: html }} />
    </NodeViewWrapper>
  );
}

export function LockedView(props: NodeViewProps) {
  const { node } = props;
  let head: string;
  let body: React.ReactNode;
  if (node.type.name === 'rawBlock') {
    head = `Raw ${node.attrs.format}`;
    body = <pre>{node.attrs.text}</pre>;
  } else if (node.type.name === 'opaqueBlock') {
    head = `${node.attrs.json?.t ?? 'Block'} (read-only)`;
    body = <div className="qw-opaque-preview" dangerouslySetInnerHTML={{ __html: blocksToHtml([node.attrs.json], htmlOpts) }} />;
  } else {
    head = /^\s*(`{3,}|~{3,})/.test(node.attrs.source) ? 'Code chunk (shown as source; not run)' : 'Source (read-only)';
    body = <pre>{String(node.attrs.source).replace(/\s+$/, '')}</pre>;
  }
  return (
    <NodeViewWrapper className={`qw-locked${props.selected ? ' is-selected' : ''}`}>
      <div contentEditable={false}>
        <div className="qw-locked-head">
          <span>{head}</span>
          <span className="qw-locked-hint">edit in source mode</span>
        </div>
        {body}
      </div>
    </NodeViewWrapper>
  );
}
