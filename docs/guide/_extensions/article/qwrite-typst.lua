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

local function tbl_classes(tbl)
  local set = {}
  for _, c in ipairs(tbl.classes or {}) do set[c] = true end
  -- Caption attributes ({#tbl-x .bordered .tbl-align-left}) may still sit at the end of caption.long before Quarto moves them.
  local cap = tbl.caption and tbl.caption.long
  if cap and #cap > 0 then
    local text = pandoc.utils.stringify(cap)
    local attr = text:match('%{([^}]+)%}%s*$')
    if attr then
      for cls in attr:gmatch('%.([%w_%-]+)') do set[cls] = true end
    end
  end
  return set
end

local table_rule_added = false
function Table(tbl)
  if not FORMAT:match('typst') then return nil end
  if not table_rule_added and quarto and quarto.doc and quarto.doc.include_text then
    quarto.doc.include_text('in-header', table.concat({
      '#let qw-tbl-frame = state("qw-tbl-frame", true)',
      '#show table: set par(justify: false)',
      '#set table(inset: (x: 5.4pt, y: 6.5pt))',
      '#set table.hline(stroke: 0.5pt)',
      '#show table: it => context { if qw-tbl-frame.get() { block(stroke: (top: 0.8pt, bottom: 0.8pt), it) } else { it } }',
    }, '\n'))
    table_rule_added = true
  end
  for i, spec in ipairs(tbl.colspecs) do
    if spec[1] == 'AlignDefault' then tbl.colspecs[i] = { 'AlignLeft', spec[2] } end
  end
  local cls = tbl_classes(tbl)
  local pre = {}
  local post = {}
  if cls['borderless'] then
    pre[#pre + 1] = '#qw-tbl-frame.update(false)'
    pre[#pre + 1] = '#set table(stroke: none)'
    pre[#pre + 1] = '#show table.hline: none'
    post[#post + 1] = '#qw-tbl-frame.update(true)'
  elseif cls['bordered'] or cls['grid'] then
    pre[#pre + 1] = '#qw-tbl-frame.update(false)'
    pre[#pre + 1] = '#set table(stroke: 0.5pt + luma(150))'
    post[#post + 1] = '#qw-tbl-frame.update(true)'
  elseif cls['horizontal'] then
    pre[#pre + 1] = '#qw-tbl-frame.update(true)'
    pre[#pre + 1] = '#set table(stroke: (x, y) => (bottom: 0.4pt + luma(190)))'
  end
  if cls['striped'] then
    pre[#pre + 1] = '#set table(fill: (_, y) => if y > 0 and calc.odd(y) { luma(245) })'
  end
  local align = cls['tbl-align-left'] and 'left' or (cls['tbl-align-right'] and 'right' or (cls['tbl-align-center'] and 'center' or nil))
  if align then
    pre[#pre + 1] = '#show figure: set align(' .. align .. ')'
    pre[#pre + 1] = '#set align(' .. align .. ')'
  end
  if #pre > 0 then
    local out = { pandoc.RawBlock('typst', '#[\n' .. table.concat(pre, '\n')) }
    out[#out + 1] = tbl
    out[#out + 1] = pandoc.RawBlock('typst', (#post > 0 and (table.concat(post, '\n') .. '\n') or '') .. ']')
    return out
  end
  return tbl
end
