/**
 * Author colours and filters. The human is blue; every other author (each AI
 * client, "Outside edit", other people committing to the repo) gets a stable
 * colour slot from the server (ChangesResponse.authors, persisted per
 * document), drawn from a small colour-blind-safe palette that wraps. Logic
 * (tracking, folding, "Mine") uses self (the user's own edits; other people
 * committing to the repo are kind 'human' but not self); colour uses the name.
 * Pure: unit-tested.
 */
import { OUTSIDE_EDIT_AUTHOR, PRE_HISTORY_AUTHOR, isSelf, isTemplateAuthor, type AuthorInfo, type AuthorKind, type Change } from '@qwrite/core/types';
import { handleOf, isAiHandle } from './comments';

/** Number of colours in the non-human palette (`.qw-col-c0` … in styles.css). */
export const PALETTE_SIZE = 6;

/** 'all' | 'human' (Mine) | 'ai' (every non-human author) | `by:<name>` (one author). */
export type AuthorFilter = 'all' | 'human' | 'ai' | `by:${string}`;

export function byFilter(name: string): AuthorFilter {
  return `by:${name}`;
}

export function matchesFilter(c: Pick<Change, 'author' | 'authorKind' | 'self'>, f: AuthorFilter): boolean {
  if (f === 'all') return true;
  if (f === 'human') return isSelf(c);
  if (f === 'ai') return !isSelf(c);
  return !isSelf(c) && c.author === f.slice(3);
}

function slot(color: string | undefined, name: string): string {
  if (color === 'human' || color === 'outside' || color === 'prehistory' || color === 'template') return color;
  if (name === OUTSIDE_EDIT_AUTHOR) return 'outside';
  if (name === PRE_HISTORY_AUTHOR) return 'prehistory';
  if (isTemplateAuthor(name)) return 'template';
  const m = /^c(\d+)$/.exec(color ?? '');
  return `c${m ? Number(m[1]) % PALETTE_SIZE : 0}`;
}

/** Lookup of the document's authors by name and by comment handle. */
export class AuthorBook {
  readonly byName = new Map<string, AuthorInfo>();
  readonly byHandle = new Map<string, AuthorInfo>();
  constructor(
    readonly list: AuthorInfo[] = [],
    /** The human's display name (DocPayload.user). */
    readonly user = '',
    /** Other names of the human (DocPayload.userAliases: git's name when they chose another). */
    readonly aliases: string[] = [],
  ) {
    for (const a of list) {
      this.byName.set(a.name, a);
      if (!this.byHandle.has(a.handle)) this.byHandle.set(a.handle, a);
    }
  }

  /** CSS classes for an author: `qw-by-human`, or `qw-by-ai qw-col-cN` / `qw-col-outside` / `qw-col-prehistory` / `qw-col-template`. */
  cls(name: string, kind: AuthorKind): string {
    if (this.isMe(name, kind)) return 'qw-by-human';
    return `qw-by-ai qw-col-${slot(this.byName.get(name)?.color, name)}`;
  }

  /** A comment handle (`claude-code`): who it is, whether it is the human, and its classes. */
  handle(h: string | undefined): { name: string; human: boolean; cls: string } {
    const handle = (h ?? '').replace(/^@/, '');
    if (!handle || handle === 'unknown') return { name: handle || 'unknown', human: false, cls: 'qw-by-ai qw-col-c0' };
    if (this.user && (handle === handleOf(this.user) || this.aliases.some((a) => handle === handleOf(a)))) return { name: this.user, human: true, cls: 'qw-by-human' };
    const a = this.byHandle.get(handle);
    if (a) {
      const me = a.self ?? a.kind === 'human';
      return { name: a.name, human: me, cls: me ? 'qw-by-human' : `qw-by-ai qw-col-${slot(a.color, a.name)}` };
    }
    return { name: handle, human: false, cls: 'qw-by-ai qw-col-c0' };
  }

  /** The user's own name? Known authors say so (self); otherwise kind 'human' means the user (older servers). */
  isMe(name: string, kind: AuthorKind): boolean {
    const a = this.byName.get(name);
    if (a) return a.self ?? a.kind === 'human';
    return kind === 'human' && (!this.user || name === this.user || this.aliases.includes(name));
  }

  /** True if a comment author / addressee handle is an AI (or any other non-human author we know of). */
  isAi(h: string | undefined): boolean {
    if (!h) return false;
    const handle = h.replace(/^@/, '');
    if (isAiHandle(handle)) return true;
    const a = this.byHandle.get(handle);
    return !!a && a.kind !== 'human';
  }

  /** Non-human authors that can be offered in "Who made this?" choices (not the neutral Outside edit). */
  aiAuthors(): AuthorInfo[] {
    return this.list.filter((a) => a.kind !== 'human' && a.name !== OUTSIDE_EDIT_AUTHOR && a.name !== PRE_HISTORY_AUTHOR && !isTemplateAuthor(a.name));
  }
}

/** Pending changes per non-human author, in the document's author order (first appearance). */
export function countsByAuthor(changes: Change[], book: AuthorBook): Array<{ name: string; n: number; cls: string }> {
  const counts = new Map<string, number>();
  for (const c of changes) if (!isSelf(c)) counts.set(c.author, (counts.get(c.author) ?? 0) + 1);
  const order = book.list.map((a) => a.name);
  return [...counts]
    .sort((a, b) => {
      const ia = order.indexOf(a[0]);
      const ib = order.indexOf(b[0]);
      return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) || a[0].localeCompare(b[0]);
    })
    .map(([name, n]) => ({ name, n, cls: book.cls(name, 'ai') }));
}

/** Does a comment thread match an author filter? Matches when anyone in the thread (opener or a reply) is that author. */
export function threadMatchesFilter(entries: Array<{ author?: string }>, f: AuthorFilter, book: AuthorBook): boolean {
  if (f === 'all') return true;
  return entries.some((e) => {
    const h = book.handle(e.author);
    if (f === 'human') return h.human;
    if (f === 'ai') return !h.human;
    return !h.human && h.name === f.slice(3);
  });
}

/** Non-self authors of comment threads, in first-seen order, with their colour classes. */
export function commentAuthors(threads: Array<{ entries: Array<{ author?: string }> }>, book: AuthorBook): Array<{ name: string; cls: string }> {
  const out = new Map<string, string>();
  for (const t of threads)
    for (const e of t.entries) {
      const h = book.handle(e.author);
      if (!h.human && !out.has(h.name)) out.set(h.name, h.cls);
    }
  return [...out].map(([name, cls]) => ({ name, cls }));
}
