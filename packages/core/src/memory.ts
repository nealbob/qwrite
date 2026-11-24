/**
 * Writing memory: tag normalisation and matching (pure; the server reads and writes the files).
 * See docs/WRITING_MEMORY.md.
 */
import { MEMORY_SCOPES, MEMORY_TAG_KEYS, type MemoryEntry, type MemoryTags } from './types.js';

export const emptyMemoryTags = (): MemoryTags => ({ genre: [], venue: [], audience: [] });

/** "Journal article" -> "journal-article"; "ABARES" -> "abares". */
export function slugTag(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

const list = (v: unknown): string[] => {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : v == null ? [] : [String(v)];
  const out: string[] = [];
  for (const x of raw) {
    if (typeof x !== 'string' && typeof x !== 'number') continue;
    const t = slugTag(String(x));
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
};

/** Tags from YAML (`{genre: "report", venue: [ABARES]}`); unknown keys are ignored. */
export function normalizeMemoryTags(v: unknown): MemoryTags {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  return { genre: list(o.genre), venue: list(o.venue), audience: list(o.audience) };
}

export function mergeMemoryTags(...all: Array<MemoryTags | null | undefined>): MemoryTags {
  const out = emptyMemoryTags();
  for (const t of all) {
    if (!t) continue;
    for (const k of MEMORY_TAG_KEYS) for (const x of t[k]) if (!out[k].includes(x)) out[k].push(x);
  }
  return out;
}

/**
 * Whether a memory applies to a document with tags `doc`: every dimension the memory names
 * (genre, venue, audience) must share a tag with the document. A memory with no tags applies to all.
 * A memory for documents using a template applies to those documents whatever their tags.
 */
export function memoryApplies(entry: Pick<MemoryEntry, 'appliesTo'>, doc: MemoryTags): boolean {
  return MEMORY_TAG_KEYS.every((k) => entry.appliesTo[k].length === 0 || entry.appliesTo[k].some((t) => doc[k].includes(t)));
}

/** Project first, then template, then user; by name within a scope. */
export function sortMemories<T extends Pick<MemoryEntry, 'scope' | 'name'>>(entries: T[]): T[] {
  return [...entries].sort((a, b) => MEMORY_SCOPES.indexOf(a.scope) - MEMORY_SCOPES.indexOf(b.scope) || a.name.localeCompare(b.name));
}

/** A memory's file name: a lower-case slug of up to 64 characters. */
export function isMemoryName(s: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(s);
}
