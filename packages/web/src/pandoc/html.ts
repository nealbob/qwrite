/**
 * Minimal read-only Pandoc AST -> HTML rendering, for constructs the editor
 * displays but does not edit (tables, definition lists, footnote previews).
 * Math is rendered by the caller-supplied `math` function (KaTeX in the app).
 */
import type { PandocBlock, PandocInline } from '@qwrite/core/types';

export interface HtmlOptions {
  math?: (tex: string, display: boolean) => string;
  image?: (src: string) => string;
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Allow safe link schemes (`http:`, `https:`, `mailto:`, `tel:`, relative paths, `#anchors`); neutralize `javascript:` etc. */
function safeHref(raw: string): string {
  const s = raw.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  if (!s) return '#';
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(s);
  if (m && !/^(?:https?|mailto|tel)$/i.test(m[1])) return '#';
  return s;
}

/** Allow safe image sources (`http:`, `https:`, `data:image/`, relative paths). */
function safeSrc(raw: string): string {
  const s = raw.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  if (!s) return '';
  if (/^data:image\/(?:png|jpe?g|gif|webp);/i.test(s)) return s;
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(s);
  if (m && !/^https?$/i.test(m[1])) return '';
  return s;
}

export function inlinesToHtml(xs: PandocInline[] | undefined, o: HtmlOptions = {}): string {
  return (xs ?? []).map((x) => inlineToHtml(x, o)).join('');
}

function inlineToHtml(x: PandocInline, o: HtmlOptions): string {
  const wrap = (tag: string) => `<${tag}>${inlinesToHtml(x.c, o)}</${tag}>`;
  switch (x.t) {
    case 'Str':
      return esc(x.c);
    case 'Space':
    case 'SoftBreak':
      return ' ';
    case 'LineBreak':
      return '<br>';
    case 'Emph':
      return wrap('em');
    case 'Strong':
      return wrap('strong');
    case 'Strikeout':
      return wrap('s');
    case 'Underline':
      return wrap('u');
    case 'Superscript':
      return wrap('sup');
    case 'Subscript':
      return wrap('sub');
    case 'SmallCaps':
      return `<span class="smallcaps">${inlinesToHtml(x.c, o)}</span>`;
    case 'Code':
      return `<code>${esc(x.c[1])}</code>`;
    case 'Math':
      return o.math ? o.math(x.c[1], x.c[0].t === 'DisplayMath') : `<code>${esc(x.c[1])}</code>`;
    case 'Link':
      return `<a href="${esc(safeHref(x.c[2][0]))}">${inlinesToHtml(x.c[1], o)}</a>`;
    case 'Image':
      return `<img src="${esc(safeSrc(o.image ? o.image(x.c[2][0]) : x.c[2][0]))}" alt="">`;
    case 'Span':
      return `<span>${inlinesToHtml(x.c[1], o)}</span>`;
    case 'Quoted': {
      const q = x.c[0].t === 'DoubleQuote' ? '"' : "'";
      return q + inlinesToHtml(x.c[1], o) + q;
    }
    case 'Cite':
      return `<span class="qw-cite-raw">${inlinesToHtml(x.c[1], o)}</span>`;
    case 'Note':
      return '<sup>*</sup>';
    case 'RawInline':
      return `<code>${esc(x.c[1])}</code>`;
    default:
      return '';
  }
}

export function blocksToHtml(bs: PandocBlock[] | undefined, o: HtmlOptions = {}): string {
  return (bs ?? []).map((b) => blockToHtml(b, o)).join('\n');
}

function blockToHtml(b: PandocBlock, o: HtmlOptions): string {
  switch (b.t) {
    case 'Plain':
      return inlinesToHtml(b.c, o);
    case 'Para':
      return `<p>${inlinesToHtml(b.c, o)}</p>`;
    case 'Header':
      return `<h${b.c[0]}>${inlinesToHtml(b.c[2], o)}</h${b.c[0]}>`;
    case 'BulletList':
      return `<ul>${(b.c as PandocBlock[][]).map((it) => `<li>${blocksToHtml(it, o)}</li>`).join('')}</ul>`;
    case 'OrderedList':
      return `<ol start="${b.c[0][0]}">${(b.c[1] as PandocBlock[][]).map((it) => `<li>${blocksToHtml(it, o)}</li>`).join('')}</ol>`;
    case 'BlockQuote':
      return `<blockquote>${blocksToHtml(b.c, o)}</blockquote>`;
    case 'CodeBlock':
      return `<pre><code>${esc(b.c[1])}</code></pre>`;
    case 'HorizontalRule':
      return '<hr>';
    case 'Div':
      return `<div>${blocksToHtml(b.c[1], o)}</div>`;
    case 'LineBlock':
      return `<div class="line-block">${(b.c as PandocInline[][]).map((l) => inlinesToHtml(l, o)).join('<br>')}</div>`;
    case 'DefinitionList':
      return `<dl>${(b.c as Array<[PandocInline[], PandocBlock[][]]>)
        .map(([term, defs]) => `<dt>${inlinesToHtml(term, o)}</dt>${defs.map((d) => `<dd>${blocksToHtml(d, o)}</dd>`).join('')}`)
        .join('')}</dl>`;
    case 'Table':
      return tableToHtml(b, o);
    case 'Figure':
      return `<figure>${blocksToHtml(b.c[2], o)}<figcaption>${blocksToHtml(b.c[1][1], o)}</figcaption></figure>`;
    case 'RawBlock':
      return `<pre class="qw-raw">${esc(b.c[1])}</pre>`;
    default:
      return '';
  }
}

const ALIGN: Record<string, string> = { AlignLeft: 'left', AlignRight: 'right', AlignCenter: 'center' };

/** Pandoc 3 Table: [attr, caption, colspecs, head, bodies, foot]. */
export function tableToHtml(b: PandocBlock, o: HtmlOptions = {}, captionHtml?: string): string {
  const [, caption, colspecs, head, bodies, foot] = b.c;
  const aligns: string[] = (colspecs as any[]).map((cs) => ALIGN[cs[0].t] ?? '');
  const cell = (c: any, tag: string, col: number) => {
    const [, align, rs, cs, blocks] = c;
    const al = ALIGN[align.t] ?? aligns[col] ?? '';
    const attrs = `${rs > 1 ? ` rowspan="${rs}"` : ''}${cs > 1 ? ` colspan="${cs}"` : ''}${al ? ` style="text-align:${al}"` : ''}`;
    return `<${tag}${attrs}>${blocksToHtml(blocks, o)}</${tag}>`;
  };
  const rows = (rs: any[], tag: string) =>
    rs
      .map((r) => {
        let col = 0;
        return `<tr>${(r[1] as any[])
          .map((c) => {
            const h = cell(c, tag, col);
            col += c[3];
            return h;
          })
          .join('')}</tr>`;
      })
      .join('');
  const cap = captionHtml ?? blocksToHtml(caption[1], o);
  let html = '<table>';
  if (cap) html += `<caption>${cap}</caption>`;
  if (head[1].length) html += `<thead>${rows(head[1], 'th')}</thead>`;
  for (const body of bodies) html += `<tbody>${rows(body[2], 'th')}${rows(body[3], 'td')}</tbody>`;
  if (foot[1].length) html += `<tfoot>${rows(foot[1], 'td')}</tfoot>`;
  return html + '</table>';
}
