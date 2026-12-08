import { ColumnsResizer } from './ColumnsResizer';
import { useMemo } from 'react';
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import type { PandocAttr, PandocBlock, PandocInline } from '@qwrite/core/types';
import { useAppState } from '../../ui/context';
import { blocksToHtml, inlinesToHtml, tableToHtml } from '../../pandoc/html';
import { renderTex } from '../katex';
import { fileUrl } from '../schema';
import { isHtmlComment } from '../htmlComment';
import { tableLabel } from '../derived';
import { ONE_LINE_REFS_RE } from '../../pandoc/blocks';
import { closeRefsDivTr } from '../refs';
import { setKv } from './attr';
import { LabelChip } from '../../ui/LabelChip';
import { isTableNoteAttr } from '../paraStyle';
import { alignOfAttr } from '../align';
import { PlacedToc } from '../../ui/Page';
import { CoverView } from './CoverView';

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
  const isRefs = props.node.attrs.pattr[0] === 'refs';
  if (isTableNoteAttr(props.node.attrs.pattr)) {
    // `::: {.table-note}`: small text under a table or figure, no frame (style "Table note").
    return (
      <NodeViewWrapper className="qw-table-note qw-table-note-div" title="Table note (::: {.table-note})">
        {props.node.attrs.pattr[0] && <LabelChip label={props.node.attrs.pattr[0]} props={props} />}
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  const align = alignOfAttr(props.node.attrs.pattr);
  const pattr = props.node.attrs.pattr as PandocAttr;
  // `::: {.cover}`: with a qwrite template, the cover page (page.css `.qw-cover-on`); else a plain div.
  if (pattr[1].includes('cover')) return <CoverView {...props} />;
  if (pattr[1].includes('title-block') || pattr[1].includes('abstract')) {
    // `::: {.title-block}`: the title, authors, date and abstract written in the document, drawn as printed
    // (the generated title block is then not shown); `::: {.abstract}`: the abstract.
    const tb = pattr[1].includes('title-block');
    return (
      <NodeViewWrapper className={tb ? 'qw-title-block' : 'qw-abstract'} title={tb ? 'Title block (::: {.title-block}): click a field to edit it' : 'Abstract (::: {.abstract})'}>
        {pattr[0] && <LabelChip label={pattr[0]} props={props} />}
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  if (pattr[1].includes('columns') || pattr[1].includes('column')) {
    // `:::: columns` / `::: {.column width="40%"}`: side by side, as Reveal.js and PowerPoint lay them out.
    const cols = pattr[1].includes('columns');
    const width = pattr[2].find(([k]) => k === 'width')?.[1];
    return (
      <NodeViewWrapper className={cols ? 'qw-columns' : 'qw-column'} style={!cols && width ? { flexBasis: width, flexGrow: 0 } : undefined} title={cols ? 'Columns (:::: columns)' : `Column (::: {.column${width ? ` width="${width}"` : ''}})`}>
        <NodeViewContent className={cols ? 'qw-columns-body' : undefined} />
        {cols && <ColumnsResizer props={props} />}
      </NodeViewWrapper>
    );
  }
  if (pattr[1].includes('notes')) {
    // `::: notes`: speaker notes. In a deck, notes at the end of a slide are drawn under its sheet (page.css).
    return (
      <NodeViewWrapper className="qw-notes" title="Speaker notes (::: notes): shown in the presenter view, not on the slide">
        <div className="qw-notes-label" contentEditable={false}>
          Speaker notes
        </div>
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  if (pattr[1].includes('fragment') || pattr[1].includes('incremental') || pattr[1].includes('nonincremental')) {
    // Builds (Reveal.js): `::: {.fragment}` appears on a click; `::: {.incremental}` shows its list one item at a
    // time. The page view numbers the steps (page/plugin.ts slideSteps).
    const kind = pattr[1].includes('nonincremental') ? 'All at once' : pattr[1].includes('incremental') ? 'One item at a time' : 'Appears on a click';
    const cls = pattr[1].find((c) => c === 'fragment' || c === 'incremental' || c === 'nonincremental');
    const rest = pattr[1].filter((c) => c !== cls && c !== 'fragment');
    return (
      <NodeViewWrapper className="qw-build" title={`Animation: ${kind.toLowerCase()} (::: {.${cls}}). HTML slides only; PowerPoint and PDF show it at once`}>
        <div className="qw-build-label" contentEditable={false}>
          Animation
          {rest.length > 0 && <span className="qw-build-more"> · {rest.join(' ')}</span>}
        </div>
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  if (pattr[1].includes('imprint')) {
    // `::: {.imprint}`: the small print (copyright, licence, how to cite); a template puts it at the foot of its page.
    return (
      <NodeViewWrapper className="qw-imprint" title="Imprint (::: {.imprint})">
        {pattr[0] && <LabelChip label={pattr[0]} props={props} />}
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  if (pattr[1].includes('toc-here')) {
    // `::: {.toc-here}`: the table of contents, drawn in place (its own content, if any, is kept but not shown).
    return (
      <NodeViewWrapper className="qw-toc-here" title="Table of contents (::: {.toc-here})">
        <PlacedToc editor={props.editor} />
        <NodeViewContent className="qw-toc-here-body" />
      </NodeViewWrapper>
    );
  }
  if (align && pattr[1].length === 1 && !pattr[2].length) {
    // `::: {.center}` / `::: {.right}` (the Align buttons): just the aligned text, no frame.
    return (
      <NodeViewWrapper className={`qw-align qw-align-${align}`}>
        {pattr[0] && <LabelChip label={pattr[0]} props={props} />}
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper className={isRefs ? 'qw-div qw-div-refs' : 'qw-div'} style={align ? { textAlign: align } : undefined}>
      {props.node.attrs.pattr[0] && <LabelChip label={props.node.attrs.pattr[0]} props={props} />}
      <div className="qw-div-label" contentEditable={false}>
        {attrLabel(props.node.attrs.pattr) || 'div'}
      </div>
      {isRefs && <RefsDivNotice props={props} />}
      <NodeViewContent />
      {/* Pandoc's citeproc appends the bibliography after the content of a #refs div. */}
      {isRefs && <ReferenceList />}
    </NodeViewWrapper>
  );
}

/**
 * A `#refs` div that holds content: the reference list is drawn after that content, as Pandoc does.
 * When it was opened by a one-line `:::{#refs}:::` (a fence that opens a div which then runs to
 * the next closing fence, often the end of the file), offer to close it right there.
 */
function RefsDivNotice({ props }: { props: NodeViewProps }) {
  const origin = props.node.attrs.origin as string | null;
  const firstLine = useAppState((s) => (origin ? (s.payload?.blocks.find((b) => b.id === origin)?.source.split(/\r?\n/, 1)[0] ?? '') : ''));
  const oneLine = ONE_LINE_REFS_RE.test(firstLine);
  const closeHere = () => {
    const pos = props.getPos();
    if (typeof pos !== 'number') return;
    const tr = closeRefsDivTr(props.editor.state, pos);
    if (tr) props.editor.view.dispatch(tr);
  };
  return (
    <div className="qw-refs-notice" contentEditable={false}>
      {oneLine ? (
        <>
          <code>{firstLine.trim()}</code> on one line opens a div that holds everything up to the next <code>:::</code>, so the
          references are placed after all of it.{' '}
        </>
      ) : (
        <>The reference list is placed after the content of this <code>#refs</code> div. </>
      )}
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={closeHere} title="Make this an empty ::: {#refs} / ::: div and keep its content after it">
        Put the references here
      </button>
    </div>
  );
}

/** The live bibliography (from pandoc --citeproc), or a placeholder. Not editable. */
function ReferenceList() {
  const html = useAppState((s) => s.bibliographyHtml);
  if (!html) return <div className="qw-refs-list qw-refs-empty" contentEditable={false}>References appear here (no citations yet)</div>;
  return <div className="qw-refs-list" contentEditable={false} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** An empty `::: {#refs}` div: the reference list, drawn in place. Selectable and deletable as one block. */
export function RefsView(props: NodeViewProps) {
  return (
    <NodeViewWrapper
      className={`qw-refs-block${props.selected ? ' is-selected' : ''}`}
      title="Reference list (::: {#refs}): generated from the citations. Delete it to put the list back at the end."
    >
      <ReferenceList />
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
  if (node.type.name === 'rawBlock' && isHtmlComment(node.attrs.format, node.attrs.text)) {
    // Hidden unless "Show HTML comments" is on (CSS keyed on .qw-show-comments).
    return (
      <NodeViewWrapper className={`qw-html-comment${props.selected ? ' is-selected' : ''}`} data-comment="true">
        <div contentEditable={false}>{String(node.attrs.text).trim()}</div>
      </NodeViewWrapper>
    );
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
