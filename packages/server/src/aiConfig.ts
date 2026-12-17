/**
 * Machine-level AI configuration, CLI runner discovery, Quick Prompts, and opt-in agent telemetry
 * (docs/AI_PLAN.md).
 *
 * Stored under `~/.qwrite/` (never inside a document repository):
 *  - `ai-config.json` — default agent, per-agent models, built-in & custom Quick Prompts, telemetry toggle
 *  - `usage.jsonl` — opt-in MCP tool usage summaries (when `telemetryEnabled` is true)
 *  - `agent-feedback.jsonl` — opt-in `report_gap` entries (when `telemetryEnabled` is true)
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import type {
  AiApiProviderConfig,
  AiApiRunnerId,
  AiCliRunnerId,
  AiConfig,
  AiCustomizableTierId,
  AiEffortLevel,
  AiModelOption,
  AiModelTierId,
  AiProfile,
  AiRunnerId,
  AiRunnerInfo,
  AiRunnerMode,
  AiRunnerTierMap,
  AiTierBinding,
  QuickPrompt,
  QuickPromptIcon,
} from '@qwrite/core';
import { detectAiClients, findOnPath } from './aiClients.js';
import { AI_API_RUNNER_IDS, AiKeyStore, isApiRunnerId, primaryEnvVarFor } from './aiKeys.js';
import { HttpError, Mutex } from './util.js';

export const AI_CLI_RUNNER_IDS: readonly AiCliRunnerId[] = ['claude-code', 'gemini-cli', 'codex', 'custom'];
export const AI_RUNNER_IDS: readonly AiRunnerId[] = [...AI_CLI_RUNNER_IDS, ...AI_API_RUNNER_IDS];
export const AI_TIER_IDS: readonly AiModelTierId[] = ['default', 'small', 'medium', 'large'];
export const AI_CUSTOMIZABLE_TIERS: readonly AiCustomizableTierId[] = ['small', 'medium', 'large'];
export const AI_EFFORT_LEVELS: readonly AiEffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const QUICK_PROMPT_ICONS: readonly QuickPromptIcon[] = ['sparkles', 'pen', 'file-plus', 'message', 'book', 'wand'];

export function isCliRunnerId(id: string): id is AiCliRunnerId {
  return (AI_CLI_RUNNER_IDS as readonly string[]).includes(id);
}

const BUILD_CONFIG_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'build-config.json');

/**
 * Resolve whether in-app AI runs use local headless CLIs (`cli`) or direct BYOK/local HTTP APIs (`api`).
 * Precedence: explicit option > `QWRITE_AI_MODE` env var > `build-config.json` (written at build time) > `cli`.
 */
export function resolveAiMode(explicit?: AiRunnerMode, env: NodeJS.ProcessEnv = process.env): AiRunnerMode {
  if (explicit === 'cli' || explicit === 'api') return explicit;
  const envVal = env.QWRITE_AI_MODE?.trim().toLowerCase();
  if (envVal === 'cli' || envVal === 'api') return envVal;
  try {
    if (fsSync.existsSync(BUILD_CONFIG_PATH)) {
      const parsed = JSON.parse(fsSync.readFileSync(BUILD_CONFIG_PATH, 'utf8')) as { aiMode?: unknown };
      if (parsed?.aiMode === 'cli' || parsed?.aiMode === 'api') return parsed.aiMode;
    }
  } catch {
    /* ignore malformed build-config.json */
  }
  return 'cli';
}

export interface RunnerDetectOptions {
  platform?: NodeJS.Platform;
  pathEnv?: string;
  home?: string;
  port?: number;
  mode?: AiRunnerMode;
  keys?: AiKeyStore;
  /** Result of a live reachability ping against the configured Ollama / local endpoint. */
  ollamaReachable?: boolean;
}

const CLAUDE_MODELS: AiModelOption[] = [
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
  { id: 'opus', label: 'Opus' },
];

const GEMINI_MODELS: AiModelOption[] = [
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite' },
];

const CODEX_MODELS: AiModelOption[] = [
  { id: 'gpt-5', label: 'GPT-5' },
  { id: 'gpt-5-mini', label: 'GPT-5 Mini' },
  { id: 'o3', label: 'o3' },
];

