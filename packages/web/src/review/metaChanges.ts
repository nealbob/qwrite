import type { Change, DocPayload } from '@qwrite/core/types';
import { matchesFilter, type AuthorBook, type AuthorFilter } from './authors';

export type MetaChangeSeg =
  | { kind: 'text'; text: string }
  | { kind: 'del'; text: string; changeId: string; author: string; cls: string }
  | { kind: 'ins'; text: string; changeId: string; author: string; cls: string };

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Strip matching outer YAML quotes from a scalar string. */
function stripOuterQuotes(raw: string): { inner: string; lead: number; trail: number; quote: '"' | "'" | null } {
  const trimmed = raw.trimEnd();
  const trailWs = raw.length - trimmed.length;
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return {
      inner: trimmed.slice(1, -1),
      lead: 1,
      trail: 1 + trailWs,
      quote: trimmed[0] as '"' | "'",
    };
  }
  return { inner: trimmed, lead: 0, trail: trailWs, quote: null };
}

/** Locate the value span `[valStart, valEnd]` (file offsets) of a top-level YAML scalar key. */
function findYamlScalarSpan(
  yamlText: string,
  yamlStart: number,
  key: string,
): { lineStart: number; lineEnd: number; valStart: number; valEnd: number; quote: '"' | "'" | null } | null {
  // Only handle single-segment top-level keys (e.g. `title`, `subtitle`, `date`).
  if (!key || key.includes('.')) return null;
  const lines = yamlText.split('\n');
  let off = yamlStart;
  const keyRe = new RegExp(`^${escapeRe(key)}:[ \\t]*(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const lineStart = off;
    const lineEnd = off + line.length;
    off += rawLine.length + 1;
    // Skip YAML fence lines (`---` / `...`)
    if (i === 0 && /^---\s*$/.test(line)) continue;
    if (/^(---|\.\.\.)\s*$/.test(line)) break;
    const m = line.match(keyRe);
    if (!m) continue;
    const afterColon = m[1];
    // Skip block scalars or empty-value nested maps
    if (!afterColon || /^[|>][-+]?$/.test(afterColon.trim())) return null;
    const rawValStart = lineEnd - afterColon.length;
    const q = stripOuterQuotes(afterColon);
    return {
      lineStart,
      lineEnd,
      valStart: rawValStart + q.lead,
      valEnd: lineEnd - q.trail,
      quote: q.quote,
    };
  }
  return null;
}

/** Clean YAML quote delimiters from deleted text when a change touched a quote boundary. */
function cleanDeleted(raw: string, quote: '"' | "'" | null, touchesStart: boolean, touchesEnd: boolean): string {
  let s = raw;
  if (touchesStart && (s.startsWith('"') || s.startsWith("'"))) s = s.slice(1);
  if (touchesEnd && (s.endsWith('"') || s.endsWith("'"))) s = s.slice(0, -1);
  if (quote === '"') s = s.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  else if (quote === "'") s = s.replace(/''/g, "'");
  return s;
}

function unescapeYamlScalar(s: string, quote: '"' | "'" | null): string {
  if (quote === '"') return s.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  if (quote === "'") return s.replace(/''/g, "'");
  return s;
}

/**
 * Compute inline tracked-change segments (plain text, deletions, insertions) for a front-matter
 * metadata field (such as `title`, `subtitle`, `date`) shown on the page.
 * Returns `null` when there are no visible tracked changes for this field.
 */
export function metaFieldSegments(
  payload: Pick<DocPayload, 'text' | 'blocks'> | null | undefined,
  key: string | null,
  changes: Change[],
  filter: AuthorFilter,
  book: AuthorBook,
): MetaChangeSeg[] | null {
  if (!payload || !key || !changes.length) return null;
  const yamlBlock = payload.blocks[0];
  if (!yamlBlock || yamlBlock.kind !== 'yaml') return null;

  const visible = changes.filter((c) => matchesFilter(c, filter) && c.curStart <= yamlBlock.end);
  if (!visible.length) return null;

  const span = findYamlScalarSpan(yamlBlock.source, yamlBlock.start, key);
  if (!span) {
    // Field was deleted from YAML: check if a visible change deleted its `key: value` line.
    const keyRe = new RegExp(`^${escapeRe(key)}:[ \\t]*(.+)$`, 'm');
    for (const c of visible) {
      const m = c.deleted.match(keyRe);
      if (m) {
        const q = stripOuterQuotes(m[1].replace(/\r$/, ''));
        const deletedText = unescapeYamlScalar(q.inner, q.quote);
        if (deletedText) {
          return [{ kind: 'del', text: deletedText, changeId: c.id, author: c.author, cls: book.cls(c.author, c.authorKind) }];
        }
      }
    }
    return null;
  }

  // Changes that touch this key's value (or its immediate quote boundaries).
  const relevant = visible
    .filter((c) => {
      const overlapsLine = c.curStart <= span.lineEnd && c.curEnd >= span.lineStart;
      if (!overlapsLine) return false;
      // Ignore changes strictly before the value (e.g. touching a previous key).
      if (c.curEnd < span.valStart - 1) return false;
      // Ignore pure-insertion/deletion strictly after the closing quote.
      if (c.curStart > span.valEnd + 1) return false;
      return true;
    })
    .sort((a, b) => a.curStart - b.curStart || a.curEnd - b.curEnd);

  if (!relevant.length) return null;

  const text = payload.text;
  const segs: MetaChangeSeg[] = [];
  let cursor = span.valStart;
  let hasMarkup = false;

  for (const c of relevant) {
    const insStart = Math.max(span.valStart, Math.min(span.valEnd, c.curStart));
    const insEnd = Math.max(insStart, Math.min(span.valEnd, c.curEnd));
    if (insStart > cursor) {
      const plain = unescapeYamlScalar(text.slice(cursor, insStart), span.quote);
      if (plain) segs.push({ kind: 'text', text: plain });
    }
    const cls = book.cls(c.author, c.authorKind);
    if (c.deleted) {
      // If the deletion spanned across the key prefix (e.g. whole-line replace), strip `key: `.
      let delRaw = c.deleted;
      if (c.curStart <= span.lineStart + key.length + 1) {
        delRaw = delRaw.replace(new RegExp(`^${escapeRe(key)}:[ \\t]*`), '');
      }
      const delText = cleanDeleted(delRaw, span.quote, c.curStart <= span.valStart, c.curEnd >= span.valEnd);
      if (delText) {
        segs.push({ kind: 'del', text: delText, changeId: c.id, author: c.author, cls });
        hasMarkup = true;
      }
    }
    if (insEnd > insStart) {
      const insText = unescapeYamlScalar(text.slice(insStart, insEnd), span.quote);
      if (insText) {
        segs.push({ kind: 'ins', text: insText, changeId: c.id, author: c.author, cls });
        hasMarkup = true;
      }
    }
    cursor = Math.max(cursor, insEnd);
  }

  if (cursor < span.valEnd) {
    const tail = unescapeYamlScalar(text.slice(cursor, span.valEnd), span.quote);
    if (tail) segs.push({ kind: 'text', text: tail });
  }

  return hasMarkup ? segs : null;
}
