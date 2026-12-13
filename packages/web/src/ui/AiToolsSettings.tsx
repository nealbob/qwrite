/**
 * Settings > Connections:
 * - Dependencies: Quarto and Git in clean collapsible accordion cards (collapsed when Found, expanded if Not found).
 * - Git remote: System Git Credential Manager / GitHub CLI detection, one-click Browser sign-in, and collapsible PAT fallback.
 * - Zotero: Spaced card for connecting a Zotero web API key or local Zotero 7 desktop app.
 */
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, ExternalLink, KeyRound } from 'lucide-react';
import type { GitRemoteStatus, ToolsStatus } from '@qwrite/core/types';
import { COPY } from '../copy';
import { api } from '../api';
import { desktop } from '../desktop';
import { useAppState } from './context';
import { useSettingsUi } from './settingsUi';
import { ZoteroSettings } from './ZoteroPanel';

const QUARTO_SOURCE_LABEL: Record<NonNullable<ToolsStatus['quarto']['source']>, string> = {
  env: 'QWRITE_QUARTO',
  setting: 'Custom path',
  path: 'PATH',
  standard: 'Standard install',
  rstudio: 'RStudio',
  positron: 'Positron',
};

export function AiToolsSettings() {
  const section = useSettingsUi((s) => s.section);
  const zotero = useAppState((s) => s.zotero);
  const zoteroRef = useRef<HTMLDivElement | null>(null);

  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [quartoDraft, setQuartoDraft] = useState('');
  const [quartoOpen, setQuartoOpen] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [toolsBusy, setToolsBusy] = useState(false);
  const [toolsMsg, setToolsMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [gitRemote, setGitRemote] = useState<GitRemoteStatus | null>(null);
  const [patOpen, setPatOpen] = useState(false);
  const [gitToken, setGitToken] = useState('');
  const [gitHost, setGitHost] = useState('github.com');
  const [gitUser, setGitUser] = useState('');
  const [gitRemoteBusy, setGitRemoteBusy] = useState<'browser' | 'pat' | 'disconnect' | null>(null);
  const [gitRemoteMsg, setGitRemoteMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (section === 'zotero') zoteroRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [section]);

  useEffect(() => {
    let live = true;
    void api.getTools().then(
      (t) => {
        if (!live) return;
        setTools(t);
        setQuartoDraft(t.quarto.configured ?? '');
        if (!t.quarto.found) setQuartoOpen(true);
        if (!t.git.found) setGitOpen(true);
      },
      (e) => {
        if (live) setToolsMsg({ kind: 'err', text: (e as Error).message });
      },
    );
    void api.getGitRemote().then(
      (g) => {
        if (!live) return;
        setGitRemote(g);
        if (g.host) setGitHost(g.host);
        if (!g.connected && !g.canBrowserLogin) setPatOpen(true);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  const saveQuarto = async (next: string | null) => {
    setToolsBusy(true);
    setToolsMsg(null);
    try {
      const t = await api.setTools({ quarto: next });
      setTools(t);
      setQuartoDraft(t.quarto.configured ?? '');
      setToolsMsg({
        kind: t.quarto.found ? 'ok' : 'err',
        text: t.quarto.found ? `Using Quarto ${t.quarto.version ?? ''}`.trim() : 'Quarto could not be run from that path.',
      });
    } catch (e) {
      setToolsMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setToolsBusy(false);
    }
  };

  const browseQuarto = async () => {
    if (!desktop) return;
    const isWin = desktop.platform === 'win32';
    const picked = await desktop.pick({
      kind: 'open',
      title: 'Locate Quarto executable',
      defaultPath: tools?.quarto.path ?? undefined,
      filters: isWin ? [{ name: 'Quarto executable', extensions: ['exe', 'cmd'] }] : undefined,
      buttonLabel: 'Use Quarto',
    });
    if (picked) {
      setQuartoDraft(picked);
      await saveQuarto(picked);
    }
  };

  const recheckTools = async () => {
    setToolsBusy(true);
    setToolsMsg(null);
    try {
      const t = await api.getTools(true);
      setTools(t);
      setToolsMsg({ kind: t.quarto.found ? 'ok' : 'err', text: t.quarto.found ? `Found Quarto ${t.quarto.version ?? ''}`.trim() : 'Quarto not found yet.' });
    } catch (e) {
      setToolsMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setToolsBusy(false);
    }
  };

  const loginGitBrowser = async () => {
    setGitRemoteBusy('browser');
    setGitRemoteMsg(null);
    try {
      const g = await api.loginGitRemoteBrowser();
      setGitRemote(g);
      if (g.connected) {
        setPatOpen(false);
        setGitRemoteMsg({
          kind: 'ok',
          text: `Signed in to ${g.host}${g.account ? ` as ${g.account}` : ''}.`,
        });
      } else {
        setGitRemoteMsg({ kind: 'err', text: 'Sign-in did not complete. Please finish authorizing in your browser and try again.' });
      }
    } catch (e) {
      setGitRemoteMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setGitRemoteBusy(null);
    }
  };

  const connectGitRemote = async () => {
    setGitRemoteBusy('pat');
    setGitRemoteMsg(null);
    try {
      const g = await api.connectGitRemote({ token: gitToken, host: gitHost, username: gitUser });
      setGitRemote(g);
      setGitToken('');
      setPatOpen(false);
      setGitRemoteMsg({ kind: 'ok', text: `Connected to ${g.host}${g.account ? ` as ${g.account}` : ''}.` });
    } catch (e) {
      setGitRemoteMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setGitRemoteBusy(null);
    }
  };

  const disconnectGitRemote = async () => {
    setGitRemoteBusy('disconnect');
    setGitRemoteMsg(null);
    try {
      const g = await api.disconnectGitRemote();
      setGitRemote(g);
      setGitRemoteMsg({ kind: 'ok', text: 'Saved token removed.' });
    } catch (e) {
      setGitRemoteMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setGitRemoteBusy(null);
    }
  };

  return (
    <>
      {/* 1. Dependencies (Quarto & Git) */}
      <div className="qw-settings-section">
        <h4>{COPY.settings.connections.dependenciesHeading}</h4>
        <p className="qw-small qw-muted" style={{ margin: '0 0 10px' }}>
          Local tools QWrite uses to render documents and track version history. Expand an item to view or override its path.
        </p>
        {tools ? (
          <div className="qw-qp-list">
            {/* Quarto accordion */}
            <div className="qw-qp-card">
              <button
                type="button"
                className="qw-qp-head"
                onClick={() => setQuartoOpen((v) => !v)}
                aria-expanded={quartoOpen}
              >
                {quartoOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                <strong className="qw-qp-title">{COPY.settings.connections.quartoHeading}</strong>
                {tools.quarto.found ? (
                  <span className="qw-badge qw-badge-ok">
                    <Check size={11} strokeWidth={2.5} aria-hidden />
                    {tools.quarto.version ? `v${tools.quarto.version}` : COPY.settings.connections.found}
                  </span>
                ) : (
                  <span className="qw-badge qw-badge-warn">{COPY.settings.connections.notFound}</span>
                )}
                {tools.quarto.source && <span className="qw-muted qw-small">{QUARTO_SOURCE_LABEL[tools.quarto.source]}</span>}
                <span className="qw-tb-spacer" />
              </button>
              {quartoOpen && (
                <div className="qw-qp-body">
                  {tools.quarto.path && (
                    <div className="qw-muted qw-small qw-mono" style={{ wordBreak: 'break-all' }}>
                      {tools.quarto.path}
                    </div>
                  )}
                  {!tools.quarto.found && (
                    <p className="qw-small qw-missing-note" style={{ margin: 0 }}>
                      Install Quarto from{' '}
                      <a href="https://quarto.org/docs/get-started/" target="_blank" rel="noopener noreferrer">
                        quarto.org
                      </a>{' '}
                      or locate an existing installation below.
                    </p>
                  )}
                  <form
                    className="qw-row qw-tools-form"
                    style={{ marginTop: 0, flexWrap: 'wrap' }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void saveQuarto(quartoDraft.trim() || null);
                    }}
                  >
                    <input
                      className="qw-input qw-mono qw-small"
                      placeholder={COPY.settings.connections.quartoPlaceholder}
                      value={quartoDraft}
                      onChange={(e) => setQuartoDraft(e.target.value)}
                      aria-label="Quarto executable path"
                    />
                    {desktop && (
                      <button type="button" className="qw-btn qw-btn-sm" disabled={toolsBusy} onClick={() => void browseQuarto()}>
                        {COPY.settings.connections.locate}
                      </button>
                    )}
                    <button type="submit" className="qw-btn qw-btn-sm qw-btn-primary" disabled={toolsBusy}>
                      {COPY.settings.connections.save}
                    </button>
                    {tools.quarto.configured && (
                      <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" disabled={toolsBusy} onClick={() => void saveQuarto(null)}>
                        {COPY.settings.connections.auto}
                      </button>
                    )}
                    <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" disabled={toolsBusy} onClick={() => void recheckTools()}>
                      {COPY.settings.connections.recheck}
                    </button>
                  </form>
                  {toolsMsg && <p className={`qw-small ${toolsMsg.kind === 'err' ? 'qw-missing-note' : 'qw-ok-note'}`} style={{ margin: 0 }}>{toolsMsg.text}</p>}
                </div>
              )}
            </div>

            {/* Git accordion */}
            <div className="qw-qp-card">
              <button
                type="button"
                className="qw-qp-head"
                onClick={() => setGitOpen((v) => !v)}
                aria-expanded={gitOpen}
              >
                {gitOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                <strong className="qw-qp-title">{COPY.settings.connections.gitHeading}</strong>
                {tools.git.found ? (
                  <span className="qw-badge qw-badge-ok">
                    <Check size={11} strokeWidth={2.5} aria-hidden />
                    {tools.git.bundled ? 'Bundled' : COPY.settings.connections.found}
                  </span>
                ) : (
                  <span className="qw-badge qw-badge-warn">{COPY.settings.connections.notFound}</span>
                )}
                {tools.git.found && !tools.git.bundled && <span className="qw-muted qw-small">System install</span>}
                <span className="qw-tb-spacer" />
              </button>
              {gitOpen && (
                <div className="qw-qp-body">
                  {tools.git.path && (
                    <div className="qw-muted qw-small qw-mono" style={{ wordBreak: 'break-all' }}>
                      {tools.git.path}
                    </div>
                  )}
                  <p className="qw-small qw-muted" style={{ margin: 0 }}>
                    {tools.git.bundled
                      ? 'Using QWrite’s bundled Git. Install Git for Windows / macOS Git if you want system Git Credential Manager browser sign-in or custom SSH helpers.'
                      : 'Using your system Git installation (automatically shares your system Git Credential Manager and SSH configuration).'}
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="qw-muted qw-small">Checking dependencies…</p>
        )}
      </div>

      {/* 2. Git remote */}
      <div className="qw-settings-section">
        <h4>Git remote</h4>
        <div className="qw-conn-card">
          <div className="qw-ai-title">
            <strong>Remote account</strong>
            {gitRemote?.connected ? (
              <span className="qw-badge qw-badge-ok">
                <Check size={11} strokeWidth={2.5} aria-hidden />
                {gitRemote.host === 'github.com' ? 'GitHub' : gitRemote.host}
                {gitRemote.account ? ` (${gitRemote.account})` : ''}
              </span>
            ) : (
              <span className="qw-badge">Not signed in</span>
            )}
          </div>

          {gitRemote ? (
            gitRemote.source === 'token' ? (
              <div className="qw-row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className="qw-small qw-muted">
                  Signed in to <strong>{gitRemote.host}</strong>
                  {gitRemote.account ? ` as ${gitRemote.account}` : ''} using a saved personal access token (kept on this computer only).
                </span>
                <button
                  type="button"
                  className="qw-btn qw-btn-sm"
                  disabled={gitRemoteBusy !== null}
                  onClick={() => void disconnectGitRemote()}
                >
                  Disconnect
                </button>
              </div>
            ) : (
              <>
                {gitRemote.connected ? (
                  <p className="qw-small qw-muted">
                    {gitRemote.source === 'gh'
                      ? `Signed in via GitHub CLI${gitRemote.account ? ` (${gitRemote.account})` : ''}. QWrite uses your existing credentials automatically — no personal access token is needed.`
                      : `Signed in via ${gitRemote.helper ?? 'system Git credential helper'}${gitRemote.account ? ` (${gitRemote.account})` : ''}. QWrite uses your system Git credentials automatically — no personal access token is needed.`}
                  </p>
                ) : (
                  <p className="qw-small qw-muted">
                    {gitRemote.canBrowserLogin
                      ? 'Sign in with your browser via Git Credential Manager / GitHub CLI to push, pull, and clone private repositories without creating a token.'
                      : 'Connect to GitHub (or another Git host) to push, pull, and clone private repositories over HTTPS. Install Git for Windows or GitHub CLI for one-click browser sign-in, or save a personal access token below.'}
                  </p>
                )}

                <div className="qw-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {gitRemote.canBrowserLogin && !gitRemote.connected && (
                    <button
                      type="button"
                      className="qw-btn qw-btn-primary"
                      disabled={gitRemoteBusy !== null}
                      onClick={() => void loginGitBrowser()}
                    >
                      <ExternalLink size={13} aria-hidden />
                      {gitRemoteBusy === 'browser' ? 'Waiting for browser sign-in…' : 'Sign in with GitHub in browser'}
                    </button>
                  )}
                  {gitRemote.canBrowserLogin && gitRemote.connected && (
                    <button
                      type="button"
                      className="qw-btn qw-btn-sm qw-btn-subtle"
                      disabled={gitRemoteBusy !== null}
                      onClick={() => void loginGitBrowser()}
                    >
                      <ExternalLink size={12} aria-hidden />
                      {gitRemoteBusy === 'browser' ? 'Waiting for browser…' : 'Switch / re-authenticate in browser'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="qw-btn qw-btn-sm qw-btn-subtle"
                    onClick={() => setPatOpen((v) => !v)}
                    aria-expanded={patOpen}
                  >
                    <KeyRound size={12} aria-hidden />
                    {patOpen ? 'Hide personal access token' : 'Use a personal access token…'}
                  </button>
                </div>

                {patOpen && (
                  <div style={{ borderTop: '1px solid var(--qw-line-soft)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <p className="qw-small qw-muted">
                      Works on any machine and with any Git host (GitHub, GitLab, Bitbucket, Gitea).{' '}
                      <a href="https://github.com/settings/tokens/new" target="_blank" rel="noopener noreferrer">
                        Create a GitHub token
                      </a>
                      . Stored on this computer only, never inside a document repository.
                    </p>
                    <form
                      className="qw-row qw-tools-form"
                      style={{ marginTop: 0, flexWrap: 'wrap' }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        void connectGitRemote();
                      }}
                    >
                      <input
                        className="qw-input qw-mono qw-small"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="Personal access token"
                        value={gitToken}
                        onChange={(e) => setGitToken(e.target.value)}
                        aria-label="Git remote personal access token"
                      />
                      <input
                        className="qw-input qw-small"
                        style={{ maxWidth: 140 }}
                        placeholder="github.com"
                        value={gitHost}
                        onChange={(e) => setGitHost(e.target.value)}
                        aria-label="Git host"
                      />
                      {gitHost.trim().toLowerCase() !== 'github.com' && (
                        <input
                          className="qw-input qw-small"
                          style={{ maxWidth: 120 }}
                          placeholder="Username"
                          value={gitUser}
                          onChange={(e) => setGitUser(e.target.value)}
                          aria-label="Git username"
                        />
                      )}
                      <button type="submit" className="qw-btn qw-btn-sm qw-btn-primary" disabled={!gitToken.trim() || gitRemoteBusy !== null}>
                        {gitRemoteBusy === 'pat' ? 'Connecting…' : 'Save token'}
                      </button>
                    </form>
                  </div>
                )}
              </>
            )
          ) : (
            <p className="qw-muted qw-small">Checking git remote credentials…</p>
          )}

          {gitRemoteMsg && (
            <p className={`qw-small ${gitRemoteMsg.kind === 'err' ? 'qw-missing-note' : 'qw-ok-note'}`} style={{ margin: 0 }}>
              {gitRemoteMsg.text}
            </p>
          )}
        </div>
      </div>

      {/* 3. Zotero */}
      <div className="qw-settings-section" ref={zoteroRef} id="qw-settings-zotero">
        <div className="qw-ai-title" style={{ marginBottom: 8 }}>
          <h4 style={{ margin: 0 }}>Zotero</h4>
          {zotero?.connected && (
            <span className="qw-badge qw-badge-ok">
              <Check size={11} strokeWidth={2.5} aria-hidden />
              Connected
            </span>
          )}
        </div>
        <div className="qw-conn-card">
          <ZoteroSettings />
        </div>
      </div>
    </>
  );
}