const ANTHROPIC_API_MODELS: AiModelOption[] = [
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
  { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5' },
  { id: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
];

const OPENAI_API_MODELS: AiModelOption[] = [
  { id: 'gpt-5', label: 'GPT-5' },
  { id: 'gpt-5-mini', label: 'GPT-5 Mini' },
  { id: 'o3', label: 'o3' },
  { id: 'gpt-4o', label: 'GPT-4o' },
  { id: 'gpt-4o-mini', label: 'GPT-4o Mini' },
];

const GEMINI_API_MODELS: AiModelOption[] = [
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite' },
];

const OPENROUTER_MODELS: AiModelOption[] = [
  { id: 'anthropic/claude-sonnet-4.6', label: 'Claude Sonnet 4.6' },
  { id: 'anthropic/claude-haiku-4.5', label: 'Claude Haiku 4.5' },
  { id: 'anthropic/claude-opus-4.6', label: 'Claude Opus 4.6' },
  { id: 'openai/gpt-5', label: 'GPT-5' },
  { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
];

const OLLAMA_MODELS: AiModelOption[] = [
  { id: 'qwen2.5:14b', label: 'Qwen 2.5 14B' },
  { id: 'llama3.2', label: 'Llama 3.2' },
  { id: 'qwen2.5:32b', label: 'Qwen 2.5 32B' },
  { id: 'mistral', label: 'Mistral' },
];

export const DEFAULT_API_BASE_URLS: Record<AiApiRunnerId, string> = {
  'anthropic-api': 'https://api.anthropic.com',
  'openai-api': 'https://api.openai.com/v1',
  'gemini-api': 'https://generativelanguage.googleapis.com',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://127.0.0.1:11434/v1',
};

/** Quick, bounded HTTP probe to check whether an OpenAI-compatible local server (e.g. Ollama) is listening. */
export async function probeLocalEndpoint(baseUrl?: string, timeoutMs = 600): Promise<boolean> {
  const base = (baseUrl?.trim() || DEFAULT_API_BASE_URLS.ollama).replace(/\/+$/, '');
  const url = base.endsWith('/models') ? base : `${base}/models`;
  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

function detectApiRunners(keys?: AiKeyStore, ollamaReachable = false): AiRunnerInfo[] {
  const keyInfo = (id: AiApiRunnerId) =>
    keys ? keys.resolve(id) : { key: null, source: 'none' as const, envVar: primaryEnvVarFor(id) };

  const make = (
    id: AiApiRunnerId,
    name: string,
    modelOptions: AiModelOption[],
    opts: {
      supportsEffort: boolean;
      requiresApiKey: boolean;
      supportsBaseUrl?: boolean;
      defaultModelHint: string;
      cheapModelHint: string;
    },
  ): AiRunnerInfo => {
    const k = keyInfo(id);
    const hasApiKey = !!k.key;
    return {
      id,
      name,
      kind: 'api',
      available: opts.requiresApiKey ? hasApiKey : ollamaReachable,
      mcpConnected: true,
      executable: null,
      models: modelOptions.map((m) => m.id),
      modelOptions,
      supportsEffort: opts.supportsEffort,
      requiresApiKey: opts.requiresApiKey,
      hasApiKey,
      ...(k.hint ? { apiKeyHint: k.hint } : {}),
      apiKeySource: k.source,
      envVar: primaryEnvVarFor(id),
      defaultBaseUrl: DEFAULT_API_BASE_URLS[id],
      supportsBaseUrl: opts.supportsBaseUrl ?? true,
      defaultModelHint: opts.defaultModelHint,
      cheapModelHint: opts.cheapModelHint,
    };
  };

  return [
    make('anthropic-api', 'Anthropic API', ANTHROPIC_API_MODELS, {
      supportsEffort: true,
      requiresApiKey: true,
      defaultModelHint: 'claude-sonnet-4-6',
      cheapModelHint: 'claude-haiku-4-5-20251001',
    }),
    make('openai-api', 'OpenAI API', OPENAI_API_MODELS, {
      supportsEffort: true,
      requiresApiKey: true,
      defaultModelHint: 'gpt-5',
      cheapModelHint: 'gpt-5-mini',
    }),
    make('gemini-api', 'Gemini API', GEMINI_API_MODELS, {
      supportsEffort: true,
      requiresApiKey: true,
      defaultModelHint: 'gemini-2.5-pro',
      cheapModelHint: 'gemini-2.5-flash',
    }),
    make('openrouter', 'OpenRouter', OPENROUTER_MODELS, {
      supportsEffort: true,
      requiresApiKey: true,
      defaultModelHint: 'anthropic/claude-sonnet-4.6',
      cheapModelHint: 'anthropic/claude-haiku-4.5',
    }),
    make('ollama', 'Ollama / Local', OLLAMA_MODELS, {
      supportsEffort: false,
      requiresApiKey: false,
      defaultModelHint: 'qwen2.5:14b',
      cheapModelHint: 'llama3.2',
    }),
  ];
}

export function detectAiRunners(opts: RunnerDetectOptions = {}): AiRunnerInfo[] {
  const mode = resolveAiMode(opts.mode);
  if (mode === 'api') {
    return detectApiRunners(opts.keys, opts.ollamaReachable === true);
  }
  const platform = opts.platform ?? process.platform;
  const claude = findOnPath('claude', platform, opts.pathEnv);
  const gemini = findOnPath('gemini', platform, opts.pathEnv);
  const codex = findOnPath('codex', platform, opts.pathEnv);
  const detected = detectAiClients({
    port: opts.port ?? 4777,
    home: opts.home,
    platform,
    pathEnv: opts.pathEnv,
  });
  const isConnected = (id: string) => !!detected.clients.find((c) => c.id === id)?.connected;
  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      kind: 'cli',
      available: !!claude,
      mcpConnected: isConnected('claude-code'),
      executable: claude,
      models: CLAUDE_MODELS.map((m) => m.id),
      modelOptions: CLAUDE_MODELS,
      supportsEffort: true,
      defaultModelHint: 'sonnet',
      cheapModelHint: 'haiku',
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      kind: 'cli',
      available: !!gemini,
      mcpConnected: isConnected('gemini-cli'),
      executable: gemini,
      models: GEMINI_MODELS.map((m) => m.id),
      modelOptions: GEMINI_MODELS,
      supportsEffort: false,
      defaultModelHint: 'gemini-2.5-pro',
      cheapModelHint: 'gemini-2.5-flash',
    },
    {
      id: 'codex',
      name: 'Codex CLI',
      kind: 'cli',
      available: !!codex,
      mcpConnected: isConnected('codex'),
      executable: codex,
      models: CODEX_MODELS.map((m) => m.id),
      modelOptions: CODEX_MODELS,
      supportsEffort: true,
      defaultModelHint: 'gpt-5',
      cheapModelHint: 'gpt-5-mini',
    },
    {
      id: 'custom',
      name: 'Custom CLI',
      kind: 'cli',
      available: true,
      mcpConnected: true,
      executable: null,
      models: [],
      modelOptions: [],
      supportsEffort: true,
    },
  ];
}

export function defaultRunnerTiers(): Partial<Record<AiRunnerId, AiRunnerTierMap>> {
  return {
    'claude-code': {
      small: { model: 'haiku' },
      medium: { model: 'sonnet' },
      large: { model: 'opus' },
    },
    'gemini-cli': {
      small: { model: 'gemini-2.5-flash' },
      medium: { model: 'gemini-2.5-pro' },
      large: { model: 'gemini-2.5-pro' },
    },
    codex: {
      small: { model: 'gpt-5-mini' },
      medium: { model: 'gpt-5' },
      large: { model: 'o3' },
    },
    custom: {
      small: {},
      medium: {},
      large: {},
    },
    'anthropic-api': {
      small: { model: 'claude-haiku-4-5-20251001' },
      medium: { model: 'claude-sonnet-4-6' },
      large: { model: 'claude-opus-4-6' },
    },
    'openai-api': {
      small: { model: 'gpt-5-mini' },
      medium: { model: 'gpt-5' },
      large: { model: 'o3' },
    },
    'gemini-api': {
      small: { model: 'gemini-2.5-flash' },
      medium: { model: 'gemini-2.5-pro' },
      large: { model: 'gemini-2.5-pro' },
    },
    openrouter: {
      small: { model: 'anthropic/claude-haiku-4.5' },
      medium: { model: 'anthropic/claude-sonnet-4.6' },
      large: { model: 'anthropic/claude-opus-4.6' },
    },
    ollama: {
      small: { model: 'llama3.2' },
      medium: { model: 'qwen2.5:14b' },
      large: { model: 'qwen2.5:32b' },
    },
  };
}

export function resolveTierBinding(
  runnerTiers: Partial<Record<AiRunnerId, AiRunnerTierMap>> | undefined,
  runner: AiRunnerId,
  tier: AiModelTierId | undefined,
): AiTierBinding {
  const t: AiModelTierId = tier && (AI_TIER_IDS as readonly string[]).includes(tier) ? tier : 'medium';
  if (t === 'default') return {};
  const map = runnerTiers?.[runner] ?? defaultRunnerTiers()[runner];
  return map?.[t] ? { ...map[t] } : {};
}

function modelsMapForTier(
  runnerTiers: Partial<Record<AiRunnerId, AiRunnerTierMap>>,
  tier: AiModelTierId,
): Partial<Record<AiRunnerId, string>> {
  const out: Partial<Record<AiRunnerId, string>> = {};
  if (tier === 'default') return out;
  for (const rId of AI_RUNNER_IDS) {
    const m = runnerTiers[rId]?.[tier]?.model?.trim();
    if (m) out[rId] = m;
  }
  return out;
}

export function defaultQuickPrompts(runnerTiers = defaultRunnerTiers()): QuickPrompt[] {
  return [
    {
      id: 'copyedit',
      label: 'Copyedit',
      description: 'Fix spelling, grammar, punctuation, typos, and house mechanics without changing voice or arguments.',
      icon: 'sparkles',
      builtIn: true,
      usesScope: true,
      tier: 'small',
      models: modelsMapForTier(runnerTiers, 'small'),
      shortcut: 'Ctrl+Alt+E',
      autoRun: false,
      autoIdleSec: 45,
      prompt: [
        'Copyedit the open QWrite document {{doc}} using the QWrite MCP tools.',
        '{{purpose}}',
        '{{scope}}',
        'Steps:',
        '1. Call `get_memory` and follow all `mechanics`, `terminology`, and `dislike` rules (precedence: project > template > user).',
        '2. Read the document history digest in `get_document` and NEVER re-propose edits that were previously rejected.',
        '3. Fix ONLY spelling, grammar, punctuation, typos, inconsistent terminology, and mechanical house-style issues. Do NOT rewrite arguments, tone, structure, citations, YAML front matter, or code chunks.',
        '4. Make minimal, targeted `propose_edit` calls — one logical fix per call.',
        '5. If there are no mechanical issues to fix, make no edits and say so briefly.',
        '6. Finish with a concise 1–3 sentence summary of what you fixed (or that no changes were needed).',
      ].join('\n'),
    },
    {
      id: 'rewrite',
      label: 'Rewrite',
      description: 'Turn rough notes, bullet points, or draft prose into clear, polished writing in your voice.',
      icon: 'pen',
      builtIn: true,
      usesScope: true,
      tier: 'medium',
      models: modelsMapForTier(runnerTiers, 'medium'),
      shortcut: 'Ctrl+Alt+R',
      prompt: [
        'Rewrite and polish the rough notes or draft text in the open QWrite document {{doc}} using the QWrite MCP tools.',
        '{{purpose}}',
        '{{scope}}',
        'Steps:',
        '1. Call `get_document` and `get_memory` (and `read_linked_file` if context material is relevant). Follow the author\'s voice, structure, and venue style rules (precedence: project > template > user).',
        '2. Respect the document history digest and NEVER re-propose edits the author previously rejected.',
        '3. Convert rough notes, fragments, or wordy sentences into cohesive, clear prose while preserving every factual claim, number, citation ([@key]), cross-reference, and code chunk.',
        '4. Apply edits via `propose_edit` with clear one-sentence rationales. Never fabricate citations or data.',
        '5. Finish with a concise summary of what you rewrote.',
      ].join('\n'),
    },
    {
      id: 'first-draft',
      label: 'First draft',
      description: 'Draft a document or section from scratch using its Purpose, outline, context, and writing memory.',
      icon: 'file-plus',
      builtIn: true,
      usesScope: true,
      tier: 'large',
      models: modelsMapForTier(runnerTiers, 'large'),
      shortcut: '',
      prompt: [
        'Draft new prose for the open QWrite document {{doc}} using the QWrite MCP tools.',
        '{{purpose}}',
        '{{scope}}',
        'Steps:',
        '1. Call `get_document` and `get_memory` to understand the document\'s Purpose, outline, existing content, and style rules (precedence: project > template > user).',
        '2. If context (code, data, notes) is listed, inspect relevant local files via `read_linked_file`, and check existing citations with `list_references` (or `search_library`). Never fabricate citations or results.',
        '3. Draft clear, well-structured prose tailored to the Purpose and audience. Where specific facts, figures, or citations are still missing, insert brief `[TODO: ...]` markers or leave a note via `add_comment` rather than inventing details.',
        '4. Apply the draft via `propose_edit` (preserving YAML front matter, headings, and existing code chunks) and run `check_render` before finishing.',
        '5. Finish with a concise summary of what you drafted and any gaps/TODOs left for the author.',
      ].join('\n'),
    },
    {
      id: 'comments',
      label: 'Address comments',
      description: 'Address open comment threads addressed to @ai with targeted edits and brief replies.',
      icon: 'message',
      builtIn: true,
      usesScope: false,
      tier: 'medium',
      models: modelsMapForTier(runnerTiers, 'medium'),
      shortcut: '',
      prompt: [
        'Handle the open comments addressed to @ai in the current QWrite document {{doc}} using the QWrite MCP tools.',
        '{{purpose}}',
        'Steps:',
        '1. Call `list_comments` with `to: "ai"`, plus `get_document` and `get_memory`.',
        '2. Skip threads whose last reply is already from an AI with no human follow-up.',
        '3. For each actionable thread, make the requested minimal edit via `propose_edit` (citing the comment id in the rationale) and reply briefly via `reply_comment`. If a comment asks a question or is ambiguous, answer or ask back in `reply_comment` without guessing.',
        '4. Respect the history digest and do NOT re-propose previously rejected edits.',
        '5. Do NOT resolve threads (the human resolves them). Run `check_render` if you edited the text.',
        '6. Finish with a concise summary of which threads you handled.',
      ].join('\n'),
    },
    {
      id: 'update-memory',
      label: 'Update writing memory',
      description: 'Review edit and rejection history to propose durable updates to writing memory.',
      icon: 'book',
      builtIn: true,
      usesScope: false,
      tier: 'medium',
      models: modelsMapForTier(runnerTiers, 'medium'),
      shortcut: '',
      prompt: [
        'Review the accumulated edit and review history of the open QWrite document {{doc}} to propose updates to writing memory.',
        '{{purpose}}',
        'Steps:',
        '1. Call `get_memory` with `all: true` so you see all existing memories and avoid duplicates.',
        '2. Call `get_history` with `surviving_only: false` and `limit: 100` to inspect rejected edits (with rationales and reject reasons), accepted edits, hand rewrites, and resolved comment threads.',
        '3. Look ONLY for clear, recurring patterns or explicit standing preferences (e.g. a preference rejected/rewritten more than once or stated explicitly). Ignore one-off text choices.',
        '4. For each lasting rule, call `propose_memory_update` with a specific, checkable rule (and short quoted example for voice), the right scope (`user`, `template`, or `project`), `evidence`, and a one-sentence `rationale`. Reuse an existing `name` to refine an existing memory.',
        '5. If there are no clear durable patterns worth adding, propose nothing and say so briefly.',
        '6. Finish with a concise summary of what you proposed (noting the author will review them in File > Writing memory…).',
      ].join('\n'),
    },
  ];
}

function defaultRunner(runners: AiRunnerInfo[]): AiRunnerInfo {
  const apiPreferred = runners.find((r) => r.kind === 'api' && r.hasApiKey);
  if (apiPreferred) return apiPreferred;
  return runners.find((r) => r.id !== 'custom' && r.available && r.mcpConnected) ?? runners.find((r) => r.id !== 'custom' && r.available) ?? runners[0];
}

function defaultPromptModels(): Partial<Record<AiRunnerId, string>> {
  return {
    'claude-code': 'sonnet',
    'gemini-cli': 'gemini-2.5-pro',
    codex: 'gpt-5',
    'anthropic-api': 'claude-sonnet-4-6',
    'openai-api': 'gpt-5',
    'gemini-api': 'gemini-2.5-pro',
    openrouter: 'anthropic/claude-sonnet-4.6',
    ollama: 'qwen2.5:14b',
  };
}

function syncDerived(
  cfg: Omit<AiConfig, 'autoCopyedit' | 'autoCopyeditIdleSec' | 'profiles' | 'promptModels'> & {
    promptModels?: Partial<Record<AiRunnerId, string>>;
  },
): AiConfig {
  const r = cfg.defaultRunner;
  const promptModels = modelsMapForTier(cfg.runnerTiers, cfg.promptTier);
  const quickPrompts = cfg.quickPrompts.map((q) => ({
    ...q,
    models: modelsMapForTier(cfg.runnerTiers, q.tier),
  }));
  const qp = (id: string) => quickPrompts.find((q) => q.id === id);
  const copyedit = qp('copyedit');
  const comments = qp('comments');
  const mem = qp('update-memory');
  const makeProfile = (tier: AiModelTierId | undefined): AiProfile => {
    const t = tier ?? 'medium';
    const b = resolveTierBinding(cfg.runnerTiers, r, t);
    return {
      runner: r,
      tier: t,
      ...(b.model ? { model: b.model } : {}),
      ...(b.effort ? { effort: b.effort } : {}),
      ...(b.extraArgs ? { extraArgs: b.extraArgs } : {}),
      ...(r === 'custom' && cfg.customCommand ? { customCommand: cfg.customCommand } : {}),
    };
  };
  return {
    ...cfg,
    promptModels,
    quickPrompts,
    autoCopyedit: !!copyedit?.autoRun,
    autoCopyeditIdleSec: copyedit?.autoIdleSec ?? 45,
    profiles: {
      assistant: makeProfile(cfg.promptTier),
      copyedit: makeProfile(copyedit?.tier),
      comments: makeProfile(comments?.tier),
      consolidation: makeProfile(mem?.tier),
    },
  };
}

export function defaultAiConfig(opts: RunnerDetectOptions = {}): AiConfig {
  const runners = detectAiRunners(opts);
  const primary = defaultRunner(runners);
  const runnerTiers = defaultRunnerTiers();
  return syncDerived({
    defaultRunner: primary.id,
    runnerTiers,
    promptTier: 'medium',
    telemetryEnabled: false,
    quickPrompts: defaultQuickPrompts(runnerTiers),
  });
}

function cleanModel(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, '').trim().slice(0, 100);
  return s || undefined;
}

function cleanCustomCommand(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, '').trim().slice(0, 500);
  return s || undefined;
}

