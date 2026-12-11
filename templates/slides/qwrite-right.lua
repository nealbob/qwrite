-- qwrite: [text]{.right} puts text at the right margin (Word tab stop, Typst h(1fr), HTML float);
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
