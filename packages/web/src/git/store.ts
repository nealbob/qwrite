/** State and actions behind the git UI: status indicator, Commit to branch, Sync, Clone. */
import type { ConflictChoice, RepoStatus, SyncResult } from '@qwrite/core/types';
import { api, ApiError } from '../api';
import type { DocController } from '../editor/controller';
import { Store, useStore } from '../state/store';
import { needsCommit } from './logic';

export type GitDialog = null | 'commit' | 'sync' | 'clone' | 'publish-clean';

export interface GitUiState {
  status: RepoStatus | null;
  /** Why the status could not be read (shown with a Retry), null when fine or no document is open. */
  statusError: string | null;
  dialog: GitDialog;
  /** The commit dialog was opened by Sync: sync after committing. */
  syncAfterCommit: boolean;
  syncing: boolean;
  /** A commit is running in the background (its dialog has closed). */
  committing: boolean;
  /** Why the last background commit failed (shown when its dialog reopens). */
  commitError: string | null;
  /** The message of a commit that failed, so the reopened dialog keeps it. */
  commitMessage: string | null;
  result: SyncResult | null;
}

export const gitUi = new Store<GitUiState>({
  status: null,
  statusError: null,
  dialog: null,
  syncAfterCommit: false,
  syncing: false,
  committing: false,
  commitError: null,
  commitMessage: null,
  result: null,
});
export const useGitUi = <S,>(select: (s: GitUiState) => S): S => useStore(gitUi, select);

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^[A-Z]+ \/\S+: /, '');

let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;

/** Re-read the repository status (debounced). */
export function refreshStatus(delay = 0): void {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const my = ++seq;
    api.gitStatus().then(
      (status) => my === seq && gitUi.set({ status, statusError: null }),
      (e) => {
        if (my !== seq) return;
        // 409: no document open (start screen): nothing to show.
        if (e instanceof ApiError && e.status === 409) gitUi.set({ status: null, statusError: null });
        else gitUi.set({ statusError: errText(e) });
      },
    );
  }, delay);
}

/** Keep the status fresh from server events. Returns a disposer. */
export function initGit(c: DocController): () => void {
  refreshStatus();
  const off = c.onEvent((e) => {
    if (e.type === 'repo-changed' || e.type === 'doc-switched' || e.type === 'settings-changed') refreshStatus(50);
    else if (e.type === 'doc-changed' || e.type === 'changes-updated') refreshStatus(1200);
  });
  return () => {
    off();
    clearTimeout(timer);
  };
}

export const openGitDialog = (dialog: GitDialog, opts: Partial<GitUiState> = {}) => gitUi.set({ dialog, syncAfterCommit: false, commitError: null, commitMessage: null, ...opts });
export const closeGitDialog = () => gitUi.set({ dialog: null, syncAfterCommit: false });

/** Sync: commit first when needed (cancelling the commit dialog cancels the sync), then fetch, integrate, push. */
export async function startSync(c: DocController): Promise<void> {
  if (gitUi.get().syncing || gitUi.get().committing) return;
  await c.flush().catch(() => {});
  let st: RepoStatus;
  try {
    st = await api.gitStatus();
    gitUi.set({ status: st });
  } catch (e) {
    gitUi.set({ result: null, statusError: errText(e) });
    c.toast(`Sync: ${errText(e)}`, { label: 'Details…', run: () => gitUi.set({ dialog: 'sync' }) }, 12000);
    return;
  }
  if (st.remotes.length && !st.detached && !st.operation && needsCommit(st)) {
    openGitDialog('commit', { syncAfterCommit: true });
    return;
  }
  await runSync(c);
}

/**
 * Commit in the background: the dialog has already closed, so the user keeps writing while git runs
 * (the server's document lock orders any save after the commit). On failure the dialog reopens with
 * the message kept and the error shown.
 */
