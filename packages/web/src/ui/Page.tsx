import { useAppState } from './context';

export function metaString(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(metaString).join(', ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return metaString(o.name ?? o.text ?? o.literal ?? '');
  }
  return '';
}

export function metaAuthors(v: unknown): string[] {
  if (v == null) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr.map((a) => metaString(a)).filter(Boolean);
}

/** Live reference list at the end of the page (not editable). */
export function ReferencesSection() {
  const html = useAppState((s) => s.bibliographyHtml);
  if (!html) return null;
  return (
    <section className="qw-references" contentEditable={false} aria-label="References">
      <h2>References</h2>
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </section>
  );
}