function cleanShortcut(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, '').trim().slice(0, 40);
  return s || undefined;
}

function cleanEffort(v: unknown): AiEffortLevel | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  return (AI_EFFORT_LEVELS as readonly string[]).includes(s) ? (s as AiEffortLevel) : undefined;
}

function cleanExtraArgs(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300);
  return s || undefined;
}

function cleanBaseUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, '').trim().replace(/\/+$/, '').slice(0, 300);
  if (!s) return undefined;
  if (!/^https?:\/\/[^\s]+$/i.test(s)) return undefined;
  return s;
}

function cleanApiProviders(
  raw: unknown,
  fallback?: Partial<Record<AiApiRunnerId, AiApiProviderConfig>>,
): Partial<Record<AiApiRunnerId, AiApiProviderConfig>> | undefined {
  const out: Partial<Record<AiApiRunnerId, AiApiProviderConfig>> = {};
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
  for (const id of AI_API_RUNNER_IDS) {
    const fb = fallback?.[id];
    const entry = src && id in src ? src[id] : undefined;
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const o = entry as Record<string, unknown>;
      const baseUrl = 'baseUrl' in o ? cleanBaseUrl(o.baseUrl) : fb?.baseUrl;
      if (baseUrl) out[id] = { baseUrl };
    } else if (!src || !(id in src)) {
      if (fb?.baseUrl) out[id] = { baseUrl: fb.baseUrl };
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function cleanTierId(v: unknown): AiModelTierId | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  return (AI_TIER_IDS as readonly string[]).includes(s) ? (s as AiModelTierId) : undefined;
}

function cleanTierBinding(raw: unknown, fallback?: AiTierBinding): AiTierBinding {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback ? { ...fallback } : {};
  const o = raw as Record<string, unknown>;
  const model = 'model' in o ? cleanModel(o.model) : fallback?.model;
  const effort = 'effort' in o ? cleanEffort(o.effort) : fallback?.effort;
  const extraArgs = 'extraArgs' in o ? cleanExtraArgs(o.extraArgs) : fallback?.extraArgs;
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(extraArgs ? { extraArgs } : {}),
  };
}

