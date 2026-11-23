/**
 * Right-aligned text on a line: `### Senior Economist [2015 – present]{.right}` puts the date at the
 * right margin (a CV's dates, a letter's reference). Markdown has no tab stops, so a small Lua filter on
 * the export copy turns the `.right` span into each format's own way of doing it:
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
 */

export const RIGHT_ALIGN_FILTER = String.raw`-- qwrite: [text]{.right} puts text at the right margin (Word tab stop, Typst h(1fr), HTML float).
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
`;

/** Does the markdown (probably) hold a `.right` span: an attribute list with the class `right`? */
export function usesRightSpans(source: string): boolean {
  return /\]\{[^}\n]*\.right(?=[\s}])/.test(source);
}
