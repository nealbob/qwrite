/**
 * Settings > Connections: one-click / prompt-based MCP setup for AI apps, Quarto & Git, and Zotero.
 */
import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import type { AiClientId, AiClientInfo, AiClientsResponse, GitRemoteStatus, ToolsStatus } from '@qwrite/core/types';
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

function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  }
  return Promise.resolve(false);
}

function buildAgentPrompt(ai: AiClientsResponse): string {
  const stdio = [ai.mcpCommand, ...ai.mcpArgs].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
  return [
    'Connect to QWrite as a local MCP server named "qwrite" by adding it to your MCP configuration, then verify the connection by calling get_document.',
    '',
    `Stdio command: ${stdio}`,
    `Streamable HTTP URL (when QWrite is running): ${ai.mcpUrl}`,
  ].join('\n');
}

function AiClientRow({
  client,
  busy,
  onConnect,
}: {
  client: AiClientInfo;
  busy: boolean;
  onConnect: (id: AiClientId) => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyConfig = async (text: string) => {
    if (await copyText(text)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };
  return (
    <li className="qw-ai-row">
      <div className="qw-ai-info">
        <div className="qw-ai-title">
          <strong>{client.name}</strong>
          {client.connected ? (
            <span className="qw-badge qw-badge-ok">
              <Check size={11} strokeWidth={2.5} aria-hidden />
              {COPY.settings.connections.connected}
            </span>
          ) : client.detected ? (
            <span className="qw-badge qw-badge-found">{COPY.settings.connections.detected}</span>
          ) : (
            <span className="qw-badge">{COPY.settings.connections.notDetected}</span>
          )}
        </div>
        <div className="qw-muted qw-small qw-ai-detail" title={client.detail}>
          {client.detail}
        </div>
      </div>
      <div className="qw-ai-actions">
        {client.canConnect && (
          <button
            type="button"
            className={`qw-btn ${client.detected && !client.connected ? 'qw-btn-primary' : 'qw-btn-subtle'}`}
            disabled={busy}
            onClick={() => onConnect(client.id)}
          >
            {client.connected ? COPY.settings.connections.reconnect : COPY.settings.connections.connect}
          </button>
        )}
        {client.snippet && (
          <button type="button" className="qw-btn qw-btn-subtle" onClick={() => void copyConfig(client.snippet!)}>
            {copied ? COPY.settings.connections.copied : COPY.settings.connections.copyConfig}
          </button>
        )}
      </div>
    </li>
  );
}

export function AiToolsSettings() {
  const section = useSettingsUi((s) => s.section);
  const zotero = useAppState((s) => s.zotero);
  const zoteroRef = useRef<HTMLDivElement | null>(null);

  const [ai, setAi] = useState<AiClientsResponse | null>(null);
  const [aiBusy, setAiBusy] = useState<AiClientId | null>(null);
  const [aiMsg, setAiMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [quartoDraft, setQuartoDraft] = useState('');
  const [toolsBusy, setToolsBusy] = useState(false);
  const [toolsMsg, setToolsMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [gitRemote, setGitRemote] = useState<GitRemoteStatus | null>(null);
  const [gitToken, setGitToken] = useState('');
  const [gitHost, setGitHost] = useState('github.com');
  const [gitUser, setGitUser] = useState('');
  const [gitRemoteBusy, setGitRemoteBusy] = useState(false);
  const [gitRemoteMsg, setGitRemoteMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (section === 'zotero') zoteroRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [section]);

  useEffect(() => {
    let live = true;
    void api.getAiClients().then(
      (r) => {
        if (live) setAi(r);
      },
      (e) => {
        if (live) setAiMsg({ kind: 'err', text: (e as Error).message });
      },
    );
    void api.getTools().then(
      (t) => {
        if (!live) return;
        setTools(t);
        setQuartoDraft(t.quarto.configured ?? '');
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
      },
      () => {},
    );
    const connectGitRemote = async () => {
    setGitRemoteBusy(true);
    setGitRemoteMsg(null);
    try {
      const g = await api.connectGitRemote({ token: gitToken, host: gitHost, username: gitUser });
      setGitRemote(g);
      setGitToken('');
      setGitRemoteMsg({ kind: 'ok', text: `Connected to ${g.host}${g.account ? ` as ${g.account}` : ''}.` });
    } catch (e) {
      setGitRemoteMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setGitRemoteBusy(false);
    }
  };

  const disconnectGitRemote = async () => {
    setGitRemoteBusy(true);
    setGitRemoteMsg(null);
    try {
      const g = await api.disconnectGitRemote();
      setGitRemote(g);
      setGitRemoteMsg({ kind: 'ok', text: 'Saved token removed.' });
    } catch (e) {
      setGitRemoteMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setGitRemoteBusy(false);
    }
  };

  return () => {
      live = false;
    };
  }, []);

  const connect = async (id: AiClientId) => {
    setAiBusy(id);
    setAiMsg(null);
    try {
      const res = await api.connectAiClient(id);
      setAi(res.status);
      const parts = ['Connected.'];
      if (res.restartNote) parts.push(res.restartNote);
      if (res.backupPath) parts.push('A backup of your previous config was saved next to it.');
      setAiMsg({ kind: 'ok', text: parts.join(' ') });
    } catch (e) {
      setAiMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setAiBusy(null);
    }
  };

  const copyPrompt = async () => {
    if (!ai) return;
    if (await copyText(buildAgentPrompt(ai))) {
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    }
  };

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

  const connectGitRemote = async () => {
    setGitRemoteBusy(true);
    setGitRemoteMsg(null);
    try {
      const g = await api.connectGitRemote({ token: gitToken, host: gitHost, username: gitUser });
      setGitRemote(g);
      setGitToken('');
      setGitRemoteMsg({ kind: 'ok', text: `Connected to ${g.host}${g.account ? ` as ${g.account}` : ''}.` });
    } catch (e) {
      setGitRemoteMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setGitRemoteBusy(false);
    }
  };

  const disconnectGitRemote = async () => {
    setGitRemoteBusy(true);
    setGitRemoteMsg(null);
    try {
      const g = await api.disconnectGitRemote();
      setGitRemote(g);
      setGitRemoteMsg({ kind: 'ok', text: 'Saved token removed.' });
    } catch (e) {
      setGitRemoteMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setGitRemoteBusy(false);
    }
  };

  return (
    <>
      <div className="qw-settings-section">
        <h4>{COPY.settings.connections.aiHeading}</h4>
        {aiMsg && <p className={`qw-small ${aiMsg.kind === 'err' ? 'qw-missing-note' : 'qw-ok-note'}`}>{aiMsg.text}</p>}
        {ai ? (
          <>
            <ul className="qw-ai-list">
              {ai.clients.map((client) => (
                <AiClientRow key={client.id} client={client} busy={aiBusy === client.id} onConnect={(id) => void connect(id)} />
              ))}
            </ul>
            <div className="qw-ai-prompt">
              <div className="qw-ai-prompt-head">
                <h5 className="qw-ai-prompt-title">{COPY.settings.connections.genericPromptTitle}</h5>
                <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" onClick={() => void copyPrompt()}>
                  {copiedPrompt ? COPY.settings.connections.copied : COPY.settings.connections.copy}
                </button>
              </div>
              <textarea
                className="qw-input qw-mono qw-small qw-ai-prompt-box"
                readOnly
                rows={4}
                value={buildAgentPrompt(ai)}
                onFocus={(e) => e.currentTarget.select()}
                aria-label={COPY.settings.connections.genericPromptTitle}
              />
            </div>
          </>
        ) : (
          <p className="qw-muted qw-small">{COPY.settings.connections.checkingAi}</p>
        )}
      </div>

      <div className="qw-settings-section">
        {tools ? (
          <>
            <div className="qw-tools-status">
              <div className="qw-ai-title">
                <strong>{COPY.settings.connections.quartoHeading}</strong>
                {tools.quarto.found ? (
                  <span className="qw-badge qw-badge-ok">
                    <Check size={11} strokeWidth={2.5} aria-hidden />
                    {COPY.settings.connections.found}
                  </span>
                ) : (
                  <span className="qw-badge qw-badge-warn">{COPY.settings.connections.notFound}</span>
                )}
              </div>
              {tools.quarto.path || tools.quarto.version ? (
                <div className="qw-muted qw-small qw-ai-detail" title={tools.quarto.path ?? undefined}>
                  {[tools.quarto.version ? `v${tools.quarto.version}` : null, tools.quarto.source ? QUARTO_SOURCE_LABEL[tools.quarto.source] : null, tools.quarto.path]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              ) : (
                <p className="qw-small qw-missing-note">
                  Install from{' '}
                  <a href="https://quarto.org/docs/get-started/" target="_blank" rel="noopener noreferrer">
                    quarto.org
                  </a>{' '}
                  or locate an existing copy below.
                </p>
              )}
            </div>
            <form
              className="qw-row qw-tools-form"
              onSubmit={(e) => {
                e.preventDefault();
                void saveQuarto(quartoDraft.trim() || null);
              }}
            >
              <input
                className="qw-input"
                value={quartoDraft}
                placeholder={COPY.settings.connections.quartoPlaceholder}
                onChange={(e) => setQuartoDraft(e.target.value)}
                aria-label="Quarto executable path"
              />
              {desktop && (
                <button type="button" className="qw-btn qw-btn-subtle" disabled={toolsBusy} onClick={() => void browseQuarto()}>
                  {COPY.settings.connections.locate}
                </button>
              )}
              <button type="submit" className="qw-btn qw-btn-subtle" disabled={toolsBusy || (quartoDraft.trim() || null) === (tools.quarto.configured ?? null)}>
                {COPY.settings.connections.save}
              </button>
              {tools.quarto.configured && (
                <button type="button" className="qw-btn qw-btn-subtle" disabled={toolsBusy} onClick={() => void saveQuarto(null)}>
                  {COPY.settings.connections.auto}
                </button>
              )}
              <button type="button" className="qw-btn qw-btn-subtle" disabled={toolsBusy} onClick={() => void recheckTools()}>
                {COPY.settings.connections.recheck}
              </button>
            </form>
            {toolsMsg && <p className={`qw-small ${toolsMsg.kind === 'err' ? 'qw-missing-note' : 'qw-ok-note'}`}>{toolsMsg.text}</p>}

            <div className="qw-tools-status qw-tools-git">
              <div className="qw-ai-title">
                <strong>{COPY.settings.connections.gitHeading}</strong>
                {tools.git.found ? (
                  <span className="qw-badge qw-badge-ok">
                    <Check size={11} strokeWidth={2.5} aria-hidden />
                    Found
                  </span>
                ) : (
                  <span className="qw-badge qw-badge-warn">Not found</span>
                )}
              </div>
              {(tools.git.bundled || tools.git.path) && (
                <div className="qw-muted qw-small qw-ai-detail" title={tools.git.path ?? undefined}>
                  {[tools.git.bundled ? 'Bundled' : null, tools.git.path].filter(Boolean).join(' · ')}
                </div>
              )}
            </div>

            <div className="qw-tools-status qw-tools-git">
              <div className="qw-ai-title">
                <strong>Git remote</strong>
                {gitRemote?.connected ? (
                  <span className="qw-badge qw-badge-ok">
                    <Check size={11} strokeWidth={2.5} aria-hidden />
                    Connected
                  </span>
                ) : (
                  <span className="qw-badge">Not configured</span>
                )}
              </div>
              {gitRemote ? (
                gitRemote.source === 'token' ? (
                  <div className="qw-row" style={{ marginTop: 6, justifyContent: 'space-between' }}>
                    <span className="qw-small qw-muted">
                      Signed in to {gitRemote.host}
                      {gitRemote.account ? ` as ${gitRemote.account}` : ''} using a saved token (kept on this computer only).
                    </span>
                    <button type="button" className="qw-btn qw-btn-sm" disabled={gitRemoteBusy} onClick={() => void disconnectGitRemote()}>
                      Disconnect
                    </button>
                  </div>
                ) : (
                  <>
                    {gitRemote.connected && (
                      <p className="qw-small qw-muted" style={{ margin: '4px 0 6px' }}>
                        {gitRemote.source === 'gh'
                          ? `Using GitHub CLI (${gitRemote.account ?? 'signed in'}). You can also save a personal access token below.`
                          : `Using system git credential helper (${gitRemote.helper}). You can also save a personal access token below.`}
                      </p>
                    )}
                    {!gitRemote.connected && (
                      <p className="qw-small qw-muted" style={{ margin: '4px 0 6px' }}>
                        Save a personal access token to push, pull, and clone private repositories over HTTPS without signing in via a terminal.{' '}
                        <a href="https://github.com/settings/tokens/new" target="_blank" rel="noopener noreferrer">
                          Create a GitHub token
                        </a>
                        . Kept on this computer only, never in the document or repository.
                      </p>
                    )}
                    <form
                      className="qw-row qw-tools-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void connectGitRemote();
                      }}
                    >
                      <input
                        className="qw-input qw-mono"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="Personal access token"
                        value={gitToken}
                        onChange={(e) => setGitToken(e.target.value)}
                        aria-label="Git remote personal access token"
                      />
                      <input
                        className="qw-input"
                        style={{ maxWidth: 140 }}
                        placeholder="github.com"
                        value={gitHost}
                        onChange={(e) => setGitHost(e.target.value)}
                        aria-label="Git host"
                      />
                      {gitHost.trim().toLowerCase() !== 'github.com' && (
                        <input
                          className="qw-input"
                          style={{ maxWidth: 120 }}
                          placeholder="Username"
                          value={gitUser}
                          onChange={(e) => setGitUser(e.target.value)}
                          aria-label="Git username"
                        />
                      )}
                      <button type="submit" className="qw-btn qw-btn-primary" disabled={!gitToken.trim() || gitRemoteBusy}>
                        {gitRemoteBusy ? 'Connecting…' : 'Connect'}
                      </button>
                    </form>
                  </>
                )
              ) : (
                <p className="qw-muted qw-small">Checking git remote credentials…</p>
              )}
              {gitRemoteMsg && <p className={`qw-small ${gitRemoteMsg.kind === 'err' ? 'qw-missing-note' : 'qw-ok-note'}`}>{gitRemoteMsg.text}</p>}
            </div>
          </>
        ) : (
          <p className="qw-muted qw-small">Checking tools…</p>
        )}
      </div>

      <div className="qw-settings-section" ref={zoteroRef} id="qw-settings-zotero">
        <div className="qw-ai-title">
          <strong>Zotero</strong>
          {zotero?.connected && (
            <span className="qw-badge qw-badge-ok">
              <Check size={11} strokeWidth={2.5} aria-hidden />
              Connected
            </span>
          )}
        </div>
        <ZoteroSettings />
      </div>
    </>
  );
}
