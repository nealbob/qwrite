/**
 * Right-pane "AI" tab:
 * - Agent selector with green Connected / Verified pill + Settings gear.
 * - Global Scope bar (Document / Section / Selection) that adapts automatically to editor context
 *   (selection -> Selection, cursor on heading -> Section, else Document) with manual override.
 * - Quick Actions list (Copyedit, Rewrite, First draft, Address comments, Update writing memory,
 *   plus user-created custom actions): each row has [Run] [Copy prompt].
 * - Free-text Prompt section with Tier dropdown (Default / Small / Medium / Large), Copy prompt, and Run.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  FilePlus2,
  MessageSquare,
  PenLine,
  Play,
  Plus,
  Settings,
  Sparkles,
  Square,
  Wand2,
} from 'lucide-react';
import type { AiModelTierId, AiRunRequest, AiRunnerId, AiScope, QuickPrompt, QuickPromptIcon } from '@qwrite/core/types';
import { useAppState, useController } from '../ui/context';
import type { SidePanelTab } from '../ui/SidePanel';
import { openSettings } from '../ui/settingsUi';
import { waitingForAi } from '../review/review';
import { useReview } from '../review/ui';
import { useMemoryUi } from '../memory/store';
import { TierSelect, formatEffortLabel, formatModelLabel, formatTierSummary } from './ModelSelect';
import { AiMarkdown } from './AiMarkdown';
import {
  aiUi,
  cancelAiRun,
  copyAiPrompt,
  detectEditorScope,
  refreshAiConfig,
  refreshConsolidation,
  setDefaultAiRunner,
  startAiRun,
  updateAiConfig,
  useAiUi,
} from './store';
import './ai.css';

function QuickPromptGlyph({ icon }: { icon: QuickPromptIcon }) {
  switch (icon) {
    case 'sparkles':
      return <Sparkles size={14} aria-hidden />;
    case 'pen':
      return <PenLine size={14} aria-hidden />;
    case 'file-plus':
      return <FilePlus2 size={14} aria-hidden />;
    case 'message':
      return <MessageSquare size={14} aria-hidden />;
    case 'book':
      return <BookOpen size={14} aria-hidden />;
    default:
      return <Wand2 size={14} aria-hidden />;
  }
}

/** Reactive editor context: updates live as cursor or selection moves. */
function useLiveEditorScope() {
  const c = useController();
  useAppState((s) => s.derived.outline);
  const [, setTick] = useState(0);

  useEffect(() => {
    const ed = c.editor;
    if (!ed) return;
    const bump = () => setTick((t) => t + 1);
    ed.on('selectionUpdate', bump);
    ed.on('transaction', bump);
    return () => {
      ed.off('selectionUpdate', bump);
      ed.off('transaction', bump);
    };
  }, [c, c.editor]);

  return detectEditorScope(c);
}