function cleanRunnerTiers(
  raw: unknown,
  fallback: Partial<Record<AiRunnerId, AiRunnerTierMap>>,
): Partial<Record<AiRunnerId, AiRunnerTierMap>> {
  const base = defaultRunnerTiers();
  const out: Partial<Record<AiRunnerId, AiRunnerTierMap>> = {};
  for (const rId of AI_RUNNER_IDS) {
    const fbMap = fallback[rId] ?? base[rId] ?? { small: {}, medium: {}, large: {} };
    const rObj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)[rId] : undefined;
    const mapObj = rObj && typeof rObj === 'object' && !Array.isArray(rObj) ? (rObj as Record<string, unknown>) : undefined;
    out[rId] = {
      small: cleanTierBinding(mapObj?.small, fbMap.small),
      medium: cleanTierBinding(mapObj?.medium, fbMap.medium),
      large: cleanTierBinding(mapObj?.large, fbMap.large),
    };
  }
  return out;
}

function inferTierFromModels(models: Partial<Record<AiRunnerId, string>>, fallback: AiModelTierId = 'medium'): AiModelTierId {
  const vals = Object.values(models)
    .map((v) => (v ?? '').toLowerCase())
    .filter(Boolean);
  if (!vals.length) return fallback;
  if (vals.some((v) => v.includes('haiku') || v.includes('flash') || v.includes('mini'))) return 'small';
  if (vals.some((v) => v.includes('opus') || v === 'o3' || v.includes('pro-max'))) return 'large';
  return fallback;
}

