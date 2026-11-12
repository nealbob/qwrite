import type { BibEntry } from '@qwrite/core/types';

interface CslName {
  family?: string;
  given?: string;
  literal?: string;
}

export function bibAuthors(e: BibEntry, max = 2): string {
  const names = ((e.author ?? e.editor ?? []) as CslName[]).map((n) => n.family ?? n.literal ?? n.given ?? '');
  if (!names.length) return '';
  if (names.length > max) return `${names[0]} et al.`;
  return names.join(' & ');
}

export function bibYear(e: BibEntry): string {
  const issued = e.issued as { 'date-parts'?: unknown[][]; literal?: string } | undefined;
  const y = issued?.['date-parts']?.[0]?.[0];
  return y != null ? String(y) : (issued?.literal ?? '');
}

export function bibTitle(e: BibEntry): string {
  return String(e.title ?? '');
}

export function bibAuthorYear(e: BibEntry): string {
  const a = bibAuthors(e);
  const y = bibYear(e);
  return [a, y].filter(Boolean).join(' ');
}
