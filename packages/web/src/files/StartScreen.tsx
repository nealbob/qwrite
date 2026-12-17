import { useEffect, useMemo, useState } from 'react';
import { Check, Settings } from 'lucide-react';
import type { GitRemoteStatus, RecentCard, ToolsStatus } from '@qwrite/core/types';
import { COPY } from '../copy';
import { api } from '../api';
import { useAppState, useController } from '../ui/context';
import { openSettings, useSettingsUi } from '../ui/settingsUi';
import { refreshAiConfig, useAiUi } from '../ai/store';
import { openFileDialog, openGuide, openPath } from './store';
import { KindToggle, matchesKind, TemplateCards, useKindFilter, whilePending } from './TemplateGallery';

/** "3 days ago", "today", or a date. */
function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const days = Math.floor((Date.now() - t) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A recent document: its first page (or its template's, or a plain page), title, authors, and where it is. */
function DocRow({ d, onOpen }: { d: RecentCard; onOpen: () => void }) {
  const title = d.title ?? d.name.replace(/\.(qmd|md)$/i, '');
  const facts = [d.author, d.templateTitle, d.words ? `${d.words.toLocaleString()} words` : null, ago(d.openedAt || d.modified)];
  return (
    <li>
      <button className="qw-dl-row" title={d.path} onClick={onOpen}>
        <div className={`qw-tg-page${d.thumb ? ' is-thumb' : ''}${d.kind === 'slides' ? ' is-slide' : ''}`}>
          {d.thumb ? (
            <img src={`/api/fs/recent-thumb?path=${encodeURIComponent(d.path)}&template=${encodeURIComponent(d.template ?? '')}&v=${encodeURIComponent(d.thumb)}`} alt="" draggable={false} />
          ) : (
            [60, 96, 84, 92, 70, 88, 94, 60].map((x, i) => <div key={i} className="qw-tg-line" style={{ width: `${x}%` }} />)
          )}
        </div>
        <span className="qw-dl-text">
          <span className="qw-dl-title">{title}</span>
          {d.subtitle && <span className="qw-dl-sub">{d.subtitle}</span>}
          <span className="qw-dl-facts">{facts.filter(Boolean).join(' · ')}</span>
          <span className="qw-dl-facts qw-dl-place">
            <bdi>{d.place}</bdi>
          </span>
        </span>
      </button>
    </li>
  );
}

/** Shown when the server was started without a file (or the document was closed): a gallery of recent documents and templates. */
export function StartScreen() {
  const c = useController();
  const [cards, setCards] = useState<RecentCard[] | null>(null);
  const [tab, setTab] = useState<'recent' | 'new' | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useKindFilter();
  const [error, setError] = useState<string | null>(null);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [gitRemote, setGitRemote] = useState<GitRemoteStatus | null>(null);
  const aiConfig = useAiUi((s) => s.config);
  const aiRunners = useAiUi((s) => s.runners);
  const aiChecks = useAiUi((s) => s.connectionChecks);
  const zotero = useAppState((s) => s.zotero);
  const settingsOpen = useSettingsUi((s) => s.open);
  useEffect(() => {
    if (settingsOpen) return;
    let live = true;
    void refreshAiConfig();
    void api.getTools().then(
      (t) => {
        if (live) setTools(t);
      },
      () => {},
    );
    void api.getGitRemote().then(
      (g) => {
        if (live) setGitRemote(g);
      },
      () => {},
    );
    if (!zotero) {
      void api.zotero().then(
        (z) => {
          if (live) c.setZotero(z);
        },
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [c, settingsOpen, zotero]);
  useEffect(
    () =>
      whilePending(
        async () => {
          const r = await api.fsRecentCards();
          return { pending: r.cards.some((d) => d.thumbPending), show: () => setCards(r.cards) };
        },
        () => setCards((c) => c ?? []),
      ),
    [],
  );
  // Recent documents first when there are any; otherwise the templates.
  const shown = tab ?? (cards === null ? null : cards.length ? 'recent' : 'new');
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    const ofKind = (cards ?? []).filter((d) => matchesKind(kind, d.kind));
    if (!t) return ofKind;
    return ofKind.filter((d) => [d.title, d.subtitle, d.author, d.templateTitle, d.name, d.path].some((x) => x?.toLowerCase().includes(t)));
  }, [cards, q, kind]);
  const open = (p: string) => openPath(c, p).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  const defaultRunner = aiRunners.find((r) => r.id === (aiConfig?.defaultRunner ?? aiRunners[0]?.id ?? 'claude-code')) ?? aiRunners[0];
  const defaultCheck = defaultRunner ? aiChecks[defaultRunner.id] : undefined;
  const aiConnected = !!(defaultRunner && defaultRunner.available && defaultRunner.mcpConnected && defaultCheck?.ok !== false);
  const aiIsApi = defaultRunner?.kind === 'api';
  const gitLabel = gitRemote?.connected ? (gitRemote.host === 'github.com' ? 'GitHub' : gitRemote.host) : 'GitHub';
  return (
    <div className="qw-start">
      <h1 className="qw-start-brand">{COPY.appName}</h1>
      <p className="qw-muted qw-start-tagline">
        {COPY.start.taglineBeforeLink}
        <a href="https://quarto.org" target="_blank" rel="noopener noreferrer">
          {COPY.start.taglineLinkText}
        </a>
        {COPY.start.taglineAfterLink}
      </p>
      <div className="qw-start-conn" aria-label={COPY.start.connectionsAria}>
        {defaultRunner && (
          <button
            type="button"
            className="qw-start-conn-pill"
            onClick={() => openSettings('agents')}
            title={defaultCheck ? defaultCheck.message : `Default AI agent: ${defaultRunner.name}. Click to manage AI Agents.`}
          >
            <span>{defaultRunner.name}</span>
            {aiConnected ? (
              <span className="qw-ai-conn is-ok">
                <Check size={11} strokeWidth={2.6} aria-hidden />
                {defaultCheck?.ok ? 'Verified' : aiIsApi ? 'Ready' : 'Connected'}
              </span>
            ) : (
              <span className="qw-ai-conn is-off">
                {aiIsApi ? (defaultCheck?.ok === false ? 'Check failed' : 'Add API key') : defaultRunner.available ? 'Connect MCP' : 'Not found'}
              </span>
            )}
          </button>
        )}
        <button
          type="button"
          className="qw-start-conn-pill"
          onClick={() => openSettings('ai')}
          title="Git remote credentials"
        >
          <span>{gitLabel}</span>
          {gitRemote?.connected ? (
            <span className="qw-ai-conn is-ok">
              <Check size={11} strokeWidth={2.6} aria-hidden />
              Connected
            </span>
          ) : (
            <span className="qw-ai-conn is-off">Not connected</span>
          )}
        </button>
        <button
          type="button"
          className="qw-start-conn-pill"
          onClick={() => openSettings('zotero')}
          title="Zotero citation library"
        >
          <span>Zotero</span>
          {zotero?.connected ? (
            <span className="qw-ai-conn is-ok">
              <Check size={11} strokeWidth={2.6} aria-hidden />
              Connected
            </span>
          ) : (
            <span className="qw-ai-conn is-off">Not connected</span>
          )}
        </button>
        <button type="button" className="qw-icon-btn qw-icon-sm qw-start-conn-btn" onClick={() => openSettings('agents')} title={COPY.start.connectionsButtonTitle} aria-label={COPY.start.connectionsButtonTitle}>
          <Settings size={14} aria-hidden />
        </button>
      </div>
      {tools && !tools.quarto.found && (
        <div className="qw-banner qw-banner-warn qw-start-banner" role="status">
          <span className="qw-banner-body">
            <strong>{COPY.start.quartoMissingTitle}</strong> Install{' '}
            <a href="https://quarto.org/docs/get-started/" target="_blank" rel="noopener noreferrer">
              {COPY.start.taglineLinkText}
            </a>
            {COPY.start.quartoMissingAfterLink}
          </span>
          <span className="qw-banner-actions">
            <button type="button" className="qw-btn qw-btn-primary" onClick={() => openSettings('ai')}>
              {COPY.start.locateQuarto}
            </button>
          </span>
        </div>
      )}
      <div className="qw-start-tiles">
        <button className="qw-start-tile" onClick={() => openFileDialog('new')}>
          <span className="qw-start-tile-icon">
            <svg viewBox="0 0 70 99" width="70" height="99" aria-hidden="true">
              <rect x="0.5" y="0.5" width="69" height="98" rx="2" fill="#fff" stroke="#c9ced6" />
              <rect x="9" y="12" width="30" height="5" rx="1" fill="#132f63" />
              {[27, 35, 43, 51, 59, 67].map((y) => (
                <rect key={y} x="9" y={y} width="52" height="3" rx="1.5" fill="#224c95" />
              ))}
              <rect x="9" y="75" width="52" height="3" rx="1.5" fill="#224c95" />
              <rect x="9" y="83" width="32" height="3" rx="1.5" fill="#224c95" />
            </svg>
          </span>
          <span>{COPY.start.newDocument}</span>
        </button>
        <button
          className="qw-start-tile"
          onClick={() => {
            setKind('slides');
            setTab('new');
          }}
        >
          <span className="qw-start-tile-icon">
            <svg viewBox="0 0 176 99" width="123" height="69" aria-hidden="true">
              <rect x="0.5" y="0.5" width="175" height="98" rx="2" fill="#fff" stroke="#c9ced6" />
              <rect x="14" y="14" width="68" height="40" rx="2" fill="#ee7a4a" />
              <rect x="94" y="14" width="68" height="18" rx="2" fill="#d35230" />
              <rect x="94" y="36" width="68" height="18" rx="2" fill="#ee7a4a" />
              <rect x="14" y="62" width="40" height="22" rx="2" fill="#d35230" />
              <rect x="62" y="62" width="40" height="22" rx="2" fill="#ee7a4a" />
              <rect x="110" y="62" width="52" height="22" rx="2" fill="#d35230" />
            </svg>
          </span>
          <span>{COPY.start.newPresentation}</span>
        </button>
        <div className="qw-start-tiles-sep" aria-hidden="true" />
        <button
          className="qw-start-tile"
          title="Open a fresh editable copy of the Getting Started guide"
          onClick={() => void openGuide(c).catch((e) => setError(e instanceof Error ? e.message : String(e)))}
        >
          <span className="qw-start-tile-icon">
            <svg viewBox="0 0 70 99" width="70" height="99" aria-hidden="true">
              <rect x="0.5" y="0.5" width="69" height="98" rx="2" fill="#fff" stroke="#c9ced6" />
              <rect x="10" y="12" width="32" height="4.5" rx="1" fill="#5b9bd5" opacity="0.45" />
              <rect x="10" y="21" width="50" height="3" rx="1.5" fill="#9cc3e6" opacity="0.55" />
              <rect x="10" y="79" width="50" height="3" rx="1.5" fill="#9cc3e6" opacity="0.55" />
              <rect x="10" y="86" width="34" height="3" rx="1.5" fill="#9cc3e6" opacity="0.55" />
              <circle cx="35" cy="51" r="19" fill="#e8f4fc" stroke="#5b9bd5" strokeWidth="2.2" />
              <text x="35" y="59.5" textAnchor="middle" fontSize="25" fontWeight="700" fill="#2e7bc4">?</text>
            </svg>
          </span>
          <span>{COPY.start.gettingStarted}</span>
        </button>
      </div>
      {error && <p className="qw-missing-note">{error}</p>}
      {shown && (
        <>
          <div className="qw-start-tabs" role="tablist">
            <button role="tab" aria-selected={shown === 'recent'} className={shown === 'recent' ? 'is-active' : ''} onClick={() => setTab('recent')}>
              {COPY.start.tabRecent}
            </button>
            <button role="tab" aria-selected={shown === 'new'} className={shown === 'new' ? 'is-active' : ''} onClick={() => setTab('new')}>
              {COPY.start.tabTemplates}
            </button>
          </div>
          <KindToggle />
          {shown === 'recent' ? (
            cards && cards.length ? (
              <>
                {cards.length > 8 && <input className="qw-input qw-start-search" placeholder={COPY.start.searchPlaceholder} value={q} onChange={(e) => setQ(e.target.value)} />}
                <ul className="qw-dl" aria-label={COPY.start.tabRecent}>
                  {filtered.map((d) => (
                    <DocRow key={d.path} d={d} onOpen={() => void open(d.path)} />
                  ))}
                </ul>
                {!filtered.length && <p className="qw-muted qw-small">{COPY.start.noRecentMatch}</p>}
              </>
            ) : (
              <p className="qw-muted qw-small">{COPY.start.noRecentYet}</p>
            )
          ) : (
            <TemplateCards />
          )}
        </>
      )}
    </div>
  );
}