function cleanModelsMap(raw: unknown, fallback: Partial<Record<AiRunnerId, string>>): Partial<Record<AiRunnerId, string>> {
  const out: Partial<Record<AiRunnerId, string>> = { ...fallback };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const id of AI_RUNNER_IDS) {
    if (id in (raw as Record<string, unknown>)) {
      const m = cleanModel((raw as Record<string, unknown>)[id]);
      if (m) out[id] = m;
      else delete out[id];
    }
  }
  return out;
}

function cleanSlug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || `prompt-${randomBytes(3).toString('hex')}`
  );
}

function normalizeQuickPrompt(raw: unknown, builtInFallback?: QuickPrompt): QuickPrompt | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return builtInFallback ? { ...builtInFallback, models: { ...builtInFallback.models } } : null;
  const o = raw as Record<string, unknown>;
  const id = builtInFallback ? builtInFallback.id : typeof o.id === 'string' && o.id.trim() ? cleanSlug(o.id) : cleanSlug(String(o.label ?? ''));
  let label = typeof o.label === 'string' && o.label.trim() ? o.label.trim().slice(0, 60) : (builtInFallback?.label ?? 'Custom action');
  // Migrate untouched legacy built-in label "Respond to @ai comments" -> "Address comments".
  if (id === 'comments' && label === 'Respond to @ai comments') label = 'Address comments';
  const description = typeof o.description === 'string' ? o.description.trim().slice(0, 240) : (builtInFallback?.description ?? '');
  const icon =
    typeof o.icon === 'string' && (QUICK_PROMPT_ICONS as readonly string[]).includes(o.icon)
      ? (o.icon as QuickPromptIcon)
      : (builtInFallback?.icon ?? 'wand');
  const usesScope = typeof o.usesScope === 'boolean' ? o.usesScope : (builtInFallback?.usesScope ?? true);
  const rawAuthor = typeof o.author === 'string' && o.author.trim() ? o.author.trim().slice(0, 60) : builtInFallback?.author;
  // Migrate legacy built-in Copyedit configs so edits are credited to the active AI agent (e.g. Gemini, Claude).
  const author = id === 'copyedit' && rawAuthor === 'Copyeditor' ? undefined : rawAuthor;
  const models = cleanModelsMap(o.models, builtInFallback?.models ?? defaultPromptModels());
  const tier = cleanTierId(o.tier) ?? inferTierFromModels(models, builtInFallback?.tier ?? 'medium');
  let prompt = typeof o.prompt === 'string' && o.prompt.trim() ? o.prompt.slice(0, 12000) : (builtInFallback?.prompt ?? '');
  if (id === 'copyedit' && prompt.includes('and pass `author: "Copyeditor"` on every `propose_edit` call')) {
    prompt = prompt.replace(/\s*—\s*and pass `author: "Copyeditor"` on every `propose_edit` call/g, '');
  }
  if (!prompt.trim() && !builtInFallback) return null;
  const shortcut = 'shortcut' in o ? cleanShortcut(o.shortcut) : builtInFallback?.shortcut;
  const autoRun = typeof o.autoRun === 'boolean' ? o.autoRun : builtInFallback?.autoRun;
  const autoIdleSec =
    typeof o.autoIdleSec === 'number' && Number.isFinite(o.autoIdleSec)
      ? Math.max(10, Math.min(600, Math.round(o.autoIdleSec)))
      : builtInFallback?.autoIdleSec;
  return {
    id,
    label,
    description,
    icon,
    ...(builtInFallback ? { builtIn: true } : {}),
    usesScope,
    ...(author ? { author } : {}),
    tier,
    models,
    prompt,
    ...(shortcut ? { shortcut } : {}),
    ...(autoRun !== undefined ? { autoRun } : {}),
    ...(autoIdleSec !== undefined ? { autoIdleSec } : {}),
  };
}

