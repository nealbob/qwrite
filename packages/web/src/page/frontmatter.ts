/**
 * The YAML front matter as fields for the Details pane and the title block: what kind of value each
 * top-level key holds, the text to edit it as, and turning edited text back into a front-matter patch.
 * Maps and lists of maps are edited as YAML text (`raw`), which the server splices in verbatim, so
 * comments inside them survive. Keys whose YAML uses tags (`!expr`) or anchors/aliases are read-only.
 */
import YAML from 'yaml';

/** A `set` value `{ [RAW_YAML]: text }` asks the server to splice YAML text in as written (server doc.ts RAW_YAML). */
export const RAW_YAML = '$qwrite-yaml';

/** The `set` value for YAML text kept as written. */
export function rawYaml(text: string): Record<string, string> {
  return { [RAW_YAML]: text };
}

export type FieldKind = 'string' | 'text' | 'boolean' | 'number' | 'list' | 'yaml' | 'special';

export interface FmField {
  key: string;
  kind: FieldKind;
  /** The parsed value. */
  value: unknown;
  /** The value's YAML text as in the source (dedented), for the YAML editor and read-only display. */
  snippet: string;
}

/** The inside of a `---` … `---` front matter block's source, or null. */
export function yamlInner(source: string): string | null {
  const m = /^---[ \t]*\r?\n([\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(source);
  return m ? (m[1] ?? '') : null;
}

/** A value's text (after `key:`) as a standalone YAML snippet: its first line trimmed, the rest dedented. */
export function snippetOf(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '').split('\n');
  const first = lines[0].trim();
  const rest = lines.slice(1);
  const lead = (l: string) => /^ */.exec(l)![0].length;
  const indents = rest.filter((l) => l.trim()).map(lead);
  const n = indents.length ? Math.min(...indents) : 0;
  const body = rest.map((l) => (l.trim() ? l.slice(n) : ''));
  return (first ? [first, ...body] : body).join('\n');
}

function usesTagsOrAnchors(node: unknown): boolean {
  let found = false;
  if (!node) return false;
  YAML.visit(node as YAML.Node, {
    Node(_, n) {
      if (YAML.isAlias(n) || (n as YAML.Node).anchor || (n as YAML.Node).tag) {
        found = true;
        return YAML.visit.BREAK;
      }
    },
  });
  return found;
}

const isPlain = (v: unknown) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/** The top-level keys of the front matter, in order, with their kind. [] if it does not parse. */
export function analyzeFrontMatter(inner: string): FmField[] {
  const doc = YAML.parseDocument(inner);
  if (doc.errors.length || !YAML.isMap(doc.contents)) return [];
  const out: FmField[] = [];
  const all = (doc.toJS() ?? {}) as Record<string, unknown>;
  for (const p of doc.contents.items) {
    const keyNode = p.key as YAML.Node | null;
    if (!YAML.isScalar(keyNode) || !keyNode.range) continue;
    const key = String(keyNode.value);
    const v = p.value as YAML.Node | null;
    const start = inner.indexOf(':', keyNode.range[1]) + 1;
    let end = v?.range ? v.range[1] : start;
    if (inner[end - 1] !== '\n') end += /^[ \t]*(?:#[^\n]*)?/.exec(inner.slice(end))![0].length;
    const snippet = snippetOf(inner.slice(start, end));
    const value = all[key] ?? null;
    let kind: FieldKind;
    if (usesTagsOrAnchors(v)) kind = 'special';
    else if (value === null || typeof value === 'string') kind = typeof value === 'string' && value.includes('\n') ? 'text' : 'string';
    else if (typeof value === 'boolean') kind = 'boolean';
    else if (typeof value === 'number') kind = 'number';
    // A list of plain values is edited one per line, unless it has comments (kept only as YAML text).
    else if (Array.isArray(value) && value.every(isPlain) && !/(^|\s)#/.test(snippet)) kind = 'list';
    else kind = 'yaml';
    out.push({ key, kind, value, snippet });
  }
  return out;
}

/** The value to show in the field's editor. */
export function fieldText(f: FmField): string | boolean {
  switch (f.kind) {
    case 'boolean':
      return f.value === true;
    case 'string':
    case 'text':
      return f.value == null ? '' : String(f.value);
    case 'number':
      return String(f.value);
    case 'list':
      return (f.value as unknown[]).map(String).join('\n');
    default:
      return f.snippet;
  }
}

/** Why `text` is not valid YAML, or null. */
export function yamlError(text: string): string | null {
  if (/^(?:---|\.\.\.)[ \t]*$/m.test(text)) return 'A line of only "---" or "..." is not allowed here.';
  const d = YAML.parseDocument(text);
  return d.errors.length ? d.errors[0].message.split('\n')[0] : null;
}

export type FieldEdit = { set: unknown } | { raw: string } | { error: string };

/** Turn the edited text of field `f` back into a value to save. */
export function editedValue(f: FmField, text: string | boolean): FieldEdit {
  switch (f.kind) {
    case 'boolean':
      return { set: text === true };
    case 'string':
      return { set: String(text).trim() };
    case 'text':
      return { set: String(text).replace(/\s+$/, '') };
    case 'number': {
      const t = String(text).trim();
      const n = Number(t);
      return t === '' || !Number.isFinite(n) ? { error: 'Not a number.' } : { set: n };
    }
    case 'list': {
      const orig = f.value as unknown[];
      const items = String(text)
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => orig.find((o) => String(o) === s) ?? s);
      return { set: items };
    }
    case 'yaml': {
      const err = yamlError(String(text));
      return err ? { error: err } : { raw: String(text) };
    }
    default:
      return { error: 'Edit this field in the source view.' };
  }
}

/**
 * The value for a field added by name: YAML for lists, maps, numbers and true/false (so `[a, b]` or
 * `true` mean what they say), anything else as a plain string.
 */
export function addedValue(text: string): FieldEdit {
  const t = text.replace(/\s+$/, '');
  if (!t.trim()) return { error: 'Enter a value.' };
  const d = YAML.parseDocument(t);
  if (d.errors.length || /^(?:---|\.\.\.)[ \t]*$/m.test(t)) return { set: t.trim() };
  const v = d.toJS() as unknown;
  // One line like "Note: a colon" is text, not a one-key map.
  const oneLineMap = !t.includes('\n') && YAML.isMap(d.contents) && !d.contents.flow;
  if (typeof v === 'string' || v == null || oneLineMap) return { set: t.includes('\n') ? t : t.trim() };
  return { raw: t };
}

/** Why `key` cannot be added as a new field, or null. */
export function newKeyError(key: string, existing: Iterable<string>): string | null {
  const k = key.trim();
  if (!k) return 'Enter a field name.';
  if (/[\n:#]/.test(k) || /^[-?!&*|>'"%@`[\]{},]/.test(k)) return 'Use letters, numbers, - and _ in the name.';
  for (const e of existing) if (e === k) return `"${k}" is already there.`;
  return null;
}

/** A short description of a map or list value, for a collapsed field. */
export function summarize(v: unknown): string {
  if (Array.isArray(v)) return `${v.length} item${v.length === 1 ? '' : 's'}`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    const shown = keys.slice(0, 4).join(', ');
    return keys.length > 4 ? `${shown}, …` : shown || 'empty';
  }
  return String(v ?? '');
}

/** Whether the front matter asks for a table of contents (`toc:` at the top, or under a format). */
export function tocEnabled(meta: Record<string, unknown> | undefined): boolean {
  const on = (v: unknown) => v === true || v === 'true' || v === 'yes';
  if (!meta) return false;
  if (on(meta.toc)) return true;
  const f = meta.format;
  const entries = Array.isArray(f) ? f : f && typeof f === 'object' ? Object.values(f) : [];
  return entries.some((e) => {
    if (!e || typeof e !== 'object') return false;
    const o = e as Record<string, unknown>;
    return on(o.toc) || Object.values(o).some((x) => !!x && typeof x === 'object' && on((x as Record<string, unknown>).toc));
  });
}
