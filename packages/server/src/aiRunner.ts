/**
 * Headless local CLI runner for in-app AI Quick Prompts & free-text prompts (docs/AI_PLAN.md).
 *
 * Spawns the user's installed local agent CLI (`claude`, `gemini`, `codex`, or a custom command)
 * against QWrite's running MCP server — no API keys required. Prompts are passed over stdin so
 * multiline text, quotes, and Windows `.cmd` shims work safely without shell-escaping hazards.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  splitBlocks,
  type AiApiRunnerId,
  type AiConnectionCheck,
  type AiEffortLevel,
  type AiModelTierId,
  type AiProfile,
  type AiRunRequest,
  type AiRunStatus,
  type AiRunnerId,
  type AiScope,
  type AiTaskKind,
  type QuickPrompt,
} from '@qwrite/core';
import { resolveTierBinding, type AiConfigService } from './aiConfig.js';
import { isApiRunnerId } from './aiKeys.js';
import { runApiAgent, testApiConnection } from './aiApiRunner.js';
import type { DocService } from './doc.js';
import { getDocumentWatermark, markConsolidated, markCopyedited } from './consolidation.js';
import { contextLabel } from '@qwrite/core';
import { documentBackground, type AppContext } from './mcp.js';
import { HttpError } from './util.js';

const RUN_TIMEOUT_MS = 5 * 60_000;
const CHECK_TIMEOUT_MS = 35_000;
const MAX_OUTPUT_CHARS = 8_000;

export interface RunnerInvocation {
  command: string;
  args: string[];
  stdin?: string;
  shell?: boolean;
}

/** Split a custom command string into tokens, respecting single/double quotes. */
function splitCommandLine(cmd: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Build the command + args + stdin for a local CLI runner. */
export function buildRunnerInvocation(
  profile: AiProfile,
  executable: string | null,
  prompt: string,
  platform: NodeJS.Platform = process.platform,
): RunnerInvocation {
  const model = profile.model?.trim() || undefined;
  const effort = profile.effort;
  const extraTokens = profile.extraArgs?.trim() ? splitCommandLine(profile.extraArgs.trim()) : [];
  const isWinCmd = (exe: string) => platform === 'win32' && /\.(cmd|bat)$/i.test(exe);

  if (profile.runner === 'custom') {
    const raw = profile.customCommand?.trim();
    if (!raw) throw new HttpError(400, 'Configure a custom CLI command in Settings > AI Agents first.');
    const usesPlaceholder = raw.includes('{prompt}');
    const tokens = splitCommandLine(raw)
      .map((t) => {
        let s = t;
        s = s.replace(/\{model\}/g, model ?? '');
        s = s.replace(/\{effort\}/g, effort ?? '');
        if (usesPlaceholder) s = s.replace(/\{prompt\}/g, prompt);
        return s;
      })
      .filter((t, i) => i === 0 || t !== '');
    if (!tokens.length) throw new HttpError(400, 'Custom CLI command is empty.');
    return {
      command: tokens[0],
      args: [...tokens.slice(1), ...extraTokens],
      stdin: usesPlaceholder ? undefined : prompt,
      shell: isWinCmd(tokens[0]),
    };
  }

  if (!executable) {
    throw new HttpError(400, `CLI runner "${profile.runner}" was not found on PATH. Install it or choose another agent in Settings > AI Agents.`);
  }

  if (profile.runner === 'claude-code') {
    const args = ['-p', '--allowedTools', 'mcp__qwrite__*'];
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (extraTokens.length) args.push(...extraTokens);
    return { command: executable, args, stdin: prompt, shell: isWinCmd(executable) };
  }

  if (profile.runner === 'gemini-cli') {
    const args = ['-p', ''];
    if (model) args.push('-m', model);
    if (extraTokens.length) args.push(...extraTokens);
    return { command: executable, args, stdin: prompt, shell: isWinCmd(executable) };
  }

  if (profile.runner === 'codex') {
    const args = ['exec', '-'];
    if (model) args.push('-m', model);
    if (effort) {
      const codexEffort = effort === 'xhigh' || effort === 'max' ? 'high' : effort;
      args.push('-c', `model_reasoning_effort="${codexEffort}"`);
    }
    if (extraTokens.length) args.push(...extraTokens);
    return { command: executable, args, stdin: prompt, shell: isWinCmd(executable) };
  }

  throw new HttpError(400, `Unsupported AI runner: ${String(profile.runner)}`);
}

export interface PromptContext {
  docName: string;
  docPath?: string;
  scope?: AiScope;
  section?: string;
  selectionText?: string;
  userPrompt?: string;
  changedBlocks?: string[];
  purpose?: string;
  about?: string;
  links?: string[];
  /** True when generating a prompt to copy & paste into an external AI app. */
  forClipboard?: boolean;
}

function buildScopeText(ctx: PromptContext): string {
  if (ctx.changedBlocks?.length) {
    return `Focus ONLY on these recently modified excerpts (do not touch other parts of the document):\n\n${ctx.changedBlocks
      .map((b, i) => `--- Excerpt ${i + 1} ---\n${b}`)
      .join('\n\n')}`;
  }
  if (ctx.scope === 'selection') {
    return ctx.selectionText
      ? `Focus ONLY on this selected text (call \`get_selection\` / \`get_document\` as needed for surrounding context):\n> ${ctx.selectionText.replace(/\n/g, '\n> ')}`
      : 'Call `get_selection` first and focus ONLY on the selected text.';
  }
  if (ctx.scope === 'section' && ctx.section) {
    return `Call \`get_document\` with section ${JSON.stringify(ctx.section)} and focus ONLY on the section ${JSON.stringify(ctx.section)}.`;
  }
  return 'Call `get_document` and work across the whole document.';
}

function buildPurposeBlock(ctx: PromptContext): string {
  const purpose = (ctx.purpose ?? ctx.about ?? '').trim();
  const lines: string[] = [];
  if (purpose) lines.push(`Document purpose: ${purpose}`);
  if (ctx.links?.length) lines.push(`Context (read local files via \`read_linked_file\`): ${ctx.links.join('; ')}`);
  return lines.join('\n');
}

/** Render a QuickPrompt template with live document/scope/purpose placeholders. */
export function renderQuickPrompt(qp: QuickPrompt, ctx: PromptContext): string {
  const docRef = ctx.forClipboard && ctx.docPath ? `${ctx.docName} (${ctx.docPath})` : ctx.docName;
  const purposeBlock = buildPurposeBlock(ctx);
  const scopeBlock = qp.usesScope ? buildScopeText(ctx) : '';
  const hasScopePlaceholder = qp.prompt.includes('{{scope}}');
  const hasPurposePlaceholder = qp.prompt.includes('{{purpose}}');

  let text = qp.prompt
    .replace(/\{\{doc\}\}/g, docRef)
    .replace(/\{\{purpose\}\}/g, purposeBlock)
    .replace(/\{\{links\}\}/g, ctx.links?.join(', ') ?? '')
    .replace(/\{\{scope\}\}/g, scopeBlock)
    .replace(/\{\{section\}\}/g, ctx.section ?? '')
    .replace(/\{\{selection\}\}/g, ctx.selectionText ?? '');

  // If a user wrote a custom prompt without placeholders, prepend the essential context cleanly.
  const prefix: string[] = [];
  if (!qp.prompt.includes('{{doc}}')) prefix.push(`Open QWrite document: ${docRef}`);
  if (purposeBlock && !hasPurposePlaceholder) prefix.push(purposeBlock);
  if (scopeBlock && !hasScopePlaceholder) prefix.push(scopeBlock);
  if (prefix.length) text = `${prefix.join('\n')}\n\n${text}`;

  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/** Build the focused prompt for built-in tasks or free-text prompts (also used by tests & fallback). */
export function buildTaskPrompt(task: AiTaskKind, ctx: PromptContext, quickPrompt?: QuickPrompt): string {
  if (quickPrompt) return renderQuickPrompt(quickPrompt, ctx);

  const docRef = ctx.forClipboard && ctx.docPath ? `${ctx.docName} (${ctx.docPath})` : ctx.docName;
  const purposeBlock = buildPurposeBlock(ctx);
  const scopeLine = buildScopeText(ctx);

  if (task === 'copyedit') {
    return [
      `Copyedit the open QWrite document ${docRef} using the QWrite MCP tools.`,
      ...(purposeBlock ? [purposeBlock] : []),
      scopeLine,
      'Steps:',
      '1. Call `get_memory` and follow all `mechanics`, `terminology`, and `dislike` rules (precedence: project > template > user).',
      '2. Read the document history digest in `get_document` and NEVER re-propose edits that were previously rejected.',
      '3. Fix ONLY spelling, grammar, punctuation, typos, inconsistent terminology, and mechanical house-style issues. Do NOT rewrite arguments, tone, structure, citations, YAML front matter, or code chunks.',
      '4. Make minimal, targeted `propose_edit` calls — one logical fix per call — and pass `author: "Copyeditor"` on every `propose_edit` call.',
      '5. If there are no mechanical issues to fix, make no edits and say so briefly.',
      '6. Finish with a concise 1–3 sentence summary of what you fixed (or that no changes were needed).',
    ].join('\n');
  }

  const reqBody = (ctx.userPrompt ?? '').trim();
  return [
    `Assist with the open QWrite document ${docRef} via the QWrite MCP tools.`,
    ...(purposeBlock ? [purposeBlock] : []),
    scopeLine,
    'Follow QWrite ground rules: call `get_memory` before drafting or rewording, use `propose_edit` for minimal tracked changes with clear rationales, respect the document history digest (never re-propose rejected edits), and never run git commit/push.',
    ...(reqBody ? ['', 'Request:', reqBody] : []),
  ].join('\n');
}

/** Map legacy `task` names to their built-in QuickPrompt id (or null for free-text assistant prompts). */
function quickPromptIdForRequest(req: AiRunRequest): string | null {
  if (req.quickPromptId) return req.quickPromptId;
  if (req.task === 'copyedit') return 'copyedit';
  if (req.task === 'rewrite') return 'rewrite';
  if (req.task === 'first-draft') return 'first-draft';
  if (req.task === 'comments') return 'comments';
  if (req.task === 'consolidation') return 'update-memory';
  return null;
}

function taskKindForQuickPrompt(qp: QuickPrompt): AiTaskKind {
  if (qp.id === 'copyedit') return 'copyedit';
  if (qp.id === 'rewrite') return 'rewrite';
  if (qp.id === 'first-draft') return 'first-draft';
  if (qp.id === 'comments') return 'comments';
  if (qp.id === 'update-memory') return 'consolidation';
  return 'custom';
}

function runLabelFor(task: AiTaskKind, qp?: QuickPrompt): string {
  if (qp) {
    if (qp.id === 'comments') return 'Comment replies';
    if (qp.id === 'update-memory') return 'Writing memory update';
    return `${qp.label} run`;
  }
  if (task === 'assistant') return 'Prompt run';
  return 'AI run';
}

/** Find prose blocks modified since `baseSha` (excluding `activeBlockId` so we never fight the user's cursor). */
export async function changedBlocksSince(doc: DocService, baseSha: string | null | undefined, activeBlockId?: string): Promise<string[]> {
  const curText = await doc.currentText();
  const curBlocks = splitBlocks(curText);
  const prose = (kind: string) => ['paragraph', 'heading', 'list', 'blockquote', 'div'].includes(kind);

  let prevSources: Set<string> | null = null;
  if (baseSha) {
    const prevText = await doc.git.readAt(baseSha).catch(() => null);
    if (prevText !== null) {
      prevSources = new Set(splitBlocks(prevText).map((b) => b.source));
    }
  }

  const out: string[] = [];
  for (const b of curBlocks) {
    if (!prose(b.kind)) continue;
    if (activeBlockId && b.id === activeBlockId) continue;
    if (prevSources && prevSources.has(b.source)) continue;
    const trimmed = b.source.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

export class AiRunnerService {
  private child: ChildProcess | null = null;
  private abortCtrl: AbortController | null = null;
  private active: AiRunStatus | null = null;
  private last: AiRunStatus | null = null;
  private checks: Partial<Record<AiRunnerId, AiConnectionCheck>> = {};

  constructor(
    private readonly config: AiConfigService,
    private readonly getDoc: () => DocService | null,
    private readonly onUpdate: (run: AiRunStatus) => void = () => {},
    private readonly getMcpContext?: () => AppContext,
  ) {}

  activeRun(): AiRunStatus | null {
    return this.active ? { ...this.active } : null;
  }

  lastRun(): AiRunStatus | null {
    return this.last ? { ...this.last } : null;
  }

  connectionChecks(): Partial<Record<AiRunnerId, AiConnectionCheck>> {
    return { ...this.checks };
  }

  private emit(run: AiRunStatus) {
    this.onUpdate({ ...run });
  }

  private resolveTarget(req: AiRunRequest): {
    task: AiTaskKind;
    qp?: QuickPrompt;
    runner: AiRunnerId;
    tier: AiModelTierId;
    model?: string;
    effort?: AiEffortLevel;
    extraArgs?: string;
    customCommand?: string;
  } {
    const cfg = this.config.get();
    const qpId = quickPromptIdForRequest(req);
    const qp = qpId ? cfg.quickPrompts.find((q) => q.id === qpId) : undefined;
    if (req.quickPromptId && !qp) {
      throw new HttpError(404, `Quick action "${req.quickPromptId}" not found.`);
    }
    const task: AiTaskKind = qp ? taskKindForQuickPrompt(qp) : (req.task ?? 'assistant');
    const runner: AiRunnerId = req.runner ?? cfg.defaultRunner;
    const tier: AiModelTierId = req.tier ?? (qp ? qp.tier : cfg.promptTier) ?? 'medium';
    const binding = resolveTierBinding(cfg.runnerTiers, runner, tier);
    const model = req.model !== undefined ? (req.model.trim() || undefined) : binding.model;
    const effort = req.effort !== undefined ? req.effort : binding.effort;
    return { task, qp, runner, tier, model, effort, extraArgs: binding.extraArgs, customCommand: cfg.customCommand };
  }

  /** Build the prompt for a task or Quick Prompt without running a CLI (for "Copy prompt"). */
  async buildPrompt(req: AiRunRequest, selectionText?: string): Promise<string> {
    const doc = this.getDoc();
    if (!doc) throw new HttpError(409, 'No document is open.');
    const { task, qp } = this.resolveTarget(req);
    const meta = await doc.getMeta().catch(() => ({}));
    const { purpose, context } = documentBackground(meta);
    return buildTaskPrompt(
      task,
      {
        docName: doc.name,
        docPath: doc.docPath,
        scope: req.scope,
        section: req.section,
        selectionText: selectionText?.trim() || undefined,
        userPrompt: req.prompt,
        purpose: purpose || undefined,
        links: context.length ? context.map(contextLabel) : undefined,
        forClipboard: true,
      },
      qp,
    );
  }

  /**
   * Run a lightweight end-to-end health check against the active CLI or API runner using its
   * lowest-cost model to confirm execution, credentials, and model access actually work.
   */
  async testConnection(runnerArg?: AiRunnerId): Promise<AiConnectionCheck> {
    const cfg = this.config.get();
    const runner: AiRunnerId = runnerArg ?? cfg.defaultRunner;
    const info = this.config.runners().find((r) => r.id === runner);
    const checkedAt = new Date().toISOString();

    if (isApiRunnerId(runner)) {
      if (!info) {
        const fail: AiConnectionCheck = {
          runner,
          ok: false,
          checkedAt,
          message: `API runner "${runner}" is not enabled in this build (${this.config.mode} mode).`,
        };
        this.checks[runner] = fail;
        return fail;
      }
      const keyInfo = this.config.keys.resolve(runner);
      if (info.requiresApiKey && !keyInfo.key) {
        const fail: AiConnectionCheck = {
          runner,
          ok: false,
          checkedAt,
          message: `Add an API key for ${info.name} (or set ${info.envVar}) before testing.`,
        };
        this.checks[runner] = fail;
        return fail;
      }
      const smallBinding = resolveTierBinding(cfg.runnerTiers, runner, 'small');
      const cheapModel = smallBinding.model ?? info.cheapModelHint ?? info.defaultModelHint ?? '';
      const baseUrl = cfg.apiProviders?.[runner]?.baseUrl;
      const ac = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, CHECK_TIMEOUT_MS);
      try {
        await testApiConnection({
          runner,
          model: cheapModel,
          apiKey: keyInfo.key,
          baseUrl,
          signal: ac.signal,
        });
        const ok: AiConnectionCheck = {
          runner,
          ok: true,
          model: cheapModel,
          checkedAt: new Date().toISOString(),
          message: `Verified ${info.name}${cheapModel ? ` (${cheapModel})` : ''} responded cleanly.`,
        };
        this.checks[runner] = ok;
        return ok;
      } catch (e) {
        const msg = timedOut
          ? 'Connection check timed out after 35s.'
          : e instanceof Error
            ? e.message
            : String(e);
        const fail: AiConnectionCheck = {
          runner,
          ok: false,
          model: cheapModel,
          checkedAt: new Date().toISOString(),
          message: msg,
        };
        this.checks[runner] = fail;
        return fail;
      } finally {
        clearTimeout(timer);
      }
    }

    if (!info || (!info.available && runner !== 'custom')) {
      const fail: AiConnectionCheck = {
        runner,
        ok: false,
        checkedAt,
        message: `${info?.name ?? runner} CLI was not found on PATH.`,
      };
      this.checks[runner] = fail;
      return fail;
    }

    if (runner !== 'custom' && !info.mcpConnected) {
      const fail: AiConnectionCheck = {
        runner,
        ok: false,
        checkedAt,
        message: `${info.name} is installed, but QWrite's MCP server is not connected yet. Click Connect first.`,
      };
      this.checks[runner] = fail;
      return fail;
    }

    const smallBinding = resolveTierBinding(cfg.runnerTiers, runner, 'small');
    const cheapModel = smallBinding.model ?? info.cheapModelHint ?? info.defaultModelHint;
    const profile: AiProfile = {
      runner,
      tier: 'small',
      ...(cheapModel ? { model: cheapModel } : {}),
      ...(runner === 'custom' && cfg.customCommand ? { customCommand: cfg.customCommand } : {}),
    };

    let inv: RunnerInvocation;
    try {
      inv = buildRunnerInvocation(profile, info.executable, 'Reply with only the single word OK.');
    } catch (e) {
      const fail: AiConnectionCheck = {
        runner,
        ok: false,
        model: cheapModel,
        checkedAt,
        message: e instanceof Error ? e.message : String(e),
      };
      this.checks[runner] = fail;
      return fail;
    }

    const result = await new Promise<AiConnectionCheck>((resolve) => {
      const child = spawn(inv.command, inv.args, {
        env: process.env,
        shell: inv.shell ?? false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, CHECK_TIMEOUT_MS);
      child.stdout?.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ runner, ok: false, model: cheapModel, checkedAt: new Date().toISOString(), message: `Could not launch CLI: ${err.message}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) {
          resolve({ runner, ok: false, model: cheapModel, checkedAt: new Date().toISOString(), message: 'Connection check timed out after 35s.' });
        } else if (code !== 0) {
          const detail = stderr.trim().split(/\r?\n/).slice(-2).join(' ') || `CLI exited with code ${code ?? -1}`;
          resolve({ runner, ok: false, model: cheapModel, checkedAt: new Date().toISOString(), message: detail });
        } else {
          resolve({
            runner,
            ok: true,
            model: cheapModel,
            checkedAt: new Date().toISOString(),
            message: `Verified ${info.name}${cheapModel ? ` (${cheapModel})` : ''} responded cleanly.`,
          });
        }
      });
      child.stdin?.on('error', () => {});
      if (inv.stdin !== undefined) child.stdin?.write(inv.stdin);
      child.stdin?.end();
    });

    this.checks[runner] = result;
    return result;
  }

  async start(req: AiRunRequest, selectionText?: string): Promise<AiRunStatus> {
    if (this.active?.state === 'running') {
      throw new HttpError(409, 'An AI task is already running. Wait for it to finish or cancel it first.');
    }
    const doc = this.getDoc();
    if (!doc) throw new HttpError(409, 'No document is open.');

    const { task, qp, runner, tier, model, effort, extraArgs, customCommand } = this.resolveTarget(req);
    if (task === 'assistant' && !qp && !req.prompt?.trim()) {
      throw new HttpError(400, 'Enter a prompt first.');
    }

    const profile: AiProfile = {
      runner,
      tier,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(extraArgs ? { extraArgs } : {}),
      ...(customCommand ? { customCommand } : {}),
    };

    let changedBlocks: string[] | undefined;
    if (task === 'copyedit' && req.changedOnly) {
      const wm = await getDocumentWatermark(doc.git.gitDir, doc.name);
      changedBlocks = await changedBlocksSince(doc, wm.lastCopyeditSha, req.activeBlockId);
      if (changedBlocks.length === 0) {
        const done: AiRunStatus = {
          id: randomUUID(),
          task,
          ...(qp ? { quickPromptId: qp.id } : {}),
          label: runLabelFor(task, qp),
          runner: profile.runner,
          tier: profile.tier,
          model: profile.model,
          effort: profile.effort,
          scope: req.scope ?? 'document',
          state: 'done',
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          summary: 'No changed paragraphs to copyedit since the last pass.',
        };
        this.last = done;
        this.emit(done);
        return done;
      }
    }

    const runners = this.config.runners();
    const info = runners.find((r) => r.id === profile.runner);
    if (!this.config.isAllowedRunner(profile.runner) || !info) {
      throw new HttpError(400, `AI runner "${profile.runner}" is not enabled in this build (${this.config.mode} mode).`);
    }
    const meta = await doc.getMeta().catch(() => ({}));
    const { purpose, context } = documentBackground(meta);
    const prompt = buildTaskPrompt(
      task,
      {
        docName: doc.name,
        scope: req.scope,
        section: req.section,
        selectionText: selectionText?.trim() || undefined,
        userPrompt: req.prompt,
        changedBlocks,
        purpose: purpose || undefined,
        links: context.length ? context.map(contextLabel) : undefined,
      },
      qp,
    );

    if (isApiRunnerId(profile.runner)) {
      return this.startApiRun({
        runner: profile.runner,
        info,
        profile,
        task,
        qp,
        req,
        doc,
        prompt,
      });
    }

    const inv = buildRunnerInvocation(profile, info?.executable ?? null, prompt);

    const run: AiRunStatus = {
      id: randomUUID(),
      task,
      ...(qp ? { quickPromptId: qp.id } : {}),
      label: runLabelFor(task, qp),
      runner: profile.runner,
      tier: profile.tier,
      model: profile.model,
      effort: profile.effort,
      scope: req.scope,
      state: 'running',
      startedAt: new Date().toISOString(),
      output: '',
    };
    this.active = run;
    this.emit(run);

    const child = spawn(inv.command, inv.args, {
      cwd: doc.dir,
      env: process.env,
      shell: inv.shell ?? false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;

    let stdout = '';
    let stderr = '';
    let lastEmit = 0;
    const appendOutput = (chunk: Buffer, isErr: boolean) => {
      const s = chunk.toString('utf8');
      if (isErr) stderr += s;
      else stdout += s;
      const combined = (stdout || stderr).slice(-MAX_OUTPUT_CHARS);
      run.output = combined;
      const now = Date.now();
      if (now - lastEmit >= 250) {
        lastEmit = now;
        this.emit(run);
      }
    };

    child.stdout?.on('data', (d: Buffer) => appendOutput(d, false));
    child.stderr?.on('data', (d: Buffer) => appendOutput(d, true));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, RUN_TIMEOUT_MS);

    let finishing = false;
    const finish = async (state: AiRunStatus['state'], error?: string) => {
      clearTimeout(timer);
      if (finishing || this.active?.id !== run.id) return;
      finishing = true;
      run.state = state;
      run.finishedAt = new Date().toISOString();
      run.output = (stdout.trim() || stderr.trim()).slice(-MAX_OUTPUT_CHARS);
      if (error) run.error = error;
      else if (state === 'done') {
        const lines = run.output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        run.summary = lines.slice(-3).join(' ').slice(0, 300) || 'Completed.';
        if (task === 'consolidation') {
          await markConsolidated(doc.git.gitDir, doc.name).catch(() => {});
        } else if (task === 'copyedit') {
          const sha = await doc.git.tipSha().catch(() => null);
          await markCopyedited(doc.git.gitDir, doc.name, sha).catch(() => {});
        }
      }
      this.child = null;
      this.active = null;
      this.last = { ...run };
      this.emit(run);
    };

    child.on('error', (err) => {
      void finish('error', `Could not start ${profile.runner}: ${err.message}`);
    });
    child.on('close', (code) => {
      if (run.state === 'cancelled') {
        void finish('cancelled');
      } else if (timedOut) {
        void finish('error', 'AI run timed out after 5 minutes.');
      } else if (code !== 0) {
        const msg = stderr.trim().split(/\r?\n/).slice(-3).join(' ') || `CLI exited with code ${code ?? -1}`;
        void finish('error', msg);
      } else {
        void finish('done');
      }
    });

    child.stdin?.on('error', () => {});
    if (inv.stdin !== undefined) child.stdin?.write(inv.stdin);
    child.stdin?.end();

    return { ...run };
  }

  private startApiRun(p: {
    runner: AiApiRunnerId;
    info: { name: string; requiresApiKey?: boolean; envVar?: string; defaultModelHint?: string };
    profile: AiProfile;
    task: AiTaskKind;
    qp?: QuickPrompt;
    req: AiRunRequest;
    doc: DocService;
    prompt: string;
  }): AiRunStatus {
    const mcpCtx = this.getMcpContext?.();
    if (!mcpCtx) {
      throw new HttpError(500, 'In-memory MCP context is not available for API runs.');
    }
    const keyInfo = this.config.keys.resolve(p.runner);
    if (p.info.requiresApiKey && !keyInfo.key) {
      throw new HttpError(
        400,
        `No API key configured for ${p.info.name}. Add one in Settings > AI Agents (or use Copy prompt).`,
      );
    }
    const model = p.profile.model?.trim() || p.info.defaultModelHint;
    if (!model) {
      throw new HttpError(400, `Configure a model for ${p.info.name} in Settings > AI Agents first.`);
    }
    const cfg = this.config.get();
    const baseUrl = cfg.apiProviders?.[p.runner]?.baseUrl;

    const run: AiRunStatus = {
      id: randomUUID(),
      task: p.task,
      ...(p.qp ? { quickPromptId: p.qp.id } : {}),
      label: runLabelFor(p.task, p.qp),
      runner: p.runner,
      tier: p.profile.tier,
      model,
      effort: p.profile.effort,
      scope: p.req.scope,
      state: 'running',
      startedAt: new Date().toISOString(),
      output: '',
    };
    const ac = new AbortController();
    this.active = run;
    this.abortCtrl = ac;
    this.emit(run);

    let logText = '';
    let lastEmit = 0;
    const appendLine = (line: string) => {
      logText = (logText ? `${logText}\n${line}` : line).slice(-MAX_OUTPUT_CHARS);
      run.output = logText;
      const now = Date.now();
      if (now - lastEmit >= 200) {
        lastEmit = now;
        this.emit(run);
      }
    };

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, RUN_TIMEOUT_MS);

    void (async () => {
      try {
        const res = await runApiAgent({
          runner: p.runner,
          model,
          apiKey: keyInfo.key,
          baseUrl,
          effort: p.profile.effort,
          prompt: p.prompt,
          author: p.qp?.author,
          ctx: mcpCtx,
          signal: ac.signal,
          onProgress: appendLine,
        });
        clearTimeout(timer);
        if (this.active?.id !== run.id) return;
        run.state = 'done';
        run.finishedAt = new Date().toISOString();
        run.usage = res.usage;
        const combined = logText ? `${logText}\n\n${res.text}` : res.text;
        run.output = combined.slice(-MAX_OUTPUT_CHARS);
        const lines = res.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        run.summary = lines.slice(-3).join(' ').slice(0, 300) || 'Completed.';
        if (p.task === 'consolidation') {
          await markConsolidated(p.doc.git.gitDir, p.doc.name).catch(() => {});
        } else if (p.task === 'copyedit') {
          const sha = await p.doc.git.tipSha().catch(() => null);
          await markCopyedited(p.doc.git.gitDir, p.doc.name, sha).catch(() => {});
        }
      } catch (err) {
        clearTimeout(timer);
        if (this.active?.id !== run.id) return;
        run.finishedAt = new Date().toISOString();
        run.output = logText.slice(-MAX_OUTPUT_CHARS);
        if (run.state === 'cancelled') {
          /* already marked cancelled */
        } else if (timedOut) {
          run.state = 'error';
          run.error = 'AI run timed out after 5 minutes.';
        } else if ((err as Error)?.name === 'AbortError') {
          run.state = 'cancelled';
        } else {
          run.state = 'error';
          run.error = err instanceof Error ? err.message : String(err);
        }
      } finally {
        clearTimeout(timer);
        if (this.active?.id === run.id) {
          this.abortCtrl = null;
          this.active = null;
          this.last = { ...run };
          this.emit(run);
        }
      }
    })();

    return { ...run };
  }

  cancel(): AiRunStatus | null {
    if (!this.active || (!this.child && !this.abortCtrl)) return null;
    this.active.state = 'cancelled';
    this.active.finishedAt = new Date().toISOString();
    this.child?.kill();
    this.abortCtrl?.abort();
    const snap = { ...this.active };
    this.last = snap;
    this.active = null;
    this.child = null;
    this.abortCtrl = null;
    this.emit(snap);
    return snap;
  }

  close(): void {
    this.cancel();
  }
}