function normalizeQuickPrompts(raw: unknown): QuickPrompt[] {
  const defaults = defaultQuickPrompts();
  const byBuiltIn = new Map(defaults.map((q) => [q.id, q]));
  if (!Array.isArray(raw)) return defaults;

  const seen = new Set<string>();
  const out: QuickPrompt[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof (item as any).id === 'string' ? (item as any).id : '';
    const builtIn = byBuiltIn.get(rawId);
    const cleaned = normalizeQuickPrompt(item, builtIn);
    if (!cleaned || seen.has(cleaned.id)) continue;
    seen.add(cleaned.id);
    out.push(cleaned);
  }
  // Ensure every built-in prompt exists (e.g. newly added Rewrite / First draft on upgrade).
  for (const d of defaults) {
    if (!seen.has(d.id)) {
      // Insert built-ins in their natural default position.
      const idx = defaults.indexOf(d);
      out.splice(Math.min(idx, out.length), 0, { ...d, models: { ...d.models } });
      seen.add(d.id);
    }
  }
  return out;
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}

export interface UsageLogRecord {
  timestamp: string;
  tool: string;
  author: string;
  document: string | null;
  argsSummary: Record<string, string | number | boolean>;
  resultChars: number;
  isError: boolean;
  durationMs: number;
}

export interface AgentFeedbackRecord {
  timestamp: string;
  author: string;
  document: string | null;
  task: string;
  missing: string;
  what_i_did_instead: string;
  would_have_helped: string;
}

export class AiConfigService {
  private lock = new Mutex();
  private cache: AiConfig | null = null;
  readonly mode: AiRunnerMode;
  readonly keys: AiKeyStore;
  private readonly effectiveDetectOpts: RunnerDetectOptions;

