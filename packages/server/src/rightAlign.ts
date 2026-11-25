/**
 * Alignment the markdown cannot express on its own, carried out by a small Lua filter on the export copy.
 *
 * Right-aligned text on a line: `### Senior Economist [2015 – present]{.right}` puts the date at the
 * right margin (a CV's dates, a letter's reference). Markdown has no tab stops, so the `.right` span
 * becomes each format's own way of doing it:
 *
 * - Word: a tab run before the text. qwrite templates give the Normal style (and so every paragraph
 *   style) a right tab stop at the text width; with another reference document the tab goes to the next
 *   default stop. (Word's positional tab, `w:ptab`, needs no tab stop but LibreOffice reads it as a plain tab.)
 * - Typst: `#h(1fr)`, which fills the rest of the line. The `;` ends the embedded expression, so text
 *   starting with `(` or `[` is not read as more arguments.
 * - HTML: the span floats right (an inline style, so it works without the template's CSS too).
 * - LaTeX: `\hfill`.
 *
 * The span is meant to end its line; text after it follows it at the right margin.
 *
 * Centred or right-aligned paragraphs: a fenced div `::: {.center}` or `::: {.right}` around them (the
 * Align buttons). The filter tells the two `.right`s apart by element: a Span is the margin text above, a
 * Div aligns whole blocks.
 *
 * - Word: Pandoc has no paragraph alignment, so each paragraph (and heading, list item) in the div gets a
 *   hidden bookmark `_qwalign_center` / `_qwalign_right`; the export then sets that paragraph's alignment
 *   and drops the bookmark (see alignParagraphsXml). The div itself is dropped.
 * - Typst: `#align(center)[…]` / `#align(right)[…]` around the blocks.
 * - LaTeX: the `center` / `flushright` environments.
 * - HTML: an inline `text-align` on the div.
 */

export const RIGHT_ALIGN_FILTER = String.raw`-- qwrite: [text]{.right} puts text at the right margin (Word tab stop, Typst h(1fr), HTML float);
-- ::: {.center} and ::: {.right} align whole paragraphs.
function Span(s)
  if not s.classes:includes('right') then return nil end
  local out
  if FORMAT:match('docx') then
    out = { pandoc.RawInline('openxml', '<w:r><w:tab/></w:r>') }
  elseif FORMAT:match('typst') then
    out = { pandoc.RawInline('typst', '#h(1fr);') }
  elseif FORMAT:match('latex') then
    out = { pandoc.RawInline('latex', '\\hfill{}') }
  elseif FORMAT:match('html') then
    local style = s.attributes['style']
    s.attributes['style'] = 'float: right;' .. (style and (' ' .. style) or '')
    return s
  else
    return nil
  end
  for _, x in ipairs(s.content) do out[#out + 1] = x end
  return out
end

local qwalign_id = 900000

local function qwalign_mark(align)
  return function(el)
    qwalign_id = qwalign_id + 1
    local id = tostring(qwalign_id)
    table.insert(el.content, 1, pandoc.RawInline('openxml',
      '<w:bookmarkStart w:id="' .. id .. '" w:name="_qwalign_' .. align .. '"/><w:bookmarkEnd w:id="' .. id .. '"/>'))
    return el
  end
end

function Div(d)
  local align = d.classes:includes('center') and 'center' or (d.classes:includes('right') and 'right' or nil)
  if not align then return nil end
  if FORMAT:match('docx') then
    local mark = qwalign_mark(align)
    return d:walk({ Para = mark, Plain = mark, Header = mark }).content
  elseif FORMAT:match('typst') then
    local out = { pandoc.RawBlock('typst', '#align(' .. align .. ')[') }
    for _, b in ipairs(d.content) do out[#out + 1] = b end
    out[#out + 1] = pandoc.RawBlock('typst', ']')
    return out
  elseif FORMAT:match('latex') then
    local env = align == 'center' and 'center' or 'flushright'
    local out = { pandoc.RawBlock('latex', '\\begin{' .. env .. '}') }
    for _, b in ipairs(d.content) do out[#out + 1] = b end
    out[#out + 1] = pandoc.RawBlock('latex', '\\end{' .. env .. '}')
    return out
  elseif FORMAT:match('html') then
    local style = d.attributes['style']
    d.attributes['style'] = 'text-align: ' .. align .. ';' .. (style and (' ' .. style) or '')
    return d
  end
  return nil
end
`;

/** Does the markdown (probably) hold a `.right` span: an attribute list with the class `right`? */
export function usesRightSpans(source: string): boolean {
  return /\]\{[^}\n]*\.right(?=[\s}])/.test(source);
}

/** Does the markdown (probably) hold an alignment div: a fence `::: {.center}`, `::: right` and the like? */
export function usesAlignDivs(source: string): boolean {
  return /^[ \t]{0,3}:{3,}[ \t]*(?:\{[^}\n]*\.(?:center|right)(?=[\s}])[^}\n]*\}|(?:center|right))[ \t]*:*[ \t]*$/m.test(source);
}

/** Does the export copy need the alignment filter? */
export function usesAlignment(source: string): boolean {
  return usesRightSpans(source) || usesAlignDivs(source);
}

// ---------------------------------------------------------------------------
// Word: paragraph alignment from the filter's bookmarks

const MARK = /<w:bookmarkStart w:id="(\d+)" w:name="_qwalign_(center|right)"\s*\/>\s*<w:bookmarkEnd w:id="\1"\s*\/>/;
/** pPr children that come after `w:jc` in the schema's order; `w:jc` goes before the first of them. */
const AFTER_JC = /<w:(?:textDirection|textAlignment|textboxTightWrap|outlineLvl|divId|cnfStyle|rPr|sectPr|pPrChange)\b/;

/** One paragraph with its alignment set to `align` (any `w:jc` it had is replaced). */
function alignParagraph(p: string, align: string): string {
  const jc = `<w:jc w:val="${align}" />`;
  const open = /^<w:p\b[^>]*>/.exec(p)![0];
  let rest = p.slice(open.length);
  const ppr = /^\s*<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(rest);
  if (!ppr) return open + `<w:pPr>${jc}</w:pPr>` + rest;
  let inner = ppr[1].replace(/<w:jc\b[^>]*\/>/g, '');
  const at = AFTER_JC.exec(inner);
  inner = at ? inner.slice(0, at.index) + jc + inner.slice(at.index) : inner + jc;
  rest = rest.slice(0, ppr.index) + `<w:pPr>${inner}</w:pPr>` + rest.slice(ppr.index + ppr[0].length);
  return open + rest;
}

/**
 * document.xml with each paragraph that holds a `_qwalign_*` bookmark (see the filter) aligned and the
 * bookmark removed; null when there were none.
 */
export function alignParagraphsXml(xml: string): string | null {
  if (!xml.includes('_qwalign_')) return null;
  return xml.replace(/<w:p(?=[\s>])[^>]*>[\s\S]*?<\/w:p>/g, (p) => {
    const m = MARK.exec(p);
    if (!m) return p;
    return alignParagraph(p.slice(0, m.index) + p.slice(m.index + m[0].length), m[2]);
  });
}
