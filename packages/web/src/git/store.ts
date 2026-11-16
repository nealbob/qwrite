/** State and actions behind the git UI: status indicator, Commit to branch, Sync, Clone, Repository settings. */
import type { RepoStatus, SyncResult } from '@qwrite/core/types';
import { api, ApiError } from '../api';
import type { DocController } from '../editor/controller';
import { Store, useStore } from '../state/store';
import { needsCommit } from './logic';

export type GitDialog = null | 'commit' | 'sync' | 'settings' | 'clone';

export interface GitUiState {
  status: RepoStatus | null;
  /** Why the status could not be read (shown with a Retry), null when fine or no document is open. */
  statusError: string | null;
  dialog: GitDialog;
  /** The commit dialog was opened by Sync: sync after committing. */
  syncAfterCommit: boolean;
  syncing: boolean;
  result: SyncResult | null;
}

export const gitUi = new Store<GitUiState>({ status: null, statusError: null, dialog: null, syncAfterCommit: false, syncing: false, result: null });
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

export const openGitDialog = (dialog: GitDialog, opts: Partial<GitUiState> = {}) => gitUi.set({ dialog, syncAfterCommit: false, ...opts });
export const closeGitDialog = () => gitUi.set({ dialog: null, syncAfterCommit: false });

/** Sync: commit first when needed (cancelling the commit dialog cancels the sync), then fetch, integrate, push. */
export async function startSync(c: DocController): Promise<void> {
  await c.flush().catch(() => {});
  let st: RepoStatus;
  try {
    st = await api.gitStatus();
    gitUi.set({ status: st });
  } catch (e) {
    gitUi.set({ dialog: 'sync', result: null, statusError: errText(e) });
    return;
  }
  if (st.remotes.length && !st.detached && !st.operation && needsCommit(st)) {
    openGitDialog('commit', { syncAfterCommit: true });
    return;
  }
  await runSync();
}

export async function runSync(): Promise<void> {
  gitUi.set({ dialog: 'sync', syncing: true, result: null, syncAfterCommit: false });
  try {
    const result = await api.gitSync();
    gitUi.set({ result, status: result.status });
  } catch (e) {
    gitUi.set({ result: { ok: false, code: 'git', message: errText(e), integrated: 'none', pushed: false, incoming: 0, warnings: [], status: gitUi.get().status! } });
  } finally {
    gitUi.set({ syncing: false });
  }
}

export async function publish(remote?: string): Promise<void> {
  gitUi.set({ syncing: true, result: null });
  try {
    const result = await api.gitPublish(remote);
    gitUi.set({ result, status: result.status });
  } catch (e) {
    gitUi.set({ result: { ok: false, code: 'git', message: errText(e), integrated: 'none', pushed: false, incoming: 0, warnings: [], status: gitUi.get().status! } });
  } finally {
    gitUi.set({ syncing: false });
  }
}

export { errText };