  constructor(
    readonly qwriteDir: string,
    private readonly onChange: () => void = () => {},
    private readonly detectOpts: RunnerDetectOptions = {},
  ) {
    this.mode = resolveAiMode(detectOpts.mode);
    this.keys = detectOpts.keys ?? new AiKeyStore(qwriteDir);
    this.effectiveDetectOpts = { ...detectOpts, mode: this.mode, keys: this.keys };
  }

  get configFile(): string {
    return path.join(this.qwriteDir, 'ai-config.json');
  }

  get usageLogPath(): string {
    return path.join(this.qwriteDir, 'usage.jsonl');
  }

  get feedbackLogPath(): string {
    return path.join(this.qwriteDir, 'agent-feedback.jsonl');
  }

  private ollamaProbe: { url: string; ok: boolean; at: number } | null = null;

  runners(): AiRunnerInfo[] {
    const ollamaReachable = this.ollamaProbe?.ok === true;
    return detectAiRunners({ ...this.effectiveDetectOpts, ollamaReachable });
  }

  /** Like `runners()`, but pings the local Ollama endpoint in API mode so its availability is live. */
  async runnersAsync(fresh = false): Promise<AiRunnerInfo[]> {
    if (this.mode !== 'api') return this.runners();
    const url = this.get().apiProviders?.ollama?.baseUrl?.trim() || DEFAULT_API_BASE_URLS.ollama;
    const now = Date.now();
    if (fresh || !this.ollamaProbe || this.ollamaProbe.url !== url || now - this.ollamaProbe.at > 5_000) {
      const ok = await probeLocalEndpoint(url);
      this.ollamaProbe = { url, ok, at: Date.now() };
    }
    return detectAiRunners({ ...this.effectiveDetectOpts, ollamaReachable: this.ollamaProbe.ok });
  }

  isAllowedRunner(id: string): id is AiRunnerId {
    return this.mode === 'api' ? isApiRunnerId(id) : isCliRunnerId(id);
  }

  private readSync(): AiConfig {
    const def = defaultAiConfig(this.effectiveDetectOpts);
    if (!fsSync.existsSync(this.configFile)) return def;
    try {
      const parsed = JSON.parse(fsSync.readFileSync(this.configFile, 'utf8')) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') return def;

      const legacyProfiles = (parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {}) as Record<string, any>;
      const runnerCand =
        typeof parsed.defaultRunner === 'string'
          ? parsed.defaultRunner
          : typeof legacyProfiles.assistant?.runner === 'string'
            ? legacyProfiles.assistant.runner
            : def.defaultRunner;
      const defaultRunnerId: AiRunnerId = this.isAllowedRunner(runnerCand) ? runnerCand : def.defaultRunner;

      const runnerTiers = cleanRunnerTiers(parsed.runnerTiers, def.runnerTiers);
      const apiProviders = cleanApiProviders(parsed.apiProviders);
      const legacyPromptModels = cleanModelsMap(parsed.promptModels, {});
      const promptTier =
        cleanTierId(parsed.promptTier) ??
        (Object.keys(legacyPromptModels).length ? inferTierFromModels(legacyPromptModels, 'medium') : def.promptTier);

      const customCommand =
        cleanCustomCommand(parsed.customCommand) ??
        cleanCustomCommand(legacyProfiles.assistant?.customCommand) ??
        cleanCustomCommand(legacyProfiles.copyedit?.customCommand);

      const quickPrompts = normalizeQuickPrompts(parsed.quickPrompts);

      // Migrate legacy top-level autoCopyedit / profiles into quickPrompts when quickPrompts was absent.
      if (!Array.isArray(parsed.quickPrompts)) {
        const ce = quickPrompts.find((q) => q.id === 'copyedit');
        if (ce) {
          if (typeof parsed.autoCopyedit === 'boolean') ce.autoRun = parsed.autoCopyedit;
          if (typeof parsed.autoCopyeditIdleSec === 'number' && Number.isFinite(parsed.autoCopyeditIdleSec)) {
            ce.autoIdleSec = Math.max(10, Math.min(600, Math.round(parsed.autoCopyeditIdleSec)));
          }
          if (typeof legacyProfiles.copyedit?.model === 'string') {
            const rId = (AI_RUNNER_IDS as readonly string[]).includes(legacyProfiles.copyedit.runner)
              ? (legacyProfiles.copyedit.runner as AiRunnerId)
              : defaultRunnerId;
            const m = cleanModel(legacyProfiles.copyedit.model);
            if (m && runnerTiers[rId]) runnerTiers[rId]!.small = { ...runnerTiers[rId]!.small, model: m };
          }
        }
      }

      return syncDerived({
        defaultRunner: defaultRunnerId,
        runnerTiers,
        ...(apiProviders ? { apiProviders } : {}),
        promptTier,
        ...(customCommand ? { customCommand } : {}),
        telemetryEnabled: typeof parsed.telemetryEnabled === 'boolean' ? parsed.telemetryEnabled : def.telemetryEnabled,
        quickPrompts,
      });
    } catch {
      return def;
    }
  }

  get(): AiConfig {
    if (!this.cache) this.cache = this.readSync();
    return this.cache;
  }