function useElapsed(startedAt?: string): string {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    if (!startedAt) return setSec(0);
    const t0 = new Date(startedAt).getTime();
    const tick = () => setSec(Math.max(0, Math.floor((Date.now() - t0) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function CopyPromptButton({ disabled, copied, onClick, title }: { disabled?: boolean; copied: boolean; onClick: () => void; title?: string }) {
  return (
    <button
      type="button"
      className={`qw-btn qw-btn-sm qw-ai-icon-sq${copied ? ' is-copied' : ''}`}
      disabled={disabled}
      title={title ?? 'Copy generated prompt to paste into an external AI app'}
      aria-label={title ?? 'Copy prompt'}
      onClick={onClick}
    >
      {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
    </button>
  );
}

export function AiTabTitle() {
  const running = useAiUi((s) => s.activeRun?.state === 'running');
  const due = useAiUi((s) => !!s.consolidation?.due);
  return (
    <>
      AI
      {running ? (
        <span className="qw-ai-dot is-running" title="AI task running" />
      ) : due ? (
        <span className="qw-ai-dot is-due" title="Writing memory update recommended" />
      ) : null}
    </>
  );
}

export function AiTab() {
  const c = useController();
  const hasDoc = useAppState((s) => !!s.payload);
  const threads = useAppState((s) => s.threads);
  useReview((s) => s.authors);
  const config = useAiUi((s) => s.config);
  const runners = useAiUi((s) => s.runners);
  const checks = useAiUi((s) => s.connectionChecks);
  const activeRun = useAiUi((s) => s.activeRun);
  const lastRun = useAiUi((s) => s.lastRun);
  const consolidation = useAiUi((s) => s.consolidation);
  const error = useAiUi((s) => s.error);
  const scopeOverride = useAiUi((s) => s.scopeOverride);
  const focusPromptTick = useAiUi((s) => s.focusPromptTick);
  const memData = useMemoryUi((s) => s.data);

  const [prompt, setPrompt] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const ctx = useLiveEditorScope();

  useEffect(() => {
    if (!config) void refreshAiConfig();
    if (hasDoc) void refreshConsolidation();
  }, [hasDoc]);

  useEffect(() => {
    if (focusPromptTick > 0) {
      requestAnimationFrame(() => promptRef.current?.focus());
    }
  }, [focusPromptTick]);

  // Clear an unreachable manual override cleanly (e.g. Selection cleared or no headings).
  const effectiveScope: AiScope = (() => {
    const chosen = scopeOverride ?? ctx.autoScope;
    if (chosen === 'selection' && !ctx.hasSelection) return ctx.autoScope;
    if (chosen === 'section' && !ctx.section) return ctx.autoScope;
    return chosen;
  })();

  const book = c.review.book();
  const openAiComments = useMemo(
    () => Object.values({ ...c.pendingThreads, ...threads }).filter((t) => waitingForAi(t, book)).length,
    [threads, c.pendingThreads, book],
  );

  const running = activeRun?.state === 'running';
  const elapsed = useElapsed(running ? activeRun?.startedAt : undefined);

  const activeRunnerId: AiRunnerId = config?.defaultRunner ?? runners[0]?.id ?? 'claude-code';
  const runnerInfo = runners.find((r) => r.id === activeRunnerId);
  const runnerCheck = checks[activeRunnerId];
  const isApiRunner = runnerInfo?.kind === 'api';
  const isConnected = !!(runnerInfo && runnerInfo.available && runnerInfo.mcpConnected && runnerCheck?.ok !== false);

  const promptTier: AiModelTierId = config?.promptTier ?? 'medium';
  const setPromptTier = (nextTier: AiModelTierId) => {
    if (!config) return;
    void updateAiConfig({ promptTier: nextTier }).catch(() => {});
  };

  const buildQuickReq = (qp: QuickPrompt): AiRunRequest => ({
    quickPromptId: qp.id,
    runner: activeRunnerId,
    ...(qp.usesScope ? { scope: effectiveScope } : {}),
    ...(qp.usesScope && effectiveScope === 'section' && ctx.section ? { section: ctx.section } : {}),
  });

  const buildFreeReq = (): AiRunRequest => ({
    task: 'assistant',
    runner: activeRunnerId,
    tier: promptTier,
    scope: effectiveScope,
    ...(effectiveScope === 'section' && ctx.section ? { section: ctx.section } : {}),
    prompt: prompt.trim(),
  });

  const runQuick = async (qp: QuickPrompt) => {
    await c.flush().catch(() => {});
    await startAiRun(buildQuickReq(qp)).catch(() => {});
  };

  const runFree = async () => {
    await c.flush().catch(() => {});
    await startAiRun(buildFreeReq()).catch(() => {});
  };

  const doCopy = async (key: string, req: AiRunRequest) => {
    const ok = await copyAiPrompt(req);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    }
  };

  const shownRun = activeRun ?? lastRun;
  const shownRunRunner = shownRun ? runners.find((r) => r.id === shownRun.runner) : undefined;
  const memCount = memData?.entries.length ?? 0;
  const memPending = memData?.proposals.length ?? 0;
  const selectedWords = ctx.selectedText ? ctx.selectedText.split(/\s+/).filter(Boolean).length : 0;
  const selectedSnippet = ctx.selectedText.length > 52 ? ctx.selectedText.slice(0, 51) + '…' : ctx.selectedText;

  return (
    <div className="qw-ai-tab">
      {/* 1. Agent & connection status */}
      <section className="qw-ai-section">
        <div className="qw-ai-head">
          <span className="qw-ai-label">Agent</span>
          <div className="qw-ai-head-right">
            {runnerInfo &&
              (isConnected ? (
                <button
                  type="button"
                  className="qw-ai-conn is-ok"
                  title={
                    runnerCheck?.message ??
                    (isApiRunner
                      ? runnerInfo.requiresApiKey
                        ? `${runnerInfo.name} API key configured (${runnerInfo.apiKeyHint ?? 'saved'})`
                        : `${runnerInfo.name} local endpoint ready`
                      : `${runnerInfo.name} CLI found and QWrite MCP is connected`)
                  }
                  onClick={() => openSettings('agents')}
                >
                  <Check size={11} strokeWidth={2.6} aria-hidden />
                  {runnerCheck?.ok ? 'Verified' : isApiRunner ? 'Ready' : 'Connected'}
                </button>
              ) : isApiRunner ? (
                <button
                  type="button"
                  className="qw-ai-conn is-warn"
                  title={
                    runnerCheck?.ok === false
                      ? runnerCheck.message
                      : runnerInfo.requiresApiKey
                        ? `Add an API key for ${runnerInfo.name} in Settings > AI Agents`
                        : `${runnerInfo.name} is not reachable. Start it locally or choose another provider in Settings > AI Agents.`
                  }
                  onClick={() => openSettings('agents')}
                >
                  {runnerCheck?.ok === false ? 'Check failed' : runnerInfo.requiresApiKey ? 'Add API key' : 'Not running'}
                </button>
              ) : runnerInfo.available ? (
                <button
                  type="button"
                  className="qw-ai-conn is-warn"
                  title={runnerCheck?.ok === false ? runnerCheck.message : 'CLI found, but QWrite MCP is not connected — click to connect'}
                  onClick={() => openSettings('agents')}
                >
                  {runnerCheck?.ok === false ? 'Check failed' : 'Connect MCP'}
                </button>
              ) : (
                <button type="button" className="qw-ai-conn is-off" onClick={() => openSettings('agents')}>
                  Not found
                </button>
              ))}
            <button
              type="button"
              className="qw-icon-btn qw-icon-sm"
              title="AI Agents settings, connections & quick actions"
              aria-label="AI Agents settings"
              onClick={() => openSettings('agents')}
            >
              <Settings size={14} aria-hidden />
            </button>
          </div>
        </div>
        <select
          className="qw-input qw-ai-select-full"
          aria-label={isApiRunner ? 'Default AI API provider' : 'Default AI CLI agent'}
          value={activeRunnerId}
          disabled={running || !config}
          onChange={(e) => void setDefaultAiRunner(e.target.value as AiRunnerId)}
        >
          {runners.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
              {r.kind === 'api'
                ? r.requiresApiKey && !r.hasApiKey
                  ? ' (add API key)'
                  : ''
                : r.id !== 'custom' && !r.available
                  ? ' (not installed)'
                  : ''}
            </option>
          ))}
        </select>
      </section>

      {/* 2. Global Scope (applies to Quick Prompts & Prompt; auto-adapts to selection / heading) */}
      <section className="qw-ai-section qw-ai-divider">
        <div className="qw-ai-head">
          <span className="qw-ai-label">Scope</span>
          <div className="qw-ai-head-right">
            {scopeOverride ? (
              <button
                type="button"
                className="qw-link-btn qw-small"
                title="Return to automatic scope (Selection when highlighted, Section on a heading, else Document)"
                onClick={() => aiUi.set({ scopeOverride: null })}
              >
                Auto
              </button>
            ) : (
              <span className="qw-muted qw-small" title="Automatically switches based on your cursor and selection">
                Auto
              </span>
            )}
          </div>
        </div>
        <div className="qw-seg qw-ai-scope-full" role="group" aria-label="AI action scope">
          {(['document', 'section', 'selection'] as const).map((sc) => (
            <button
              key={sc}
              type="button"
              className={effectiveScope === sc ? 'is-active' : ''}
              disabled={(sc === 'section' && !ctx.section) || (sc === 'selection' && !ctx.hasSelection)}
              onClick={() => aiUi.set({ scopeOverride: sc === ctx.autoScope ? null : sc })}
            >
              {sc === 'document' ? 'Document' : sc === 'section' ? 'Section' : 'Selection'}
            </button>
          ))}
        </div>
        {effectiveScope === 'section' && ctx.section && (
          <div className="qw-ai-target qw-small" title={ctx.section}>
            Section: <strong>{ctx.section}</strong>
          </div>
        )}
        {effectiveScope === 'selection' && ctx.selectedText && (
          <div className="qw-ai-target qw-small" title={ctx.selectedText}>
            Selection: “{selectedSnippet}” <span className="qw-muted">({selectedWords}w)</span>
          </div>
        )}
      </section>

      {/* 3. Quick Actions — each row: [Execute button] [Copy prompt] */}
      <section className="qw-ai-section qw-ai-divider">
        <div className="qw-ai-head">
          <span className="qw-ai-label">Quick actions</span>
          <button
            type="button"
            className="qw-icon-btn qw-icon-sm"
            title="Manage or add custom quick actions"
            aria-label="Manage quick actions"
            onClick={() => openSettings('agents')}
          >
            <Plus size={14} aria-hidden />
          </button>
        </div>

        <div className="qw-ai-qp-rows">
          {(config?.quickPrompts ?? []).map((qp) => {
            const isComments = qp.id === 'comments';
            const isMemory = qp.id === 'update-memory';
            const tierLabel = formatTierSummary(qp.tier, config, runnerInfo);
            const tip = [
              qp.description,
              `${runnerInfo?.name ?? activeRunnerId} · ${tierLabel}`,
              qp.shortcut ? `Shortcut: ${qp.shortcut}` : '',
            ]
              .filter(Boolean)
              .join(' — ');
            const disabledRun = !hasDoc || running || (isComments && openAiComments === 0);
            const disabledCopy = !hasDoc || (isComments && openAiComments === 0);

            return (
              <div key={qp.id} className="qw-ai-action-row">
                <button
                  type="button"
                  className={`qw-btn qw-ai-action-btn${isMemory && consolidation?.due ? ' is-due' : ''}`}
                  disabled={disabledRun}
                  title={tip}
                  onClick={() => void runQuick(qp)}
                >
                  <QuickPromptGlyph icon={qp.icon} />
                  <span>{qp.label}</span>
                  {isComments && openAiComments > 0 && <span className="qw-count qw-count-ai">{openAiComments}</span>}
                  {isMemory && consolidation && (consolidation.newReviews > 0 || consolidation.newRewrites > 0) && (
                    <span className={`qw-ai-pill${consolidation.due ? ' is-due' : ''}`}>
                      {consolidation.due
                        ? `${consolidation.newRejections + consolidation.newRewrites || consolidation.newReviews} due`
                        : `${consolidation.newReviews} new`}
                    </span>
                  )}
                </button>
                <CopyPromptButton
                  disabled={disabledCopy}
                  copied={copiedKey === qp.id}
                  title={`Copy “${qp.label}” prompt for an external AI app`}
                  onClick={() => void doCopy(qp.id, buildQuickReq(qp))}
                />
              </div>
            );
          })}
        </div>

        <div className="qw-ai-mem-links">
          <button
            type="button"
            className="qw-link-btn qw-small"
            onClick={() => openSettings('memory')}
            title="Open the Writing memory dialog to browse, edit, or accept proposed memories"
          >
            <ExternalLink size={11} aria-hidden /> View writing memory ({memCount}
            {memPending > 0 ? ` · ${memPending} pending` : ''})
          </button>
        </div>
      </section>

      {/* 4. Free-text Prompt (uses global Scope above + its own Tier dropdown) */}
      <section className="qw-ai-section qw-ai-divider">
        <div className="qw-ai-head">
          <span className="qw-ai-label">Prompt</span>
          <TierSelect
            tier={promptTier}
            config={config}
            runner={runnerInfo}
            disabled={running || !config}
            ariaLabel="Prompt model tier"
            className="qw-ai-model-inline"
            onChange={setPromptTier}
          />
        </div>
        <textarea
          ref={promptRef}
          className="qw-input qw-ai-prompt-input"
          rows={4}
          placeholder={
            effectiveScope === 'selection'
              ? 'Ask the agent to edit or review your selection…'
              : effectiveScope === 'section' && ctx.section
                ? `Ask about “${ctx.section}”…`
                : 'Ask the agent to edit, tighten, or review…'
          }
          value={prompt}
          disabled={!hasDoc || running}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && prompt.trim() && !running && hasDoc) {
              e.preventDefault();
              void runFree();
            }
          }}
        />
        <div className="qw-row qw-ai-prompt-foot">
          <CopyPromptButton
            disabled={!hasDoc}
            copied={copiedKey === 'assistant'}
            title="Copy full prompt (with scope & context) to paste into an external AI app"
            onClick={() => void doCopy('assistant', buildFreeReq())}
          />
          <span className="qw-muted qw-small">{copiedKey === 'assistant' ? 'Prompt copied' : 'Ctrl+Enter to run'}</span>
          <div className="qw-tb-spacer" />
          {running ? (
            <button type="button" className="qw-btn qw-btn-sm" onClick={() => void cancelAiRun()}>
              <Square size={12} aria-hidden /> Cancel
            </button>
          ) : (
            <button
              type="button"
              className="qw-btn qw-btn-sm qw-btn-primary"
              disabled={!hasDoc || !prompt.trim()}
              onClick={() => void runFree()}
            >
              <Play size={12} aria-hidden /> Run
            </button>
          )}
        </div>
      </section>

      {error && <div className="qw-ai-error qw-small">{error}</div>}

      {/* 5. Run status / activity output */}
      {shownRun && (
        <section className={`qw-ai-run is-${shownRun.state}`}>
          <div className="qw-ai-run-head">
            <span className={`qw-ai-dot is-${shownRun.state}`} />
            <strong>{shownRun.label ?? 'AI run'}</strong>
            <span className="qw-muted qw-small">
              {shownRunRunner?.name ?? shownRun.runner}
              {shownRun.model ? ` · ${formatModelLabel(shownRun.model, shownRunRunner)}` : ''}
              {shownRun.effort ? ` (${formatEffortLabel(shownRun.effort)})` : ''}
              {shownRun.usage
                ? ` · ${shownRun.usage.toolCalls} tool${shownRun.usage.toolCalls === 1 ? '' : 's'} · ${((shownRun.usage.inputTokens + shownRun.usage.outputTokens) / 1000).toFixed(1)}k tok`
                : ''}
            </span>
            <div className="qw-tb-spacer" />
            <span className="qw-muted qw-small">{shownRun.state === 'running' ? elapsed : shownRun.state}</span>
          </div>
          {shownRun.error && <div className="qw-ai-error qw-small">{shownRun.error}</div>}
          {!shownRun.error && (shownRun.output || shownRun.summary) && (
            <AiMarkdown text={shownRun.output || shownRun.summary || ''} />
          )}
          {shownRun.activity &&
            (shownRun.state === 'running' ? (
              <pre className="qw-ai-log">{shownRun.activity.slice(-2000)}</pre>
            ) : (
              <details className="qw-ai-activity">
                <summary className="qw-muted qw-small">
                  Activity log
                  {shownRun.usage?.toolCalls ? ` (${shownRun.usage.toolCalls} tool ${shownRun.usage.toolCalls === 1 ? 'call' : 'calls'})` : ''}
                </summary>
                <pre className="qw-ai-log">{shownRun.activity.slice(-2000)}</pre>
              </details>
            ))}
        </section>
      )}
    </div>
  );
}

export const aiTab: SidePanelTab = {
  id: 'ai',
  title: <AiTabTitle />,
  render: () => <AiTab />,
};
