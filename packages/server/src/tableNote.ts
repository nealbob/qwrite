/**
 * Table notes (`::: {.table-note}`) in exports. The user's project carries nothing for them: the export
 * copy gets a small Lua filter (written next to it, removed with the other temp files) appended to its
 * `filters:`, and a Word export is post-processed so the "Table Note" paragraph style is small.
 *
 * - HTML: the div stays; a CSS rule is added to the page head (`quarto.doc.include_text`).
 * - Word: the div gets `custom-style="Table Note"` (a named style the user can restyle in Word). Pandoc
 *   creates that style based on Body Text when the reference document does not define it, which would be
 *   full size, so `shrinkDocxTableNoteStyle` then gives a style *created by pandoc* (no run properties)
 *   0.85 of the document's body font size and tight spacing. A "Table Note" style defined in the user's
 *   own reference-doc has run properties and is left exactly as the user defined it.
 * - Typst: the content is wrapped in `#block[#set text(size: 0.85em) ...]` (raw Typst).
 * - LaTeX: `{\footnotesize ... \par}`.
 */
import YAML from 'yaml';
import zlib from 'node:zlib';
import { patchYamlText, yamlParts } from './doc.js';

export const TABLE_NOTE_FILTER = String.raw`-- qwrite: show ::: {.table-note} divs as small text in every output format.
local CSS = '<style>.table-note{font-size:.85em;line-height:1.35;margin-top:-.5em}.table-note p{margin-bottom:.35em}</style>'
local css_added = false

local function wrap(fmt, open, close, div)
  local out = { pandoc.RawBlock(fmt, open) }
  for _, b in ipairs(div.content) do out[#out + 1] = b end
  out[#out + 1] = pandoc.RawBlock(fmt, close)
  return out
end

function Div(div)
  if not div.classes:includes('table-note') then return nil end
  if FORMAT:match('docx') then
    if div.attributes['custom-style'] == nil then div.attributes['custom-style'] = 'Table Note' end
    return div
  elseif FORMAT:match('typst') then
    return wrap('typst', '#block(above: 0.6em, below: 1em)[#set text(size: 0.85em); #set par(leading: 0.5em, spacing: 0.6em)', ']', div)
  elseif FORMAT:match('latex') or FORMAT:match('beamer') then
    return wrap('latex', [[{\footnotesize]], [[\par}]], div)
  elseif FORMAT:match('html') then
    if not css_added and quarto and quarto.doc and quarto.doc.include_text then
      quarto.doc.include_text('in-header', CSS)
      css_added = true
    end
    return nil
  end
  return nil
end
`;

/** Does the markdown hold a `::: {.table-note}` div (an opening fence with that class)? */
export function usesTableNote(source: string): boolean {
  return /^[ \t]{0,3}:{3,}[ \t]*\{[^}\n]*\.table-note\b[^}\n]*\}/m.test(source) || /^[ \t]{0,3}:{3,}[ \t]*table-note[ \t]*$/m.test(source);
}

/**
 * Append `filter` to the front matter's `filters:` (a list, a single string, or none), keeping the
 * user's own filters first and in order. Adds front matter when the text has none.
 */
export function appendFilter(source: string, filter: string | { path: string; at: string }): string {
  const y = yamlParts(source);
  if (!y) return `---\nfilters:\n  - ${JSON.stringify(filter)}\n---\n\n${source}`;
  let cur: unknown;
  try {
    cur = (YAML.parse(y.inner) as Record<string, unknown> | null)?.filters;
  } catch {
    cur = undefined;
  }
  const list = cur == null ? [] : Array.isArray(cur) ? [...cur] : [cur];
  list.push(filter);
  return y.open + patchYamlText(y.inner, { filters: list }, []) + y.close + y.rest;
}

// ---------------------------------------------------------------------------
// Word: make a pandoc-created "Table Note" style small

/** Half-points of the body text: the Normal style's size, else the document default, else 12 pt. */
function bodyHalfPoints(styles: string): number {
  const normal = /<w:style\b[^>]*w:styleId="Normal"[^>]*>([\s\S]*?)<\/w:style>/.exec(styles)?.[1] ?? '';
  const sz = (s: string) => {
    const m = /<w:sz\s+w:val="(\d+)"/.exec(s);
    return m ? Number(m[1]) : null;
  };
  const defaults = /<w:rPrDefault>([\s\S]*?)<\/w:rPrDefault>/.exec(styles)?.[1] ?? '';
  return sz(normal) ?? sz(defaults) ?? 24;
}

