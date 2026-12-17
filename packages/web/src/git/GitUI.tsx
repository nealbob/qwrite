import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronRight, RefreshCw, Settings } from 'lucide-react';
import type { AuthorKind, CommitDraft, GitIdentity, QwriteSettings } from '@qwrite/core/types';
import { COPY } from '../copy';
import { api } from '../api';
import { useAppState, useController } from '../ui/context';
import { Modal } from '../ui/Dialogs';
import { openFileDialog } from '../files/store';
import { cloneFolderName, cloneUrlOk, docBadge, needsCommit, nextStep, syncBadge } from './logic';
import { setPanes, usePanes } from '../ui/panes';
import { openSettings } from '../ui/settingsUi';
import { closeGitDialog, errText, gitUi, openGitDialog, publish, refreshStatus, runCommit, setAutoSync, startSync, useGitUi } from './store';

/** Source control, pinned at the bottom of the right pane: branch, Commit changes (with +/- lines), Sync. */
export function SourceControl() {
  const c = useController();
  const st = useGitUi((s) => s.status);
  const err = useGitUi((s) => s.statusError);
  const syncing = useGitUi((s) => s.syncing);
  const committing = useGitUi((s) => s.committing);
  const lastSync = useGitUi((s) => s.result);
  const hasDoc = useAppState((s) => !!s.payload);
  const busy = syncing || committing;
  const open = usePanes((p) => p.sourceControl);
  if (!hasDoc) return null;
  const d = docBadge(st);
  const s = syncBadge(st);
  const head = (
    <div className="qw-sc-head">
      <button className="qw-sc-toggle" aria-expanded={open} onClick={() => setPanes({ sourceControl: !open })}>
        {open ? <ChevronDown className="qw-caret" aria-hidden /> : <ChevronRight className="qw-caret" aria-hidden />} {COPY.sourceControl.heading}
        {!open && st && (
          <span className="qw-sc-summary">
            {st.branch ?? 'detached'}
            {busy ? <Spinner label={committing ? COPY.sourceControl.committing : COPY.sourceControl.syncing} /> : needsCommit(st) && <span className="qw-sc-dot" title="Uncommitted changes" />}
          </span>
        )}      </button>
      <button className="qw-icon-btn qw-icon-sm" title={COPY.sourceControl.repoSettingsTitle} aria-label={COPY.sourceControl.repoSettingsTitle} onClick={() => openSettings('repository')}>
        <GearIcon />
      </button>
    </div>
  );
  if (!open) return <section className="qw-sc is-collapsed">{head}</section>;
  if (err && !st)
    return (
      <section className="qw-sc">
        {head}
        <div className="qw-sc-body">
          <p className="qw-small qw-missing-note">{err}</p>
          <button className="qw-btn qw-btn-sm" onClick={() => refreshStatus()}>
            {COPY.sourceControl.retry}
          </button>
        </div>
      </section>
    );
  if (!st || !d) return <section className="qw-sc">{head}</section>;
  const where = st.branch ? `“${st.branch}”` : 'the checked-out commit';
  const dirty = needsCommit(st);
  const commitTip = `Record your saved work as a commit on ${where}. ${d.title.split(/\r?\n/)[0]}`;
  const syncTip = `Fetch from the remote, merge in new commits, and push yours (${st.upstream ?? st.branch ?? 'branch'}).${s ? ` ${s.title}` : ''}`;
  return (
    <section className="qw-sc">
      {head}
      <div className="qw-sc-body">
        <div className="qw-sc-branch" title={st.upstream ? `Tracking ${st.upstream}` : st.remotes.length ? 'Not published to the remote yet' : 'No remote'}>
          <BranchIcon />
          <span className="qw-git-branch">{st.branch ?? 'detached'}</span>
          {st.upstream && <span className="qw-sc-upstream">{st.upstream}</span>}
        </div>
        <div className="qw-sc-row">
          <span className="qw-sc-delta" title={dirty ? `Since the last commit: ${st.changedFiles.join(', ') || 'no files'}` : 'Nothing to commit'}>
            {dirty ? (
              <>
                <span className={`qw-sc-add${st.linesAdded ? '' : ' is-zero'}`}>+{st.linesAdded ?? 0}</span>{' '}
                <span className={`qw-sc-del${st.linesRemoved ? '' : ' is-zero'}`}>−{st.linesRemoved ?? 0}</span>
              </>
            ) : (
              <span className="qw-sc-clean">
                <Check {...iconProps} />
                {COPY.sourceControl.committed}
              </span>
            )}
          </span>
          <button className={`qw-btn qw-sc-btn${dirty ? ' qw-btn-primary' : ''}`} title={commitTip} disabled={!dirty || busy} onClick={() => openGitDialog('commit')}>
            {committing ? <Spinner /> : null}
            {committing ? COPY.sourceControl.committing : COPY.sourceControl.commitChanges}
          </button>
        </div>
        <div className="qw-sc-row">
          <span className={`qw-sc-delta qw-sc-sync is-${s?.tone ?? 'muted'}`} title={s?.title}>
            {s?.label}
          </span>
          <button className="qw-btn qw-sc-btn" title={syncTip} disabled={busy} onClick={() => void startSync(c)}>
            {syncing ? <Spinner /> : <SyncIcon />}
            {syncing ? COPY.sourceControl.syncing : COPY.sourceControl.sync}
          </button>
        </div>
        <div className="qw-sc-row qw-sc-autosync-row">
          <label
            className="qw-sc-autosync"
            title="Automatically commit and sync changes in the background when idle (default off)"
          >
            <button
              type="button"
              role="switch"
              aria-checked={!!st.autoSync}
              className={`qw-switch-track${st.autoSync ? ' is-on' : ''}`}
              onClick={() => void setAutoSync(c, !st.autoSync)}
            >
              <span className="qw-switch-knob" />
            </button>
            <span>{COPY.sourceControl.autoSync}</span>
          </label>
          <span className={`qw-small qw-sc-autosync-state is-${st.autoSyncState ?? 'off'}`} title={st.autoSyncError ?? undefined}>
            {st.autoSyncState === 'paused-conflict'
              ? 'Paused (conflict)'
              : st.autoSyncState === 'syncing'
                ? 'Syncing…'
                : st.autoSyncState === 'error'
                  ? 'Error'
                  : st.autoSync
                    ? !st.remotes.length
                      ? 'No remote'
                      : !st.upstream
                        ? 'Publish first'
                        : 'On'
                    : 'Off'}
          </span>
        </div>
        {st.pendingConflict && st.pendingConflict.spans.length > 0 && (
          <button
            type="button"
            className="qw-btn qw-btn-sm qw-sc-conflict-btn"
            onClick={() => c.store.set({ sideTab: 'changes' })}
            title="Open the Changes tab to choose Keep yours or Use theirs for each conflict"
          >
            {st.pendingConflict.spans.length} sync conflict{st.pendingConflict.spans.length === 1 ? '' : 's'} — resolve in Changes
          </button>
        )}
        {!busy && lastSync && !lastSync.ok && !st.pendingConflict && (
          <button className="qw-link-btn qw-small qw-sc-lastsync" onClick={() => gitUi.set({ dialog: 'sync' })}>
            {COPY.sourceControl.lastSyncFailed}
          </button>
        )}
        <div className="qw-sc-row" style={{ marginTop: 2 }}>
          <button
            type="button"
            className="qw-link-btn qw-small"
            disabled={busy}
            title="Push a clean copy (no .qwrite/ logs or comments) to a separate public repository"
            onClick={() => openGitDialog('publish-clean')}
          >
            Publish clean copy…
          </button>
        </div>
      </div>
    </section>
  );
}

