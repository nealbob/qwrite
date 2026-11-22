import { describe, expect, it } from 'vitest';
import type { RepoStatus, SyncResult } from '@qwrite/core/types';
import { cloneFolderName, cloneUrlOk, docBadge, needsCommit, nextStep, syncBadge } from './logic';

const base: RepoStatus = {
  branch: 'main',
  detached: false,
  unborn: false,
  upstream: 'origin/main',
  remote: 'origin',
  remotes: ['origin'],
  ahead: 0,
  behind: 0,
  lastFetch: null,
  doc: 'committed',
  changedFiles: [],
  linesAdded: 0,
  linesRemoved: 0,
  historyMode: 'side',
  operation: null,
  docPath: 'paper.qmd',
};

describe('git indicator texts', () => {
  it('says whether the document is committed', () => {
    expect(docBadge(null)).toBeNull();
    expect(docBadge(base)!.label).toBe('Committed');
    expect(docBadge({ ...base, doc: 'uncommitted', changedFiles: ['paper.qmd'] })!).toMatchObject({ label: 'Uncommitted', tone: 'warn' });
    // companion files alone also need a commit
    expect(docBadge({ ...base, changedFiles: ['.qwrite/review-log.jsonl'] })!.label).toBe('Uncommitted');
    expect(docBadge({ ...base, doc: 'untracked', changedFiles: ['paper.qmd'] })!.label).toBe('Not committed yet');
    expect(needsCommit(base)).toBe(false);
    expect(needsCommit({ ...base, unborn: true })).toBe(true);
  });

  it('shows up to date / to send / to receive / both, and the no-remote and unpublished cases', () => {
    expect(syncBadge(base)!.label).toBe('✓');
    expect(syncBadge({ ...base, ahead: 2 })!.label).toBe('↑2');
    expect(syncBadge({ ...base, behind: 3 })!.label).toBe('↓3');
    expect(syncBadge({ ...base, ahead: 1, behind: 1 })!.label).toBe('↑1 ↓1');
    expect(syncBadge({ ...base, remotes: [], remote: null, upstream: null })!.label).toBe('No remote');
    expect(syncBadge({ ...base, upstream: null })!.label).toBe('Not published');
  });
});

describe('after a sync', () => {
  const r = (p: Partial<SyncResult>): SyncResult => ({ ok: false, message: '', integrated: 'none', pushed: false, incoming: 0, warnings: [], status: base, ...p });
  it('offers the right next step', () => {
    expect(nextStep(r({ ok: true }))).toBe('none');
    expect(nextStep(r({ code: 'uncommitted' }))).toBe('commit');
    expect(nextStep(r({ code: 'no-upstream' }))).toBe('publish');
    expect(nextStep(r({ code: 'auth' }))).toBe('retry');
    expect(nextStep(r({ code: 'conflict' }))).toBe('none');
    expect(nextStep(r({ code: 'no-remote' }))).toBe('none');
  });
});

describe('clone form', () => {
  it('checks URL shapes and suggests a folder name', () => {
    for (const ok of ['https://github.com/a/b.git', 'git@github.com:a/b.git', 'ssh://git@h/a/b', 'C:\\repos\\b.git', '/srv/b.git', 'file:///srv/b.git']) expect(cloneUrlOk(ok)).toBe(true);
    for (const bad of ['', 'b.git', 'http//x', '-x', 'ext::sh']) expect(cloneUrlOk(bad)).toBe(false);
    expect(cloneFolderName('https://github.com/a/thesis.git')).toBe('thesis');
    expect(cloneFolderName('C:\\repos\\notes\\')).toBe('notes');
  });
});
