/**
 * The reference list in exports: printed where `::: {#refs}` stands (else at the end), under one heading,
 * the same in every format. Left to itself each writer does something else: Word prints no heading, HTML one
 * only when the list is not placed, and Typst's own `#bibliography` goes at the very end whatever the div
 * says, under its own "Bibliography" title.
 *
 * The heading's text is the front matter's `reference-section-title` (Pandoc's key; "References" when it is
 * not set, no heading when it is empty). It is an unnumbered heading of the document's top level, so it is in
 * the table of contents. A heading the writer put right before the list stands in for it. Decks are left alone.
 * The page view follows the same rules (web: `computeDerived`, `useRefsTitle`).
 */

/** Lua: `place_references(doc)`. Part of the template cover filter, and of `REFS_FILTER` for other documents. */
export const REFS_LUA = String.raw`-- The reference list: at ::: {#refs}, else at the end, under a heading (reference-section-title; "References").
local function refs_title(meta)
  if meta['reference-section-title'] == nil then return 'References' end
  local t = pandoc.utils.stringify(meta['reference-section-title'])
  return t ~= '' and t or nil
end

local function refs_cited(doc)
  if doc.meta.nocite then return true end
  local found = false
  doc:walk({ Cite = function(c)
    for _, x in ipairs(c.citations) do
      if not x.id:match('^fig%-') and not x.id:match('^tbl%-') and not x.id:match('^sec%-') and not x.id:match('^eq%-') and not x.id:match('^lst%-') then found = true end
    end
  end })
  return found
end

local function refs_typst(meta)
  local function q(v) return '"' .. (pandoc.utils.stringify(v):gsub('\\', '\\\\'):gsub('"', '\\"')) .. '"' end
  local files = {}
  if pandoc.utils.type(meta.bibliography) == 'List' then
    for _, b in ipairs(meta.bibliography) do files[#files + 1] = q(b) end
  else
    files[1] = q(meta.bibliography)
  end
  local style = meta.csl or meta.bibliographystyle
  return pandoc.RawBlock('typst', '#bibliography((' .. table.concat(files, ', ') .. ',), title: none' .. (style and (', style: ' .. q(style)) or '') .. ')')
end

local function place_references(doc)
  local meta = doc.meta
  if not (FORMAT:match('typst') or FORMAT:match('docx') or FORMAT:match('html') or FORMAT:match('latex') or FORMAT:match('odt')) then return doc end
  if not (meta.bibliography or meta.references) or meta['suppress-bibliography'] == true then return doc end
  if FORMAT:match('html') and meta['citation-location'] and pandoc.utils.stringify(meta['citation-location']) == 'margin' then return doc end
  local method = meta['cite-method'] and pandoc.utils.stringify(meta['cite-method']) or 'citeproc'
  if FORMAT:match('latex') and method ~= 'citeproc' then return doc end
  if not refs_cited(doc) then return doc end
  -- Typst makes the list itself, unless the document asks for Pandoc's (citeproc: true: Quarto then writes typst-citations).
  local native = FORMAT:match('typst') and PANDOC_WRITER_OPTIONS.extensions:includes('citations')
  if native and not meta.bibliography then return doc end

  local level
  doc:walk({ Header = function(h) if not level or h.level < level then level = h.level end end })
  local title = refs_title(meta)
  local function heading(after)
    if not title or (after and after.t == 'Header') then return {} end
    return { pandoc.Header(level or 1, pandoc.Inlines(title), pandoc.Attr('bibliography', { 'unnumbered' })) }
  end

  local placed = false
  local function place(blocks, before)
    local out = pandoc.List()
    for _, b in ipairs(blocks) do
      if b.t == 'Div' and b.identifier == 'refs' and not placed then
        placed = true
        -- Text inside the div comes before the list (as Pandoc has it), and so before the heading.
        if #b.content > 0 then
          b.content:extend(heading(b.content[#b.content]))
        else
          out:extend(heading(before))
        end
        if native then
          out:extend(b.content)
          out:insert(refs_typst(meta))
        else
          out:insert(b)
        end
      else
        if b.t == 'Div' and not placed then
          local inner = place(b.content, before)
          if placed then b.content = inner end
        end
        out:insert(b)
      end
      -- Not text: the label qwrite-typst.lua puts after an unnumbered heading, and Quarto's empty hidden div.
      local empty = (b.t == 'RawBlock' and b.text:match('^#metadata%(none%)')) or (b.t == 'Div' and #b.content == 0 and b.identifier ~= 'refs')
      if not empty then before = b end
    end
    return out, before
  end
  local blocks, last = place(doc.blocks, nil)
  if not placed then
    blocks:extend(heading(last))
    blocks:insert(native and refs_typst(meta) or pandoc.Div({}, pandoc.Attr('refs')))
  end
  doc.blocks = blocks
  if native then
    -- Quarto's template would print the list again at the end.
    meta.bibliography = nil
    meta.csl = nil
    meta.bibliographystyle = nil
  end
  return doc
end
`;

/** The filter on its own, for exports of documents that are not on a qwrite template. Runs after Quarto's. */
export const REFS_FILTER = `${REFS_LUA}
function Pandoc(doc)
  return place_references(doc)
end
`;

/** Can the export of this document hold a reference list this filter should see to? */
export function usesReferenceList(source: string, meta: Record<string, unknown>, formatKey: string): boolean {
  if (/(^|-)(revealjs|pptx|beamer)$/.test(formatKey)) return false;
  return 'bibliography' in meta || 'references' in meta || /\{[^}\n]*#refs\b/.test(source);
}