  patch(raw: unknown): Promise<AiConfig> {
    return this.lock.run(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'invalid AI config patch');
      const o = raw as Record<string, unknown>;
      const cur = this.get();

      let nextRunner: AiRunnerId = cur.defaultRunner;
      if (typeof o.defaultRunner === 'string' && this.isAllowedRunner(o.defaultRunner)) {
        nextRunner = o.defaultRunner;
      } else if (o.profiles && typeof o.profiles === 'object' && typeof (o.profiles as any).assistant?.runner === 'string') {
        const r = (o.profiles as any).assistant.runner;
        if (this.isAllowedRunner(r)) nextRunner = r;
      }

      const nextRunnerTiers = 'runnerTiers' in o ? cleanRunnerTiers(o.runnerTiers, cur.runnerTiers) : cleanRunnerTiers(cur.runnerTiers, cur.runnerTiers);
      const nextApiProviders = 'apiProviders' in o ? cleanApiProviders(o.apiProviders, cur.apiProviders) : cur.apiProviders;
      let nextPromptTier: AiModelTierId = 'promptTier' in o ? (cleanTierId(o.promptTier) ?? cur.promptTier) : cur.promptTier;
      let nextCustomCommand = 'customCommand' in o ? cleanCustomCommand(o.customCommand) : cur.customCommand;
      let nextQuickPrompts = 'quickPrompts' in o ? normalizeQuickPrompts(o.quickPrompts) : cur.quickPrompts.map((q) => ({ ...q, models: { ...q.models } }));

      // Support legacy patch shapes (`promptModels`, `autoCopyedit`, `autoCopyeditIdleSec`, `profiles`) cleanly.
      if ('promptModels' in o && !('promptTier' in o)) {
        const pm = cleanModelsMap(o.promptModels, {});
        nextPromptTier = Object.keys(pm).length ? inferTierFromModels(pm, nextPromptTier) : 'default';
      }
      if (typeof o.autoCopyedit === 'boolean') {
        const ce = nextQuickPrompts.find((q) => q.id === 'copyedit');
        if (ce) ce.autoRun = o.autoCopyedit;
      }
      if (typeof o.autoCopyeditIdleSec === 'number' && Number.isFinite(o.autoCopyeditIdleSec)) {
        const ce = nextQuickPrompts.find((q) => q.id === 'copyedit');
        if (ce) ce.autoIdleSec = Math.max(10, Math.min(600, Math.round(o.autoCopyeditIdleSec)));
      }
      if (o.profiles && typeof o.profiles === 'object') {
        const p = o.profiles as Record<string, any>;
        const applyLegacy = (pKey: string, tierKey: AiCustomizableTierId) => {
          if (!p[pKey] || typeof p[pKey] !== 'object') return;
          const rId: AiRunnerId = (AI_RUNNER_IDS as readonly string[]).includes(p[pKey].runner) ? (p[pKey].runner as AiRunnerId) : nextRunner;
          if (typeof p[pKey].customCommand === 'string') nextCustomCommand = cleanCustomCommand(p[pKey].customCommand);
          if ('model' in p[pKey] && nextRunnerTiers[rId]) {
            const m = cleanModel(p[pKey].model);
            nextRunnerTiers[rId]![tierKey] = { ...nextRunnerTiers[rId]![tierKey], ...(m ? { model: m } : { model: undefined }) };
          }
        };
        applyLegacy('assistant', 'medium');
        applyLegacy('copyedit', 'small');
        applyLegacy('comments', 'medium');
        applyLegacy('consolidation', 'medium');
      }

      const next = syncDerived({
        defaultRunner: nextRunner,
        runnerTiers: nextRunnerTiers,
        ...(nextApiProviders ? { apiProviders: nextApiProviders } : {}),
        promptTier: nextPromptTier,
        ...(nextCustomCommand ? { customCommand: nextCustomCommand } : {}),
        telemetryEnabled: typeof o.telemetryEnabled === 'boolean' ? o.telemetryEnabled : cur.telemetryEnabled,
        quickPrompts: nextQuickPrompts,
      });

      await writeJsonAtomic(this.configFile, next);
      this.cache = next;
      this.onChange();
      return next;
    });
  }

  async setApiKey(runner: AiApiRunnerId, rawKey: string | null | undefined): Promise<void> {
    await this.keys.setKey(runner, rawKey);
    this.onChange();
  }

  async logUsage(rec: Omit<UsageLogRecord, 'timestamp'>): Promise<void> {
    if (!this.get().telemetryEnabled) return;
    try {
      await fs.mkdir(this.qwriteDir, { recursive: true });
      const line: UsageLogRecord = { timestamp: new Date().toISOString(), ...rec };
      await fs.appendFile(this.usageLogPath, JSON.stringify(line) + '\n', 'utf8');
    } catch {
      /* telemetry is best-effort */
    }
  }

  async logFeedback(rec: Omit<AgentFeedbackRecord, 'timestamp'>): Promise<AgentFeedbackRecord> {
    await fs.mkdir(this.qwriteDir, { recursive: true });
    const full: AgentFeedbackRecord = { timestamp: new Date().toISOString(), ...rec };
    await fs.appendFile(this.feedbackLogPath, JSON.stringify(full) + '\n', 'utf8');
    return full;
  }
}

/** Produce a compact, privacy-aware summary of MCP tool arguments for usage logging (lengths & scalar flags, no full prose). */
export function summarizeToolArgs(args: unknown): Record<string, string | number | boolean> {
  if (!args || typeof args !== 'object') return {};
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (typeof v === 'boolean' || typeof v === 'number') out[k] = v;
    else if (typeof v === 'string') out[k] = v.length <= 40 ? v : `<${v.length} chars>`;
    else if (Array.isArray(v)) out[k] = `<array:${v.length}>`;
    else if (v && typeof v === 'object') out[k] = '<object>';
  }
  return out;
}
