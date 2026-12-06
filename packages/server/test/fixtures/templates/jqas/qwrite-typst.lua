-- qwrite: Typst export fixes (unnumbered heading labels, table alignment).
function Header(h)
  if not FORMAT:match('typst') then return nil end
  if h.identifier == '' or not h.classes:includes('unnumbered') then return nil end
  if not h.identifier:match('^[%w_%-%.:]+$') then return nil end
  return { h, pandoc.RawBlock('typst', '#metadata(none) <' .. h.identifier .. '>') }
end

-- Pandoc turns \! into #h(-1em) in Typst (a full em); drop it rather than overlap the neighbouring symbols.
function Math(m)
  if not FORMAT:match('typst') then return nil end
  local t = m.text:gsub('\\!', function() return '' end)
  if t == m.text then return nil end
  m.text = t
  return m
end

local table_rule_added = false
function Table(tbl)
  if not FORMAT:match('typst') then return nil end
  if not table_rule_added and quarto and quarto.doc and quarto.doc.include_text then
    quarto.doc.include_text('in-header', '#show table: set par(justify: false)')
    table_rule_added = true
  end
  for i, spec in ipairs(tbl.colspecs) do
    if spec[1] == 'AlignDefault' then tbl.colspecs[i] = { 'AlignLeft', spec[2] } end
  end
  return tbl
end