export async function runCommit(c: DocController, message: string, thenSync: boolean): Promise<void> {
  gitUi.set({ dialog: null, committing: true, commitError: null, commitMessage: message, syncAfterCommit: false });
  try {
    await c.flush().catch(() => {});
    const r = await api.gitCommit(message);
    gitUi.set({ status: r.status, commitMessage: null });
    if (thenSync) {
      gitUi.set({ committing: false });
      await runSync(c);
    } else c.toast(`Committed to ${r.status.branch ?? 'HEAD'} (${r.sha.slice(0, 7)}). Pending changes stay pending until you review them.`);
  } catch (e) {
    gitUi.set({ dialog: 'commit', commitError: errText(e), syncAfterCommit: thenSync });
  } finally {
    gitUi.set({ committing: false });
  }
}

const failed = (e: unknown): SyncResult => ({ ok: false, code: 'git', message: errText(e), integrated: 'none', pushed: false, incoming: 0, warnings: [], status: gitUi.get().status! });

/** Report a finished sync/publish without blocking: a toast, with Details… when something needs a look. */
function report(c: DocController, result: SyncResult): void {
  const showDetails = { label: 'Details…', run: () => gitUi.set({ dialog: 'sync' }) };
  if (!result.ok || result.warnings.length) c.toast(result.message, showDetails, 12000);
  else c.toast(result.incoming > 0 ? `${result.message} The incoming edits are shown as tracked changes.` : result.message);
}

/** Fetch, integrate and push in the background; the Source control panel shows a spinner meanwhile. */
export async function runSync(c: DocController): Promise<void> {
  gitUi.set({ syncing: true, result: null, syncAfterCommit: false });
  let result: SyncResult;
  try {
    result = await api.gitSync();
    gitUi.set({ result, status: result.status });
  } catch (e) {
    result = failed(e);
    gitUi.set({ result });
  } finally {
    gitUi.set({ syncing: false });
  }
  // The dialog is open only if the user opened Details on an earlier result or chose Retry there.
  if (gitUi.get().dialog !== 'sync') report(c, result);
}

export async function publish(c: DocController, remote?: string): Promise<void> {
  gitUi.set({ syncing: true, result: null, dialog: null });
  let result: SyncResult;
  try {
    result = await api.gitPublish(remote);
    gitUi.set({ result, status: result.status });
  } catch (e) {
    result = failed(e);
    gitUi.set({ result });
  } finally {
    gitUi.set({ syncing: false });
  }
  report(c, result);
}

/** Toggle opt-in Auto-sync for the current document. */
export async function setAutoSync(c: DocController, enabled: boolean): Promise<void> {
  try {
    await api.patchSettings({ autoSync: enabled });
    refreshStatus(0);
    c.toast(enabled ? 'Auto-sync enabled: edits will commit and sync automatically when idle.' : 'Auto-sync turned off.');
  } catch (e) {
    c.toast(`Auto-sync: ${errText(e)}`, undefined, 8000);
  }
}

/** Resolve one or more pending sync conflict spans ('ours' | 'theirs'). */
export async function resolveSyncConflict(c: DocController, choices: Record<string, ConflictChoice>): Promise<void> {
  if (gitUi.get().syncing) return;
  gitUi.set({ syncing: true });
  try {
    const result = await api.gitResolveConflict(choices);
    gitUi.set({ result, status: result.status });
    if (result.integrated !== 'none' || !result.ok) report(c, result);
  } catch (e) {
    const result = failed(e);
    gitUi.set({ result });
    report(c, result);
  } finally {
    gitUi.set({ syncing: false });
  }
}

/** Dismiss a pending sync conflict without modifying the document or branch. */
export async function dismissSyncConflict(c: DocController): Promise<void> {
  try {
    const status = await api.gitDismissConflict();
    gitUi.set({ status, result: null });
    c.toast('Pending sync conflict dismissed.');
  } catch (e) {
    c.toast(`Dismiss conflict: ${errText(e)}`, undefined, 8000);
  }
}

export { errText };
