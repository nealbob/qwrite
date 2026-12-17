/**
 * Settings > AI Agents:
 * - Collapsible AI agent connections (hiding config paths until expanded) with per-agent
 *   Small / Medium / Large model, thinking effort, and extra CLI flag mappings.
 * - Quick Actions manager (single Model class picker, editable prompt templates, shortcuts,
 *   auto-copyedit options, and "+ New quick action" creator).
 * - Free Prompt default tier and opt-in local telemetry toggle.
 */
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Plus, RefreshCw, RotateCcw, Trash2, Zap } from 'lucide-react';
import type {
  AiApiRunnerId,
  AiClientId,
  AiClientInfo,
  AiClientsResponse,
  AiConfig,
  AiCustomizableTierId,
  AiEffortLevel,
  AiModelOption,
  AiModelTierId,
  AiRunnerId,
  AiRunnerInfo,
  AiRunnerTierMap,
  AiTierBinding,
  QuickPrompt,
  QuickPromptIcon,
} from '@qwrite/core/types';
import { COPY } from '../copy';
import { api } from '../api';
import { useSettingsUi } from './settingsUi';
import {
  CUSTOMIZABLE_TIERS,
  EFFORT_OPTIONS,
  ModelComboInput,
  TIER_LABELS,
  TierSelect,
  formatModelLabel,
  formatTierSummary,
} from '../ai/ModelSelect';
import { refreshAiConfig, setAiApiKey, setDefaultAiRunner, testAiConnection, updateAiConfig, useAiUi } from '../ai/store';

const CLI_CLIENT_TO_RUNNER: Partial<Record<AiClientId, AiRunnerId>> = {
  'claude-code': 'claude-code',
  'gemini-cli': 'gemini-cli',
  codex: 'codex',
};

const ICON_OPTIONS: Array<{ id: QuickPromptIcon; label: string }> = [
  { id: 'sparkles', label: 'Sparkles (Copyedit)' },
  { id: 'pen', label: 'Pen (Rewrite)' },
  { id: 'file-plus', label: 'New page (Draft)' },
  { id: 'message', label: 'Comments' },
  { id: 'book', label: 'Book (Memory)' },
  { id: 'wand', label: 'Wand (Custom)' },
];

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

function summarizeRunnerTiers(tierMap: AiRunnerTierMap | undefined, runner?: AiRunnerInfo): string {
  if (!tierMap) return '';
  const labels = CUSTOMIZABLE_TIERS.map((t) => {
    const m = tierMap[t]?.model?.trim();
    return m ? formatModelLabel(m, runner) : 'Default';
  });
  return labels.join(' / ');
}

