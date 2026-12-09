/**
 * Multi-column layouts for the formats that do not know `.columns`.
 *
 * The editor writes Reveal.js-style columns:
 *
 *     :::: {.columns}
 *     ::: {.column width="40%"}
 *     left
 *     :::
 *     ::: {.column width="60%"}
 *     right
 *     :::
 *     ::::
 *
 * Quarto honours that in HTML and Reveal.js only; in Typst, Word and LaTeX the columns would come out
 * stacked. On the export copy this filter turns each `.columns` div (all children `.column` divs) into a
 * Quarto layout div, `layout="[[40,60]]"`, which Quarto's own layout engine lays out as a borderless row
 * (a table in Word, a grid in Typst, minipages in LaTeX). Columns without a width share what is left of
 * 100 equally. HTML, Reveal.js and PowerPoint (which lay columns out themselves) are left alone.
 */

export const COLUMNS_FILTER = String.raw`-- qwrite: ::: {.columns} with ::: {.column width="40%"} children become a Quarto layout row outside HTML.
function Div(d)
  if FORMAT:match('html') or FORMAT:match('revealjs') or FORMAT:match('pptx') then return nil end
  if not d.classes:includes('columns') then return nil end
  local cols, widths = {}, {}
  for _, b in ipairs(d.content) do
    if b.t == 'Div' and b.classes:includes('column') then
      cols[#cols + 1] = b
      widths[#widths + 1] = tonumber((b.attributes['width'] or ''):match('^%s*([%d%.]+)%s*%%?%s*$'))
    elseif b.t ~= 'Null' then
      return nil
    end
  end
  if #cols < 2 then return nil end
  local sum, missing = 0, 0
  for i = 1, #cols do
    if widths[i] then sum = sum + widths[i] else missing = missing + 1 end
  end
  local share = missing > 0 and math.max(100 - sum, 1) / missing or 0
  local ws, cells = {}, {}
  for i, c in ipairs(cols) do
    ws[i] = string.format('%.4g', widths[i] or share)
    cells[i] = pandoc.Div(c.content)
  end
  return pandoc.Div(cells, { layout = '[[' .. table.concat(ws, ',') .. ']]' })
end
`;

/** Does the markdown (probably) hold a column layout: a fence `::: {.columns}` (or `::: columns`)? */
export function usesColumns(source: string): boolean {
  return /^[ \t]{0,3}:{3,}[ \t]*(?:\{[^}\n]*\.columns(?=[\s}])[^}\n]*\}|columns)[ \t]*:*[ \t]*$/m.test(source);
}