const iconProps = { size: 14, strokeWidth: 1.9, 'aria-hidden': true, className: 'qw-git-icon' } as const;

/**
 * Source-control (branch) glyph: the classic one, a line between two dots with a branch curving off
 * to a third (Lucide's current git-branch drops the top dot, which reads as a broken mark at 14px).
 */
function BranchIcon() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="qw-git-icon">
      <circle cx="6" cy="5" r="2.5" />
      <circle cx="6" cy="19" r="2.5" />
      <circle cx="18" cy="7" r="2.5" />
      <path d="M6 7.5v9M18 9.5c0 4-5 4.5-10.5 7.5" />
    </svg>
  );
}

/** Settings (gear) glyph. */
function GearIcon() {
  return <Settings {...iconProps} />;
}

/** A small spinning ring: a git operation is running in the background. */
function Spinner({ label }: { label?: string }) {
  return <span className="qw-spinner" role="status" title={label} aria-label={label ?? 'Working'} />;
}

/** Two-way arrows (sync) glyph. */
function SyncIcon() {
  return <RefreshCw {...iconProps} />;
}

export function GitDialogs() {
  const dialog = useGitUi((s) => s.dialog);
  if (dialog === 'commit') return <CommitDialog />;
  if (dialog === 'sync') return <SyncDialog />;
  if (dialog === 'clone') return <CloneDialog />;
  if (dialog === 'publish-clean') return <CleanPublishDialog />;
  return null;
}

