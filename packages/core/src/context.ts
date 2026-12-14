/** The `qwrite.context` front matter: files, folders and URLs behind a document, each with what it is. */

export interface ContextItem {
  /** A local path (relative to the document's folder) or a URL. */
  path: string;
  /** What it is, e.g. "Data analysis code". */
  description?: string;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Trimmed items, blank rows dropped. Plain strings are paths without a description. */
export function cleanContext(list: unknown): ContextItem[] {
  const items = Array.isArray(list) ? list : typeof list === 'string' ? list.split(/\r?\n/) : [];
  return items.flatMap((x: unknown) => {
    const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
    const path = o ? text(o.path) : text(x);
    const description = o ? text(o.description) : '';
    return path || description ? [description ? { path, description } : { path }] : [];
  });
}

/** The context of a `qwrite:` map (`context`, else the older `links` list). */
export function contextItems(qwrite: unknown): ContextItem[] {
  const q = qwrite && typeof qwrite === 'object' && !Array.isArray(qwrite) ? (qwrite as Record<string, unknown>) : null;
  return cleanContext(q?.context ?? q?.links);
}

/** One item on one line, for an AI assistant. */
export function contextLabel(c: ContextItem): string {
  return c.description ? `${c.description}: ${c.path || '(no path)'}` : c.path;
}