function RunnerTiersEditor({
  runner,
  config,
  disabled,
}: {
  runner: AiRunnerInfo;
  config: AiConfig;
  disabled?: boolean;
}) {
  const savedMap: AiRunnerTierMap = config.runnerTiers[runner.id] ?? { small: {}, medium: {}, large: {} };
  const [draft, setDraft] = useState<AiRunnerTierMap>(savedMap);
  useEffect(() => {
    setDraft(config.runnerTiers[runner.id] ?? { small: {}, medium: {}, large: {} });
  }, [config.runnerTiers, runner.id]);

  const commitMap = (nextMap: AiRunnerTierMap) => {
    setDraft(nextMap);
    if (JSON.stringify(nextMap) === JSON.stringify(savedMap)) return;
    void updateAiConfig({
      runnerTiers: {
        ...config.runnerTiers,
        [runner.id]: nextMap,
      },
    });
  };

  const patchLocal = (tier: AiCustomizableTierId, patch: Partial<AiTierBinding>) => {
    setDraft((prev) => ({
      ...prev,
      [tier]: { ...prev[tier], ...patch },
    }));
  };

  const flushTier = (tier: AiCustomizableTierId, override?: Partial<AiTierBinding>) => {
    const merged = { ...draft[tier], ...override };
    const clean: AiTierBinding = {
      ...(merged.model?.trim() ? { model: merged.model.trim() } : {}),
      ...(merged.effort ? { effort: merged.effort } : {}),
      ...(merged.extraArgs?.trim() ? { extraArgs: merged.extraArgs.trim() } : {}),
    };
    commitMap({ ...draft, [tier]: clean });
  };

  const hasEffort = !!runner.supportsEffort;
  const hasExtra = runner.kind !== 'api';

  return (
    <div className="qw-tier-box">
      <div className="qw-small qw-muted">
        Model classes for <strong>{runner.name}</strong> —{' '}
        {hasExtra ? (
          <>
            type an alias (e.g. <code>sonnet</code>) or an exact version ID (e.g. <code>claude-sonnet-4-6</code>), or leave blank for the CLI&apos;s own default.
          </>
        ) : (
          <>
            pick a preset or type any model ID supported by {runner.name}
            {runner.defaultModelHint ? (
              <>
                {' '}
                (e.g. <code>{runner.defaultModelHint}</code>)
              </>
            ) : null}
            .
          </>
        )}
      </div>
      <div className={`qw-tier-grid${hasEffort ? '' : ' no-effort'}${hasExtra ? '' : ' no-extra'}`}>
        <span className="qw-tier-col-head">Class</span>
        <span className="qw-tier-col-head">Model / version</span>
        {hasEffort && <span className="qw-tier-col-head">Thinking effort</span>}
        {hasExtra && <span className="qw-tier-col-head">Extra CLI flags</span>}

        {CUSTOMIZABLE_TIERS.map((tier) => {
          const b = draft[tier] ?? {};
          return (
            <div key={tier} style={{ display: 'contents' }}>
              <span className="qw-tier-name">{TIER_LABELS[tier]}</span>
              <div
                onBlur={() => flushTier(tier)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    flushTier(tier);
                  }
                }}
              >
                <ModelComboInput
                  runner={runner}
                  value={b.model ?? ''}
                  disabled={disabled}
                  placeholder={hasExtra ? 'CLI default' : (runner.defaultModelHint ?? 'Model ID')}
                  ariaLabel={`${runner.name} ${TIER_LABELS[tier]} model`}
                  className="qw-small"
                  onChange={(m) => patchLocal(tier, { model: m })}
                />
              </div>
              {hasEffort && (
                <select
                  className="qw-input qw-small"
                  aria-label={`${runner.name} ${TIER_LABELS[tier]} thinking effort`}
                  value={b.effort ?? ''}
                  disabled={disabled}
                  onChange={(e) => {
                    const effort = (e.target.value || undefined) as AiEffortLevel | undefined;
                    flushTier(tier, { effort });
                  }}
                >
                  <option value="">Default</option>
                  {EFFORT_OPTIONS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              )}
              {hasExtra && (
                <input
                  className="qw-input qw-mono qw-small"
                  aria-label={`${runner.name} ${TIER_LABELS[tier]} extra CLI flags`}
                  placeholder="Optional flags"
                  value={b.extraArgs ?? ''}
                  disabled={disabled}
                  onChange={(e) => patchLocal(tier, { extraArgs: e.target.value })}
                  onBlur={() => flushTier(tier)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      flushTier(tier);
                    }
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AiClientAccordionCard({
  client,
  runner,
  config,
  expanded,
  isDefault,
  busy,
  checking,
  onToggle,
  onConnect,
  onSetDefault,
  onTest,
}: {
  client: AiClientInfo;
  runner?: AiRunnerInfo;
  config: AiConfig | null;
  expanded: boolean;
  isDefault: boolean;
  busy: boolean;
  checking: boolean;
  onToggle: () => void;
  onConnect: (id: AiClientId) => void;
  onSetDefault?: (r: AiRunnerId) => void;
  onTest?: (r: AiRunnerId) => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyConfig = async (text: string) => {
    if (await copyText(text)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };
  const tierSummary = runner && config ? summarizeRunnerTiers(config.runnerTiers[runner.id], runner) : '';

  return (
    <div className="qw-qp-card">
      <div className="qw-acc-bar">
        <button type="button" className="qw-qp-head" onClick={onToggle} aria-expanded={expanded}>
          {expanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          <strong className="qw-qp-title">{client.name}</strong>
          {isDefault && <span className="qw-badge qw-badge-found">Default</span>}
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
          <span className="qw-tb-spacer" />
          {!expanded && tierSummary && (
            <span className="qw-muted qw-small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {tierSummary}
            </span>
          )}
        </button>
        {!expanded && client.canConnect && client.detected && !client.connected && (
          <div className="qw-acc-bar-actions">
            <button type="button" className="qw-btn qw-btn-sm qw-btn-primary" disabled={busy} onClick={() => onConnect(client.id)}>
              {COPY.settings.connections.connect}
            </button>
          </div>
        )}
      </div>

      {expanded && (
        <div className="qw-qp-body">
          <div className="qw-row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="qw-muted qw-small qw-mono" style={{ wordBreak: 'break-all' }} title={client.detail}>
              {client.detail}
            </span>
            <div className="qw-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {runner && !isDefault && onSetDefault && (
                <button
                  type="button"
                  className="qw-btn qw-btn-sm qw-btn-subtle"
                  disabled={busy}
                  title={`Make ${client.name} your default in-app CLI agent`}
                  onClick={() => onSetDefault(runner.id)}
                >
                  Set default
                </button>
              )}
              {runner && onTest && (
                <button
                  type="button"
                  className="qw-btn qw-btn-sm qw-btn-subtle"
                  disabled={checking || busy}
                  onClick={() => onTest(runner.id)}
                >
                  <Zap size={12} aria-hidden />
                  {checking ? 'Testing…' : 'Test'}
                </button>
              )}
              {client.canConnect && (
                <button
                  type="button"
                  className={`qw-btn qw-btn-sm ${client.detected && !client.connected ? 'qw-btn-primary' : 'qw-btn-subtle'}`}
                  disabled={busy}
                  onClick={() => onConnect(client.id)}
                >
                  {client.connected ? COPY.settings.connections.reconnect : COPY.settings.connections.connect}
                </button>
              )}
              {client.snippet && (
                <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" onClick={() => void copyConfig(client.snippet!)}>
                  {copied ? COPY.settings.connections.copied : COPY.settings.connections.copyConfig}
                </button>
              )}
            </div>
          </div>

          {runner && config && <RunnerTiersEditor runner={runner} config={config} disabled={busy} />}
        </div>
      )}
    </div>
  );
}

function ApiProviderAccordionCard({
  runner,
  config,
  expanded,
  isDefault,
  checking,
  onToggle,
  onSetDefault,
  onTest,
  onNotify,
}: {
  runner: AiRunnerInfo;
  config: AiConfig;
  expanded: boolean;
  isDefault: boolean;
  checking: boolean;
  onToggle: () => void;
  onSetDefault: () => void;
  onTest: () => void;
  onNotify: (msg: { kind: 'ok' | 'err'; text: string }) => void;
}) {
  const apiId = runner.id as AiApiRunnerId;
  const savedBaseUrl = config.apiProviders?.[apiId]?.baseUrl ?? '';
  const [keyDraft, setKeyDraft] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [baseUrlDraft, setBaseUrlDraft] = useState(savedBaseUrl);
  const [showAdvanced, setShowAdvanced] = useState(!runner.requiresApiKey || !!savedBaseUrl);
  const [liveModels, setLiveModels] = useState<AiModelOption[] | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsNote, setModelsNote] = useState<string | null>(null);
  const autoFetchedRef = useRef(false);

  useEffect(() => {
    setBaseUrlDraft(config.apiProviders?.[apiId]?.baseUrl ?? '');
    if (config.apiProviders?.[apiId]?.baseUrl) setShowAdvanced(true);
  }, [config.apiProviders, apiId]);

  const canFetchModels = runner.hasApiKey || apiId === 'openrouter' || (!runner.requiresApiKey && runner.available);

  const refreshModels = async (silent = false) => {
    setLoadingModels(true);
    if (!silent) setModelsNote(null);
    try {
      const res = await api.aiModels(apiId);
      if (res.models.length) {
        setLiveModels(res.models);
        setModelsNote(`Loaded ${res.models.length} live models from ${runner.name}.`);
      } else if (!silent) {
        setModelsNote('No chat models returned — using built-in list.');
      }
    } catch (e) {
      if (!silent) {
        setModelsNote(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    if (expanded && canFetchModels && !autoFetchedRef.current) {
      autoFetchedRef.current = true;
      void refreshModels(true);
    }
  }, [expanded, canFetchModels]);

  const effectiveRunner: AiRunnerInfo = liveModels?.length
    ? { ...runner, modelOptions: liveModels, models: liveModels.map((m) => m.id) }
    : runner;

  const tierSummary = summarizeRunnerTiers(config.runnerTiers[runner.id], effectiveRunner);

  const saveKey = async () => {
    const trimmed = keyDraft.trim();
    if (!trimmed) return;
    setSavingKey(true);
    try {
      await setAiApiKey(apiId, trimmed);
      setKeyDraft('');
      onNotify({ kind: 'ok', text: `Saved API key for ${runner.name}.` });
      autoFetchedRef.current = true;
      void refreshModels(true);
    } catch (e) {
      onNotify({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSavingKey(false);
    }
  };

  const clearKey = async () => {
    setSavingKey(true);
    try {
      await setAiApiKey(apiId, null);
      setKeyDraft('');
      onNotify({ kind: 'ok', text: `Cleared saved API key for ${runner.name}.` });
    } catch (e) {
      onNotify({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSavingKey(false);
    }
  };

  const flushBaseUrl = () => {
    const next = baseUrlDraft.trim();
    if (next === savedBaseUrl) return;
    void updateAiConfig({
      apiProviders: {
        ...config.apiProviders,
        [apiId]: next ? { baseUrl: next } : {},
      },
    });
  };

  return (
    <div className="qw-qp-card">
      <div className="qw-acc-bar">
        <button type="button" className="qw-qp-head" onClick={onToggle} aria-expanded={expanded}>
          {expanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          <strong className="qw-qp-title">{runner.name}</strong>
          {isDefault && <span className="qw-badge qw-badge-found">Default</span>}
          {!runner.requiresApiKey ? (
            runner.available ? (
              <span className="qw-badge qw-badge-ok">
                <Check size={11} strokeWidth={2.5} aria-hidden />
                Running
              </span>
            ) : (
              <span className="qw-badge">Not running</span>
            )
          ) : runner.hasApiKey ? (
            <span className="qw-badge qw-badge-ok">
              <Check size={11} strokeWidth={2.5} aria-hidden />
              {runner.apiKeySource === 'env' ? 'Env key' : 'Key saved'}
            </span>
          ) : (
            <span className="qw-badge">API key needed</span>
          )}
          <span className="qw-tb-spacer" />
          {!expanded && tierSummary && (
            <span className="qw-muted qw-small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {tierSummary}
            </span>
          )}
        </button>
      </div>

      {expanded && (
        <div className="qw-qp-body">
          <div className="qw-row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="qw-muted qw-small">
              {runner.requiresApiKey
                ? runner.hasApiKey
                  ? `Active key: ${runner.apiKeyHint ?? 'saved locally'}`
                  : `Stored locally in ~/.qwrite/ai-keys.json (or set ${runner.envVar}).`
                : 'Runs locally via OpenAI-compatible API — no API key required.'}
            </span>
            <div className="qw-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {!isDefault && (
                <button
                  type="button"
                  className="qw-btn qw-btn-sm qw-btn-subtle"
                  title={`Make ${runner.name} your default in-app AI provider`}
                  onClick={onSetDefault}
                >
                  Set default
                </button>
              )}
              <button
                type="button"
                className="qw-btn qw-btn-sm qw-btn-subtle"
                disabled={loadingModels || !canFetchModels}
                title={canFetchModels ? `Fetch current models from ${runner.name}` : `Add an API key first to fetch models from ${runner.name}`}
                onClick={() => void refreshModels(false)}
              >
                <RefreshCw size={12} aria-hidden />
                {loadingModels ? 'Loading…' : 'Refresh models'}
              </button>
              <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" disabled={checking} onClick={onTest}>
                <Zap size={12} aria-hidden />
                {checking ? 'Testing…' : 'Test'}
              </button>
            </div>
          </div>

          {runner.requiresApiKey && (
            <div className="qw-row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                type="password"
                className="qw-input qw-mono qw-small"
                style={{ flex: 1, minWidth: 220 }}
                aria-label={`${runner.name} API key`}
                placeholder={runner.hasApiKey ? `Replace key (${runner.apiKeyHint ?? 'saved'})…` : `Paste ${runner.name} API key…`}
                value={keyDraft}
                disabled={savingKey}
                onChange={(e) => setKeyDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && keyDraft.trim()) {
                    e.preventDefault();
                    void saveKey();
                  }
                }}
              />
              <button
                type="button"
                className={`qw-btn qw-btn-sm${keyDraft.trim() ? ' qw-btn-primary' : ''}`}
                disabled={savingKey || !keyDraft.trim()}
                onClick={() => void saveKey()}
              >
                Save key
              </button>
              {runner.apiKeySource === 'stored' && (
                <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" disabled={savingKey} onClick={() => void clearKey()}>
                  Clear
                </button>
              )}
            </div>
          )}

          {runner.supportsBaseUrl && (
            !runner.requiresApiKey || showAdvanced ? (
              <div className="qw-row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="qw-small qw-muted" style={{ minWidth: 70 }}>
                  Endpoint
                </span>
                <input
                  className="qw-input qw-mono qw-small"
                  style={{ flex: 1, minWidth: 220 }}
                  aria-label={`${runner.name} base URL`}
                  placeholder={`${runner.defaultBaseUrl ?? 'https://…'} (default)`}
                  value={baseUrlDraft}
                  onChange={(e) => setBaseUrlDraft(e.target.value)}
                  onBlur={flushBaseUrl}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      flushBaseUrl();
                    }
                  }}
                />
              </div>
            ) : (
              <div>
                <button
                  type="button"
                  className="qw-btn qw-btn-sm qw-btn-subtle"
                  onClick={() => setShowAdvanced(true)}
                  title="Only needed for a custom proxy or compatible endpoint"
                >
                  Advanced: custom endpoint…
                </button>
              </div>
            )
          )}

          {modelsNote && (
            <p className="qw-small qw-muted" style={{ margin: '2px 0 0' }}>
              {modelsNote}
            </p>
          )}

          <RunnerTiersEditor runner={effectiveRunner} config={config} />
        </div>
      )}
    </div>
  );
}

function CustomCliAccordionCard({
  runner,
  config,
  expanded,
  isDefault,
  checking,
  onToggle,
  onSetDefault,
  onTest,
}: {
  runner: AiRunnerInfo;
  config: AiConfig;
  expanded: boolean;
  isDefault: boolean;
  checking: boolean;
  onToggle: () => void;
  onSetDefault: () => void;
  onTest: () => void;
}) {
  const [cmdDraft, setCmdDraft] = useState(config.customCommand ?? '');
  useEffect(() => setCmdDraft(config.customCommand ?? ''), [config.customCommand]);

  const flushCmd = () => {
    const v = cmdDraft.trim();
    if (v !== (config.customCommand ?? '')) {
      void updateAiConfig({ customCommand: v || undefined });
    }
  };

  const hasCmd = !!config.customCommand?.trim();

  return (
    <div className="qw-qp-card">
      <div className="qw-acc-bar">
        <button type="button" className="qw-qp-head" onClick={onToggle} aria-expanded={expanded}>
          {expanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          <strong className="qw-qp-title">Custom CLI</strong>
          {isDefault && <span className="qw-badge qw-badge-found">Default</span>}
          {hasCmd ? <span className="qw-badge qw-badge-ok">Configured</span> : <span className="qw-badge">Optional</span>}
          <span className="qw-tb-spacer" />
        </button>
      </div>
      {expanded && (
        <div className="qw-qp-body">
          <div className="qw-row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              className="qw-input qw-mono qw-small"
              style={{ flex: 1, minWidth: 220 }}
              placeholder="Command template (prompt via stdin, or {prompt} / {model} / {effort})"
              value={cmdDraft}
              onChange={(e) => setCmdDraft(e.target.value)}
              onBlur={flushCmd}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  flushCmd();
                }
              }}
            />
            {!isDefault && hasCmd && (
              <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" onClick={onSetDefault}>
                Set default
              </button>
            )}
            {hasCmd && (
              <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" disabled={checking} onClick={onTest}>
                <Zap size={12} aria-hidden />
                {checking ? 'Testing…' : 'Test'}
              </button>
            )}
          </div>
          <RunnerTiersEditor runner={runner} config={config} />
        </div>
      )}
    </div>
  );
}

function QuickActionEditorCard({
  qp,
  config,
  expanded,
  onToggle,
  onSave,
  onDelete,
  onReset,
  saving,
  innerRef,
}: {
  qp: QuickPrompt;
  config: AiConfig;
  expanded: boolean;
  onToggle: () => void;
  onSave: (next: QuickPrompt) => Promise<void>;
  onDelete?: () => Promise<void>;
  onReset?: () => Promise<void>;
  saving: boolean;
  innerRef?: (el: HTMLDivElement | null) => void;
}) {
  const runners = useAiUi((s) => s.runners);
  const defaultRunner = config.defaultRunner ?? 'claude-code';
  const [draft, setDraft] = useState<QuickPrompt>(qp);
  useEffect(() => setDraft(qp), [qp]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(qp);
  const activeRunnerInfo = runners.find((r) => r.id === defaultRunner);
  const tierSummary = formatTierSummary(draft.tier, config, activeRunnerInfo);

  return (
    <div ref={innerRef} className="qw-qp-card" id={`qw-qp-${qp.id}`}>
      <button type="button" className="qw-qp-head" onClick={onToggle} aria-expanded={expanded}>
        {expanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        <strong className="qw-qp-title">{qp.label}</strong>
        {qp.builtIn ? <span className="qw-badge">Built-in</span> : <span className="qw-badge qw-badge-found">Custom</span>}
        {qp.shortcut && <kbd className="qw-qp-kbd">{qp.shortcut}</kbd>}
        <span className="qw-tb-spacer" />
        <span className="qw-muted qw-small">{tierSummary}</span>
      </button>

      {expanded && (
        <div className="qw-qp-body">
          <div className="qw-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <label style={{ flex: 2, minWidth: 160 }}>
              <span className="qw-small qw-muted">Label</span>
              <input
                className="qw-input"
                value={draft.label}
                maxLength={60}
                onChange={(e) => setDraft({ ...draft, label: e.target.value })}
              />
            </label>
            <label style={{ flex: 1.3, minWidth: 140 }}>
              <span className="qw-small qw-muted">Model class</span>
              <TierSelect
                tier={draft.tier}
                config={config}
                runner={activeRunnerInfo}
                disabled={saving}
                ariaLabel={`${draft.label} model class`}
                onChange={(tier: AiModelTierId) => setDraft({ ...draft, tier })}
              />
            </label>
            <label style={{ flex: 1, minWidth: 130 }}>
              <span className="qw-small qw-muted">Icon</span>
              <select
                className="qw-input"
                value={draft.icon}
                onChange={(e) => setDraft({ ...draft, icon: e.target.value as QuickPromptIcon })}
              >
                {ICON_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ flex: 1, minWidth: 120 }}>
              <span className="qw-small qw-muted">Shortcut</span>
              <input
                className="qw-input qw-mono"
                placeholder="e.g. Ctrl+Alt+E"
                value={draft.shortcut ?? ''}
                maxLength={40}
                onChange={(e) => setDraft({ ...draft, shortcut: e.target.value || undefined })}
              />
            </label>
          </div>

          <label>
            <span className="qw-small qw-muted">Description</span>
            <input
              className="qw-input"
              value={draft.description}
              maxLength={240}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </label>

          <label className="qw-check qw-small">
            <input
              type="checkbox"
              checked={draft.usesScope}
              onChange={(e) => setDraft({ ...draft, usesScope: e.target.checked })}
            />
            <span>Apply global Scope (Document / Section / Selection)</span>
          </label>

          {draft.id === 'copyedit' && (
            <div className="qw-row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="qw-check qw-small" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={!!draft.autoRun}
                  onChange={(e) => setDraft({ ...draft, autoRun: e.target.checked })}
                />
                <span>Auto-copyedit changed paragraphs on idle (backup option)</span>
              </label>
              {draft.autoRun && (
                <label className="qw-row qw-small" style={{ gap: 6, alignItems: 'center' }}>
                  <span className="qw-muted">Idle seconds:</span>
                  <input
                    className="qw-input"
                    type="number"
                    min={10}
                    max={600}
                    style={{ width: 72 }}
                    value={draft.autoIdleSec ?? 45}
                    onChange={(e) => setDraft({ ...draft, autoIdleSec: Math.max(10, Math.min(600, Number(e.target.value) || 45)) })}
                  />
                </label>
              )}
            </div>
          )}

          <label>
            <span className="qw-small qw-muted">
              Prompt template <span className="qw-mono">({`{{doc}} {{purpose}} {{scope}} {{section}} {{selection}} {{links}}`})</span>
            </span>
            <textarea
              className="qw-input qw-mono qw-small"
              rows={7}
              value={draft.prompt}
              onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
            />
          </label>

          <div className="qw-row" style={{ gap: 6 }}>
            {onReset && (
              <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" disabled={saving} onClick={() => void onReset()}>
                <RotateCcw size={12} aria-hidden /> Reset default
              </button>
            )}
            {onDelete && (
              <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" disabled={saving} onClick={() => void onDelete()}>
                <Trash2 size={12} aria-hidden /> Delete
              </button>
            )}
            <div className="qw-tb-spacer" />
            <button
              type="button"
              className={`qw-btn qw-btn-sm${dirty ? ' qw-btn-primary' : ''}`}
              disabled={saving || !dirty || !draft.label.trim() || !draft.prompt.trim()}
              onClick={() => void onSave(draft)}
            >
              Save action
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function AiAgentsSettings() {
  const section = useSettingsUi((s) => s.section);
  const mode = useAiUi((s) => s.mode);
  const config = useAiUi((s) => s.config);
  const runners = useAiUi((s) => s.runners);
  const checks = useAiUi((s) => s.connectionChecks);
  const checking = useAiUi((s) => s.checkingRunner);

  const [ai, setAi] = useState<AiClientsResponse | null>(null);
  const [aiBusy, setAiBusy] = useState<AiClientId | null>(null);
  const [aiMsg, setAiMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [saving, setSaving] = useState(false);
  const [qpMsg, setQpMsg] = useState<string | null>(null);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const [expandedPromptOpen, setExpandedPromptOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    void refreshAiConfig();
    let live = true;
    void api.getAiClients().then(
      (r) => {
        if (live) setAi(r);
      },
      (e) => {
        if (live) setAiMsg({ kind: 'err', text: (e as Error).message });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (section && section.startsWith('qp:')) {
      const id = section.slice(3);
      setExpandedId(id);
      requestAnimationFrame(() => cardRefs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
  }, [section]);

  const connect = async (id: AiClientId) => {
    setAiBusy(id);
    setAiMsg(null);
    try {
      const res = await api.connectAiClient(id);
      setAi(res.status);
      void refreshAiConfig();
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

  const copyGenericPrompt = async () => {
    if (!ai) return;
    if (await copyText(buildAgentPrompt(ai))) {
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    }
  };

  const runCheck = async (r: AiRunnerId) => {
    setAiMsg(null);
    try {
      const res = await testAiConnection(r);
      setAiMsg({ kind: res.ok ? 'ok' : 'err', text: res.message });
    } catch (e) {
      setAiMsg({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const saveQuickPrompts = async (nextList: QuickPrompt[], notice: string) => {
    setSaving(true);
    setQpMsg(null);
    try {
      await updateAiConfig({ quickPrompts: nextList });
      setQpMsg(notice);
    } catch (e) {
      setQpMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const addCustomQuickAction = async () => {
    if (!config) return;
    const id = `custom-${Date.now().toString(36)}`;
    const fresh: QuickPrompt = {
      id,
      label: 'New quick action',
      description: 'Custom quick action.',
      icon: 'wand',
      usesScope: true,
      tier: 'medium',
      models: {},
      prompt: [
        'Work on the open QWrite document {{doc}} using the QWrite MCP tools.',
        '{{purpose}}',
        '{{scope}}',
        'Call `get_document` and `get_memory`, apply targeted edits via `propose_edit`, and summarise what you changed.',
      ].join('\n'),
    };
    await saveQuickPrompts([...config.quickPrompts, fresh], 'Created new quick action.');
    setExpandedId(id);
    requestAnimationFrame(() => cardRefs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  };

  const defaultRunner = config?.defaultRunner ?? runners[0]?.id ?? 'claude-code';
  const defaultRunnerInfo = runners.find((r) => r.id === defaultRunner);
  const customRunnerInfo = runners.find((r) => r.id === 'custom');
  const defaultCheck = checks[defaultRunner];
  const isApiMode = mode === 'api';

  return (
    <>
      {isApiMode && (
        <div className="qw-settings-section">
          <div className="qw-row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <h4 style={{ margin: 0 }}>AI Providers (API)</h4>
            <button
              type="button"
              className="qw-btn qw-btn-sm"
              disabled={checking !== null}
              title="Send a tiny low-cost ping to confirm the default API provider responds"
              onClick={() => void runCheck(defaultRunner)}
            >
              <Zap size={12} aria-hidden />
              {checking ? 'Testing…' : `Test ${defaultRunnerInfo?.name ?? 'provider'}`}
            </button>
          </div>
          <p className="qw-small qw-muted" style={{ margin: '0 0 10px' }}>
            Power in-app Quick Actions and Prompts with your own API key (Anthropic, OpenAI, Gemini, OpenRouter) or a local Ollama server. Expand a provider to add its key and map its{' '}
            <strong>Small</strong>, <strong>Medium</strong>, and <strong>Large</strong> model classes.
          </p>
          {defaultCheck && (
            <p className={`qw-small ${defaultCheck.ok ? 'qw-ok-note' : 'qw-missing-note'}`} style={{ margin: '0 0 8px' }}>
              {defaultCheck.ok ? '✓ ' : ''}
              {defaultCheck.message}
            </p>
          )}
          {aiMsg && <p className={`qw-small ${aiMsg.kind === 'err' ? 'qw-missing-note' : 'qw-ok-note'}`}>{aiMsg.text}</p>}
          {config && (
            <div className="qw-qp-list">
              {runners.map((runner) => (
                <ApiProviderAccordionCard
                  key={runner.id}
                  runner={runner}
                  config={config}
                  expanded={expandedAgentId === runner.id}
                  isDefault={runner.id === defaultRunner}
                  checking={checking === runner.id}
                  onToggle={() => setExpandedAgentId(expandedAgentId === runner.id ? null : runner.id)}
                  onSetDefault={() => void setDefaultAiRunner(runner.id)}
                  onTest={() => void runCheck(runner.id)}
                  onNotify={setAiMsg}
                />
              ))}
            </div>
          )}
        </div>
      )}

      <div className="qw-settings-section">
        <div className="qw-row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <h4 style={{ margin: 0 }}>{isApiMode ? 'External MCP apps' : COPY.settings.connections.aiHeading}</h4>
          {!isApiMode && (
            <button
              type="button"
              className="qw-btn qw-btn-sm"
              disabled={checking !== null}
              title="Send a tiny low-cost ping to confirm the default CLI agent responds"
              onClick={() => void runCheck(defaultRunner)}
            >
              <Zap size={12} aria-hidden />
              {checking ? 'Testing…' : `Test ${defaultRunnerInfo?.name ?? 'agent'}`}
            </button>
          )}
        </div>
        <p className="qw-small qw-muted" style={{ margin: '0 0 10px' }}>
          {isApiMode ? (
            <>
              Connect QWrite&apos;s local MCP server to external AI apps (Claude Desktop, Cursor, Claude Code, Codex, Gemini CLI) so they can read and edit your open document directly.
            </>
          ) : (
            <>
              Connect QWrite&apos;s MCP server to your AI apps. Expand a CLI agent to map its <strong>Small</strong>, <strong>Medium</strong>, and{' '}
              <strong>Large</strong> classes to specific models, versions, or thinking effort levels.
            </>
          )}
        </p>
        {!isApiMode && defaultCheck && (
          <p className={`qw-small ${defaultCheck.ok ? 'qw-ok-note' : 'qw-missing-note'}`} style={{ margin: '0 0 8px' }}>
            {defaultCheck.ok ? '✓ ' : ''}
            {defaultCheck.message}
          </p>
        )}
        {!isApiMode && aiMsg && <p className={`qw-small ${aiMsg.kind === 'err' ? 'qw-missing-note' : 'qw-ok-note'}`}>{aiMsg.text}</p>}
        {ai ? (
          <>
            <div className="qw-qp-list">
              {ai.clients.map((client) => {
                const rId = isApiMode ? undefined : CLI_CLIENT_TO_RUNNER[client.id];
                const runner = rId ? runners.find((r) => r.id === rId) : undefined;
                return (
                  <AiClientAccordionCard
                    key={client.id}
                    client={client}
                    runner={runner}
                    config={config}
                    expanded={expandedAgentId === `mcp:${client.id}`}
                    isDefault={!!rId && rId === defaultRunner}
                    busy={aiBusy === client.id}
                    checking={!!rId && checking === rId}
                    onToggle={() => setExpandedAgentId(expandedAgentId === `mcp:${client.id}` ? null : `mcp:${client.id}`)}
                    onConnect={(id) => void connect(id)}
                    onSetDefault={isApiMode ? undefined : (r) => void setDefaultAiRunner(r)}
                    onTest={isApiMode ? undefined : (r) => void runCheck(r)}
                  />
                );
              })}
              {!isApiMode && config && customRunnerInfo && (
                <CustomCliAccordionCard
                  runner={customRunnerInfo}
                  config={config}
                  expanded={expandedAgentId === 'custom'}
                  isDefault={defaultRunner === 'custom'}
                  checking={checking === 'custom'}
                  onToggle={() => setExpandedAgentId(expandedAgentId === 'custom' ? null : 'custom')}
                  onSetDefault={() => void setDefaultAiRunner('custom')}
                  onTest={() => void runCheck('custom')}
                />
              )}

              <div className="qw-qp-card">
                <div className="qw-acc-bar">
                  <button
                    type="button"
                    className="qw-qp-head"
                    onClick={() => setExpandedPromptOpen((v) => !v)}
                    aria-expanded={expandedPromptOpen}
                  >
                    {expandedPromptOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    <strong className="qw-qp-title">{COPY.settings.connections.genericPromptTitle}</strong>
                    <span className="qw-muted qw-small">For any other MCP-capable agent</span>
                    <span className="qw-tb-spacer" />
                  </button>
                  <div className="qw-acc-bar-actions">
                    <button type="button" className="qw-btn qw-btn-sm qw-btn-subtle" onClick={() => void copyGenericPrompt()}>
                      {copiedPrompt ? COPY.settings.connections.copied : COPY.settings.connections.copy}
                    </button>
                  </div>
                </div>
                {expandedPromptOpen && (
                  <div className="qw-qp-body">
                    <textarea
                      className="qw-input qw-mono qw-small qw-ai-prompt-box"
                      readOnly
                      rows={4}
                      value={buildAgentPrompt(ai)}
                      onFocus={(e) => e.currentTarget.select()}
                      aria-label={COPY.settings.connections.genericPromptTitle}
                    />
                  </div>
                )}
              </div>
            </div>
          </>
        ) : (
          <p className="qw-muted qw-small">{COPY.settings.connections.checkingAi}</p>
        )}
      </div>

      {config && (
        <div className="qw-settings-section">
          <div className="qw-row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <h4 style={{ margin: 0 }}>Quick actions</h4>
            <button type="button" className="qw-btn qw-btn-sm qw-btn-primary" disabled={saving} onClick={() => void addCustomQuickAction()}>
              <Plus size={13} aria-hidden /> New quick action
            </button>
          </div>
          <p className="qw-small qw-muted" style={{ margin: '0 0 10px' }}>
            Assign each action a model class (<strong>Default</strong>, <strong>Small</strong>, <strong>Medium</strong>, or <strong>Large</strong>), customise prompt templates, or set keyboard shortcuts. They appear in the right-pane <strong>AI</strong> tab and editor right-click menu.
          </p>
          <div className="qw-qp-list">
            {config.quickPrompts.map((qp) => (
              <QuickActionEditorCard
                key={qp.id}
                qp={qp}
                config={config}
                expanded={expandedId === qp.id}
                saving={saving}
                innerRef={(el) => {
                  cardRefs.current[qp.id] = el;
                }}
                onToggle={() => setExpandedId(expandedId === qp.id ? null : qp.id)}
                onSave={(next) =>
                  saveQuickPrompts(
                    config.quickPrompts.map((x) => (x.id === qp.id ? next : x)),
                    `Saved “${next.label}”.`,
                  )
                }
                onDelete={
                  qp.builtIn
                    ? undefined
                    : () =>
                        saveQuickPrompts(
                          config.quickPrompts.filter((x) => x.id !== qp.id),
                          `Deleted “${qp.label}”.`,
                        )
                }
                onReset={
                  qp.builtIn
                    ? () =>
                        // Dropping a built-in id from the patch tells the server to restore its factory default.
                        saveQuickPrompts(
                          config.quickPrompts.filter((x) => x.id !== qp.id),
                          `Reset “${qp.label}” to default.`,
                        )
                    : undefined
                }
              />
            ))}
          </div>
          {qpMsg && <p className="qw-small qw-ok-note" style={{ marginTop: 6 }}>{qpMsg}</p>}
        </div>
      )}

      {config && (
        <div className="qw-settings-section">
          <h4>Free prompt &amp; local telemetry</h4>
          <div className="qw-settings-card">
            <div className="qw-settings-row">
              <div className="qw-settings-row-info">
                <span className="qw-settings-row-label">Free-text Prompt model class</span>
                <span className="qw-settings-row-desc">
                  Default class used by the Prompt box in the right-pane AI tab (can also be switched inline).
                </span>
              </div>
              <div className="qw-settings-row-control">
                <TierSelect
                  tier={config.promptTier}
                  config={config}
                  runner={defaultRunnerInfo}
                  disabled={saving}
                  ariaLabel="Free prompt model class"
                  onChange={(promptTier) => void updateAiConfig({ promptTier })}
                />
              </div>
            </div>
            <div className="qw-settings-row">
              <div className="qw-settings-row-info">
                <label className="qw-check qw-small" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={config.telemetryEnabled}
                    disabled={saving}
                    onChange={(e) => void updateAiConfig({ telemetryEnabled: e.target.checked })}
                  />
                  <span>
                    Enable local agent feedback &amp; usage log (<code>report_gap</code> tool + <code>~/.qwrite/usage.jsonl</code>; never stored in document repos)
                  </span>
                </label>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