function CleanPublishDialog() {
  const c = useController();
  const st = useGitUi((s) => s.status);
  const [target, setTarget] = useState(() => st?.remotes.find((r) => r !== 'origin') ?? '');
  const [branch, setBranch] = useState('publish');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; message: string; files?: string[] } | null>(null);

  const run = async () => {
    setBusy(true);
    setRes(null);
    try {
      await c.flush().catch(() => {});
      const r = await api.gitPublishClean({ target: target.trim(), branch: branch.trim() || 'publish', message: message.trim() || undefined });
      setRes({ ok: r.ok, message: r.message, files: r.files });
    } catch (e) {
      setRes({ ok: false, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Publish clean copy to a public repository" onClose={closeGitDialog} wide>
      <div className="qw-form">
        <p className="qw-small qw-muted" style={{ marginTop: 0 }}>
          Builds a clean release commit containing only your document (with CriticMarkup comments removed), bibliography, referenced assets, and styles —
          never <code>.qwrite/</code> logs, project memory, or side history — and pushes it to a separate public repository. Your working repository stays private.
        </p>
        <label className="qw-field">
          <span>Public remote name or repository URL</span>
          <input
            className="qw-input"
            placeholder="e.g. public or https://github.com/you/paper-public.git"
            value={target}
            disabled={busy}
            onChange={(e) => setTarget(e.target.value)}
          />
        </label>
        <div className="qw-row" style={{ gap: 8 }}>
          <label className="qw-field" style={{ flex: 1 }}>
            <span>Target branch</span>
            <input className="qw-input" value={branch} disabled={busy} onChange={(e) => setBranch(e.target.value)} />
          </label>
          <label className="qw-field" style={{ flex: 2 }}>
            <span>Release message (optional)</span>
            <input className="qw-input" placeholder="Publish clean release" value={message} disabled={busy} onChange={(e) => setMessage(e.target.value)} />
          </label>
        </div>
        {res && (
          <div className={`qw-small ${res.ok ? 'qw-ok-note' : 'qw-missing-note'}`}>
            <div>{res.message}</div>
            {res.ok && res.files && res.files.length > 0 && (
              <div className="qw-muted" style={{ marginTop: 4 }}>
                Files included: {res.files.join(', ')}
              </div>
            )}
          </div>
        )}
        <div className="qw-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="qw-btn" disabled={busy} onClick={closeGitDialog}>
            Close
          </button>
          <button type="button" className="qw-btn qw-btn-primary" disabled={busy || !target.trim()} onClick={() => void run()}>
            {busy ? 'Publishing…' : 'Publish clean copy'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function CommitDialog() {
  const c = useController();
  const thenSync = useGitUi((s) => s.syncAfterCommit);
  const st = useGitUi((s) => s.status);
  const busy = useGitUi((s) => s.committing || s.syncing);
  const [draft, setDraft] = useState<CommitDraft | null>(null);
  // A failed background commit reopens this dialog with its message and error.
  const [msg, setMsg] = useState(() => gitUi.get().commitMessage ?? '');
  const [err, setErr] = useState<string | null>(() => gitUi.get().commitError);
  useEffect(() => {
    let alive = true;
    const kept = gitUi.get().commitMessage;
    void (async () => {
      await c.flush().catch(() => {});
      try {
        const d = await api.gitCommitDraft();
        if (!alive) return;
        setDraft(d);
        if (kept == null) setMsg(d.message);
      } catch (e) {
        if (alive) setErr(errText(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [c]);
  const commit = () => void runCommit(c, msg, thenSync);
  const files = draft?.files ?? [];
  return (
    <Modal title={thenSync ? 'Commit before syncing' : `Commit to branch${st?.branch ? ` “${st.branch}”` : ''}`} onClose={closeGitDialog} wide>
      <div className="qw-form">
        <p className="qw-small qw-muted">
          One commit on your branch with the document as it is now, as you, running the repository&apos;s hooks. Nothing else you have staged or changed is included.
          Committing does not accept or reject anything: pending changes stay pending.
        </p>
        <label>
          Message
          <textarea className="qw-input qw-git-msg" rows={6} value={msg} autoFocus onChange={(e) => setMsg(e.target.value)} />
        </label>
        {draft && (
          <div className="qw-small">
            {files.length ? (
              <>
                Files: <code>{files.join(', ')}</code>
              </>
            ) : (
              <span className="qw-muted">Nothing to commit: the document is already committed.</span>
            )}
          </div>
        )}
        {err && <pre className="qw-git-err">{err}</pre>}
        <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
          <button className="qw-btn" onClick={closeGitDialog}>
            Cancel
          </button>
          <button
            className="qw-btn qw-btn-primary"
            disabled={busy || !msg.trim() || !draft || !files.length}
            title="Runs in the background: you can keep writing"
            onClick={commit}
          >
            {thenSync ? 'Commit and sync' : 'Commit'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function SyncDialog() {
  const c = useController();
  const syncing = useGitUi((s) => s.syncing);
  const r = useGitUi((s) => s.result);
  const st = useGitUi((s) => s.status);
  const statusErr = useGitUi((s) => s.statusError);
  const [remote, setRemote] = useState('');
  const [showDetails, setShowDetails] = useState(false);
  const step = r ? nextStep(r) : 'none';
  const remotes = r?.status.remotes ?? st?.remotes ?? [];
  return (
    <Modal title="Sync" onClose={closeGitDialog}>
      <div className="qw-form">
        {syncing && <p>Syncing with the remote… (fetch, merge, push)</p>}
        {!syncing && !r && statusErr && <p className="qw-missing-note">{statusErr}</p>}
        {r && (
          <>
            <p className={r.ok ? '' : 'qw-missing-note'}>{r.message}</p>
            {r.warnings.map((w) => (
              <p key={w} className="qw-small qw-muted">
                {w}
              </p>
            ))}
            {r.ok && r.incoming > 0 && <p className="qw-small">The incoming edits are shown as tracked changes by their authors.</p>}
            {r.details && (
              <>
                <button className="qw-link-btn" onClick={() => setShowDetails(!showDetails)}>
                  {showDetails ? 'Hide' : 'Show'} git output
                </button>
                {showDetails && <pre className="qw-git-err">{r.details.trim()}</pre>}
              </>
            )}
          </>
        )}
        {step === 'publish' && remotes.length > 1 && (
          <label>
            Remote
            <select className="qw-input" value={remote} onChange={(e) => setRemote(e.target.value)}>
              <option value="">Choose…</option>
              {remotes.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        )}
        <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
          <button className="qw-btn" onClick={closeGitDialog}>
            Close
          </button>
          {step === 'commit' && (
            <button className="qw-btn qw-btn-primary" onClick={() => openGitDialog('commit', { syncAfterCommit: true })}>
              Commit…
            </button>
          )}
          {step === 'publish' && (
            <button className="qw-btn qw-btn-primary" disabled={syncing || (remotes.length > 1 && !remote)} onClick={() => void publish(c, remote || undefined)}>
              Publish branch
            </button>
          )}
          {(step === 'retry' || (!r && statusErr)) && (
            <button
              className="qw-btn qw-btn-primary"
              disabled={syncing}
              onClick={() => {
                closeGitDialog();
                void startSync(c);
              }}
            >
              Retry
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

const KIND_LABEL: Record<string, string> = { '': 'Automatic', ai: 'AI', human: 'Person' };

/** The repository settings (Settings > Repository). */
export function RepoSettingsForm() {
  const st = useGitUi((s) => s.status);
  const [s, setS] = useState<QwriteSettings | null>(null);
  const [ids, setIds] = useState<GitIdentity[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = async () => {
    try {
      setS(await api.getSettings());
      setIds(await api.gitIdentities());
    } catch (e) {
      setErr(errText(e));
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const patch = async (p: Partial<QwriteSettings>) => {
    setErr(null);
    try {
      setS(await api.patchSettings(p));
      if ('authorKinds' in p) setIds(await api.gitIdentities());
      refreshStatus();
    } catch (e) {
      setErr(errText(e));
    }
  };
  const fetchNow = async () => {
    setNote('Fetching…');
    try {
      const r = await api.gitFetch();
      gitUi.set({ status: r.status });
      setNote(r.error ?? 'Fetched.');
    } catch (e) {
      setNote(errText(e));
    }
  };
  return (
    <>
      {!s ? (
        <p className="qw-muted">{err ?? 'Loading…'}</p>
      ) : (
        <div className="qw-form qw-git-settings">
          {st && (
            <p className="qw-small qw-muted">
              Branch <b>{st.branch ?? '(detached)'}</b>
              {st.upstream ? ` · tracking ${st.upstream}` : ' · not published'} · remotes: {st.remotes.length ? st.remotes.join(', ') : 'none'} · document {st.docPath}{' '}
              <button className="qw-link-btn" onClick={() => void fetchNow()} disabled={!st.remotes.length}>
                Fetch now
              </button>
              {note && <span> · {note}</span>}
              {' · '}
              <button type="button" className="qw-link-btn" onClick={() => openSettings('ai')}>
                Remote sign-in…
              </button>
            </p>
          )}
          <fieldset>
            <legend>Where QWrite records each edit</legend>
            <label className="qw-radio">
              <input type="radio" checked={s.historyMode === 'side'} onChange={() => void patch({ historyMode: 'side' })} />
              <span>
                <b>Its own history</b> (recommended). Your branch gets a commit only when you choose Commit changes.
              </span>
            </label>
            <label className="qw-radio">
              <input type="radio" checked={s.historyMode === 'direct'} onChange={() => void patch({ historyMode: 'direct' })} />
              <span>
                <b>Directly on the branch.</b> Every save is a commit on the checked-out branch. Needs nothing pending to switch to.
              </span>
            </label>
          </fieldset>
          <fieldset>
            <legend>.qwrite/ folder (review log, settings, attribution)</legend>
            <label className="qw-radio">
              <input type="radio" checked={s.companionFiles === 'commit'} onChange={() => void patch({ companionFiles: 'commit' })} />
              <span>Include it in commits to the branch, so collaborators see the review log and settings.</span>
            </label>
            <label className="qw-radio">
              <input type="radio" checked={s.companionFiles === 'ignore'} onChange={() => void patch({ companionFiles: 'ignore' })} />
              <span>
                Keep it out of git on this computer (adds it to <code>.git/info/exclude</code>; your <code>.gitignore</code> is not changed).
              </span>
            </label>
          </fieldset>
          <fieldset>
            <legend>Sync</legend>
            <label className="qw-check">
              <input type="checkbox" checked={s.syncReviewState} onChange={(e) => void patch({ syncReviewState: e.target.checked })} />
              <span>Share the review state (pending changes and who made them) with the remote when syncing</span>
            </label>
            <label className="qw-check">
              <input type="checkbox" checked={s.backgroundFetch} onChange={(e) => void patch({ backgroundFetch: e.target.checked })} />
              <span>Check the remote for new commits every 5 minutes</span>
            </label>
            <label className="qw-check">
              <input type="checkbox" checked={s.autoSync} onChange={(e) => void patch({ autoSync: e.target.checked })} />
              <span>Auto-sync: automatically commit and sync changes when idle (pauses on conflicting edits)</span>
            </label>
          </fieldset>
          <fieldset>
            <legend>People and AI</legend>
            <p className="qw-small qw-muted">Anyone committing with another git identity is shown as a collaborator. Mark an identity as AI if it is an agent using git directly.</p>
            <table className="qw-git-ids">
              <tbody>
                {ids.map((i) => (
                  <tr key={i.email || i.name}>
                    <td>
                      {i.name} {i.self && <span className="qw-badge">you</span>}
                    </td>
                    <td className="qw-muted qw-small">{i.email}</td>
                    <td>
                      {i.self ? (
                        <span className="qw-muted qw-small">You</span>
                      ) : (
                        <select
                          className="qw-input"
                          value={i.override ?? ''}
                          onChange={(e) => void patch({ authorKinds: { [(i.email || i.name).toLowerCase()]: (e.target.value || null) as AuthorKind } })}
                        >
                          {Object.entries(KIND_LABEL).map(([v, l]) => (
                            <option key={v} value={v}>
                              {v ? l : `${l} (${i.kind === 'ai' ? 'AI' : 'person'})`}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </fieldset>
          {err && <pre className="qw-git-err">{err}</pre>}
        </div>
      )}
    </>
  );
}

function CloneDialog() {
  const current = useAppState((s) => s.payload?.path);
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState(current ? current.replace(/[\\/][^\\/]*[\\/][^\\/]*$/, '') : '');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const folder = nameTouched ? name : cloneFolderName(url);
  const ok = cloneUrlOk(url) && !!parent.trim() && !!folder;
  const clone = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.gitClone({ url: url.trim(), parent: parent.trim(), name: folder });
      closeGitDialog();
      openFileDialog('open', { startDir: r.path, note: `Cloned into ${r.path}. Open a document, or create a new one here.` });
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Clone repository" onClose={() => !busy && closeGitDialog()} wide>
      <div className="qw-form">
        <label>
          Repository URL
          <input className="qw-input" autoFocus placeholder="https://github.com/me/paper.git, git@host:me/paper.git or a local path" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        {url && !cloneUrlOk(url) && <p className="qw-small qw-missing-note">Enter an https:// or ssh:// URL, user@host:path, or the full path of a local repository.</p>}
        <label>
          Into the folder
          <span className="qw-row">
            <input className="qw-input" value={parent} placeholder="Parent folder" onChange={(e) => setParent(e.target.value)} />
            <button
              className="qw-btn"
              onClick={() =>
                openFileDialog('folder', {
                  startDir: parent || undefined,
                  onFolder: (d) => {
                    setParent(d);
                    gitUi.set({ dialog: 'clone' });
                  },
                })
              }
            >
              Browse…
            </button>
          </span>
        </label>
        <label>
          New folder name
          <input
            className="qw-input"
            value={folder}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
          />
        </label>
        <p className="qw-small qw-muted">
          Uses your computer&apos;s git and its saved sign-in. If git needs you to sign in, run <code>git clone</code> once in a terminal first.
        </p>
        {err && <pre className="qw-git-err">{err}</pre>}
        <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
          <button className="qw-btn" disabled={busy} onClick={closeGitDialog}>
            Cancel
          </button>
          <button className="qw-btn qw-btn-primary" disabled={!ok || busy} onClick={() => void clone()}>
            {busy ? 'Cloning…' : 'Clone'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
