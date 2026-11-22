/**
 * Pure helpers for the git UI (indicator texts, what to offer after a sync). Unit-tested.
 */
import type { RepoStatus, SyncResult } from '@qwrite/core/types';

export type Tone = 'ok' | 'warn' | 'muted';

/** The document's state relative to the branch, for the indicator next to the save state. */
export function docBadge(st: RepoStatus | null): { label: string; title: string; tone: Tone } | null {
  if (!st) return null;
  const where = st.branch ? `the branch "${st.branch}"` : 'the checked-out commit';
  if (st.doc === 'committed' && !st.changedFiles.length)
    return { label: 'Committed', title: `The document is committed on ${where}.`, tone: 'ok' };
  if (st.doc === 'untracked') return { label: 'Not committed yet', title: `The document has never been committed to ${where}. Use Commit changes in the Source control pane.`, tone: 'warn' };
  const files = st.changedFiles.length ? `\nFiles: ${st.changedFiles.join(', ')}` : '';
  return { label: 'Uncommitted', title: `Saved, but not committed to ${where} yet. Use Commit changes in the Source control pane.${files}`, tone: 'warn' };
}

/** The Sync button's badge: up to date / N to send / N to receive / both, from the last fetch. */
export function syncBadge(st: RepoStatus | null): { label: string; title: string; tone: Tone } | null {
  if (!st) return null;
  if (!st.remotes.length) return { label: 'No remote', title: 'This repository has no remote, so there is nothing to sync with.', tone: 'muted' };
  if (st.detached) return { label: 'Detached', title: 'No branch is checked out.', tone: 'muted' };
  if (!st.upstream) return { label: 'Not published', title: `The branch "${st.branch}" is not on the remote yet. Sync offers to publish it.`, tone: 'warn' };
  const when = st.lastFetch ? ` (as of ${new Date(st.lastFetch).toLocaleTimeString()})` : ' (as of the last fetch)';
  if (st.ahead && st.behind) return { label: `↑${st.ahead} ↓${st.behind}`, title: `${st.ahead} commit(s) to send and ${st.behind} to receive${when}`, tone: 'warn' };
  if (st.ahead) return { label: `↑${st.ahead}`, title: `${st.ahead} commit(s) to send to ${st.upstream}${when}`, tone: 'warn' };
  if (st.behind) return { label: `↓${st.behind}`, title: `${st.behind} commit(s) to receive from ${st.upstream}${when}`, tone: 'warn' };
  return { label: '✓', title: `Up to date with ${st.upstream}${when}`, tone: 'ok' };
}

/** Does Sync need a commit first? */
export function needsCommit(st: RepoStatus): boolean {
  return st.unborn || st.doc !== 'committed' || st.changedFiles.length > 0;
}

/** What the sync dialog offers after a result. */
export function nextStep(r: SyncResult): 'commit' | 'publish' | 'retry' | 'none' {
  if (r.ok) return 'none';
  switch (r.code) {
    case 'uncommitted':
      return 'commit';
    case 'no-upstream':
      return 'publish';
    case 'auth':
    case 'timeout':
    case 'network':
    case 'rejected':
    case 'busy':
    case 'git':
      return 'retry';
    default:
      return 'none';
  }
}

/** Client-side check of a clone URL (the server validates again). */
export function cloneUrlOk(u: string): boolean {
  const url = u.trim();
  if (!url || url.startsWith('-') || url.includes('::')) return false;
  return (
    /^https:\/\/\S+\/\S+$/i.test(url) ||
    /^ssh:\/\/\S+\/\S+$/i.test(url) ||
    /^[\w.-]+@[\w.-]+:[^\s\\]\S*$/.test(url) ||
    /^file:\/\/\S+$/i.test(url) ||
    /^([A-Za-z]:[\\/]|\/|\\\\)/.test(url)
  );
}

/** Folder name git would use for a clone of `url`. */
export function cloneFolderName(url: string): string {
  const last = url.trim().replace(/[\\/]+$/, '').split(/[\\/:]/).pop() ?? '';
  return last.replace(/\.git$/i, '').replace(/[<>:"|?*]/g, '').trim();
}