/** styles.xml with the TableNote style made small; null when there is nothing to change. */
export function shrinkTableNoteStyleXml(styles: string): string | null {
  const re = /(<w:style\b[^>]*w:styleId="TableNote"[^>]*>)([\s\S]*?)(<\/w:style>)/;
  const m = re.exec(styles);
  if (!m || /<w:rPr\b/.test(m[2])) return null; // missing, or defined by the user's reference doc
  const size = Math.max(12, Math.round(bodyHalfPoints(styles) * 0.85));
  const props =
    '<w:pPr><w:spacing w:before="0" w:after="80" w:line="240" w:lineRule="auto" /></w:pPr>' +
    `<w:rPr><w:sz w:val="${size}" /><w:szCs w:val="${size}" /></w:rPr>`;
  // pPr/rPr come after name/basedOn/next/link/qFormat etc. in the schema order: put them last.
  return styles.slice(0, m.index) + m[1] + m[2].replace(/(<w:pPr\b[\s\S]*?<\/w:pPr>|<w:pPr\b[^>]*\/>)/, '') + props + m[3] + styles.slice(m.index + m[0].length);
}

/** Rewrite word/styles.xml in a .docx (a zip); returns null when the file needs no change. */
export function shrinkDocxTableNoteStyle(docx: Buffer): Buffer | null {
  const entries = readZip(docx);
  const st = entries.find((e) => e.name === 'word/styles.xml');
  if (!st) return null;
  const next = shrinkTableNoteStyleXml(st.data().toString('utf8'));
  if (next === null) return null;
  st.replace(Buffer.from(next, 'utf8'));
  return writeZip(entries);
}

// ---------------------------------------------------------------------------
// Minimal zip reader/writer (stored and deflated entries, no zip64): enough for a pandoc .docx.

export interface ZipEntry {
  name: string;
  nameRaw: Buffer;
  method: number;
  time: number;
  date: number;
  crc: number;
  usize: number;
  compressed: Buffer;
  extAttr: number;
  verMade: number;
  data(): Buffer;
  replace(data: Buffer): void;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function readZip(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip central directory');
    const verMade = buf.readUInt16LE(p + 4);
    const method = buf.readUInt16LE(p + 10);
    const time = buf.readUInt16LE(p + 12);
    const date = buf.readUInt16LE(p + 14);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const extAttr = buf.readUInt32LE(p + 38);
    const local = buf.readUInt32LE(p + 42);
    const nameRaw = Buffer.from(buf.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('bad zip local header');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const e: ZipEntry = {
      name: nameRaw.toString('utf8'),
      nameRaw,
      method,
      time,
      date,
      crc,
      usize,
      compressed: Buffer.from(buf.subarray(start, start + csize)),
      extAttr,
      verMade,
      data() {
        if (this.method === 0) return this.compressed;
        if (this.method === 8) return zlib.inflateRawSync(this.compressed);
        throw new Error(`unsupported zip method ${this.method}`);
      },
      replace(data: Buffer) {
        this.method = 8;
        this.compressed = zlib.deflateRawSync(data);
        this.crc = crc32(data);
        this.usize = data.length;
      },
    };
    out.push(e);
  }
  return out;
}

/** A new (deflated) entry for {@link writeZip}, dated 1980-01-01 so the same input gives the same bytes. */
export function zipEntry(name: string, data: Buffer): ZipEntry {
  const nameRaw = Buffer.from(name, 'utf8');
  const entry: ZipEntry = {
    name,
    nameRaw,
    method: 8,
    time: 0,
    date: (1 << 5) | 1,
    crc: 0,
    usize: 0,
    compressed: Buffer.alloc(0),
    extAttr: 0,
    verMade: 20,
    data() {
      return this.method === 0 ? this.compressed : zlib.inflateRawSync(this.compressed);
    },
    replace(data: Buffer) {
      this.method = 8;
      this.compressed = zlib.deflateRawSync(data);
      this.crc = crc32(data);
      this.usize = data.length;
    },
  };
  entry.replace(data);
  return entry;
}

export function writeZip(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let off = 0;
  for (const e of entries) {
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0800, 6); // UTF-8 names, sizes in the header (no data descriptor)
    h.writeUInt16LE(e.method, 8);
    h.writeUInt16LE(e.time, 10);
    h.writeUInt16LE(e.date, 12);
    h.writeUInt32LE(e.crc, 14);
    h.writeUInt32LE(e.compressed.length, 18);
    h.writeUInt32LE(e.usize, 22);
    h.writeUInt16LE(e.nameRaw.length, 26);
    h.writeUInt16LE(0, 28);
    parts.push(h, e.nameRaw, e.compressed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(e.verMade, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(e.method, 10);
    c.writeUInt16LE(e.time, 12);
    c.writeUInt16LE(e.date, 14);
    c.writeUInt32LE(e.crc, 16);
    c.writeUInt32LE(e.compressed.length, 20);
    c.writeUInt32LE(e.usize, 24);
    c.writeUInt16LE(e.nameRaw.length, 28);
    c.writeUInt32LE(e.extAttr, 38);
    c.writeUInt32LE(off, 42);
    central.push(c, e.nameRaw);
    off += 30 + e.nameRaw.length + e.compressed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
