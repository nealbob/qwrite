/**
 * Client state for the right-pane AI tab, Quick Prompts, local CLI runner,
 * connection checks, keyboard shortcuts, and opt-in idle auto-copyediting.
 */
import type {
  AiApiRunnerId,
  AiConfig,
  AiConfigResponse,
  AiConnectionCheck,
  AiRunRequest,
  AiRunStatus,
  AiRunnerId,
  AiRunnerInfo,
  AiRunnerMode,
  AiScope,
  ConsolidationStatus,
} from '@qwrite/core/types';
import { api } from '../api';
import { Store, useStore } from '../state/store';
import type { DocController } from '../editor/controller';
import { setPanes } from '../ui/panes';

export interface AiUiState {
  mode: AiRunnerMode;
  config: AiConfig | null;
  runners: AiRunnerInfo[];
  activeRun: AiRunStatus | null;
  lastRun: AiRunStatus | null;
  consolidation: ConsolidationStatus | null;
  connectionChecks: Partial<Record<AiRunnerId, AiConnectionCheck>>;
  checkingRunner: AiRunnerId | null;
  error: string | null;
  /** Manual scope override; null means Automatic (Selection -> Heading Section -> Document). */
  scopeOverride: AiScope | null;
  /** Incremented to focus the Prompt textarea in the AI tab. */
  focusPromptTick: number;
}

export const aiUi = new Store<AiUiState>({
  mode: 'cli',
  config: null,
  runners: [],
  activeRun: null,
  lastRun: null,
  consolidation: null,
  connectionChecks: {},
  checkingRunner: null,
  error: null,
  scopeOverride: null,
  focusPromptTick: 0,
});

export function useAiUi<S>(select: (s: AiUiState) => S): S {
  return useStore(aiUi, select);
}

function applyConfigResponse(r: AiConfigResponse) {
  aiUi.set({
    mode: r.mode ?? 'cli',
    config: r.config,
    runners: r.runners,
    activeRun: r.activeRun,
    lastRun: r.lastRun,
    connectionChecks: r.connectionChecks ?? {},
    error: null,
  });
}

export async function refreshAiConfig(): Promise<void> {
  try {
    applyConfigResponse(await api.aiConfig());
  } catch (e) {
    aiUi.set({ error: e instanceof Error ? e.message : String(e) });
  }
}

export async function refreshConsolidation(): Promise<void> {
  try {
    const c = await api.aiConsolidation();
    aiUi.set({ consolidation: c });
  } catch {
    aiUi.set({ consolidation: null });
  }
}

export async function updateAiConfig(patch: Partial<AiConfig>): Promise<void> {
  try {
    applyConfigResponse(await api.patchAiConfig(patch));
  } catch (e) {
    aiUi.set({ error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

export async function setDefaultAiRunner(runner: AiRunnerId): Promise<void> {
  await updateAiConfig({ defaultRunner: runner });
}

export async function setAiApiKey(runner: AiApiRunnerId, apiKey: string | null): Promise<void> {
  try {
    applyConfigResponse(await api.setAiKey(runner, apiKey));
  } catch (e) {
    aiUi.set({ error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

export async function testAiConnection(runner?: AiRunnerId): Promise<AiConnectionCheck> {
  const target = runner ?? aiUi.get().config?.defaultRunner ?? 'claude-code';
  aiUi.set({ checkingRunner: target, error: null });
  try {
    const r = await api.aiCheck(target);
    aiUi.set({ connectionChecks: r.connectionChecks, checkingRunner: null });
    return r.check;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    aiUi.set({ checkingRunner: null, error: msg });
    throw e;
  }
}

export async function startAiRun(req: AiRunRequest): Promise<AiRunStatus> {
  aiUi.set({ error: null });
  try {
    const run = await api.aiRun(req);
    if (run.state === 'running') aiUi.set({ activeRun: run });
    else aiUi.set({ activeRun: null, lastRun: run });
    return run;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    aiUi.set({ error: msg });
    throw e;
  }
}

export async function cancelAiRun(): Promise<void> {
  try {
    const { cancelled } = await api.aiCancel();
    if (cancelled) aiUi.set({ activeRun: null, lastRun: cancelled });
  } catch (e) {
    aiUi.set({ error: e instanceof Error ? e.message : String(e) });
  }
}

/** Generate a task/quick-prompt on the server and copy it to the clipboard for pasting into an external AI app. */
export async function copyAiPrompt(req: AiRunRequest): Promise<boolean> {
  aiUi.set({ error: null });
  try {
    const { prompt } = await api.aiPrompt(req);
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(prompt);
      return true;
    }
    return false;
  } catch (e) {
    aiUi.set({ error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

/** Open the right-pane AI tab and focus the Prompt box (optionally setting scope). */
export function openAiPrompt(c: DocController, scope?: AiScope): void {
  c.store.set({ sideTab: 'ai' });
  setPanes({ right: true });
  aiUi.set({
    scopeOverride: scope ?? null,
    focusPromptTick: aiUi.get().focusPromptTick + 1,
  });
}

export function openAiPromptForSelection(c: DocController): void {
  openAiPrompt(c, 'selection');
}

/** Detect automatic scope and containing section from the editor's current cursor/selection. */
export function detectEditorScope(c: DocController): {
  autoScope: AiScope;
  section?: string;
  onHeading: boolean;
  hasSelection: boolean;
  selectedText: string;
} {
  const ed = c.editor;
  const outline = c.store.get().derived.outline;
  if (!ed) return { autoScope: 'document', onHeading: false, hasSelection: false, selectedText: '' };
  const sel = ed.state.selection;
  const hasSelection = !sel.empty;
  const selectedText = hasSelection ? ed.state.doc.textBetween(sel.from, sel.to, ' ').trim() : '';
  const parent = sel.$from.parent;
  const onHeading = !hasSelection && parent.type.name === 'heading';

  let section: string | undefined;
  if (onHeading) {
    section = parent.textContent.trim() || undefined;
  } else {
    for (const h of outline) {
      if (h.pos <= sel.from) section = h.text;
      else break;
    }
  }

  const autoScope: AiScope = hasSelection ? 'selection' : onHeading && section ? 'section' : 'document';
  return { autoScope, section, onHeading, hasSelection, selectedText };
}

/** Match a KeyboardEvent against a shortcut string like "Ctrl+Alt+C" or "Alt+Shift+R". */
export function matchesShortcut(e: KeyboardEvent, shortcut?: string): boolean {
  if (!shortcut?.trim()) return false;
  const parts = shortcut
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return false;
  const key = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1));
  const wantCtrl = mods.has('ctrl') || mods.has('cmd') || mods.has('mod') || mods.has('meta');
  const wantAlt = mods.has('alt') || mods.has('opt') || mods.has('option');
  const wantShift = mods.has('shift');
  if (wantCtrl !== (e.ctrlKey || e.metaKey)) return false;
  if (wantAlt !== e.altKey) return false;
  if (wantShift !== e.shiftKey) return false;
  const pressed = e.key.toLowerCase();
  const code = e.code.toLowerCase();
  return pressed === key || code === `key${key}` || code === key;
}

/** Find the top-level block origin id holding the editor cursor, if any. */
function activeBlockIdOf(c: DocController): string | undefined {
  const ed = c.editor;
  if (!ed) return undefined;
  const { $from } = ed.state.selection;
  if ($from.depth >= 1) {
    const origin = $from.node(1).attrs?.origin;
    if (typeof origin === 'string' && origin) return origin;
  }
  return undefined;
}

/** Wire server events, Quick Prompt keyboard shortcuts, and optional idle auto-copyedit timer. */
export function initAi(c: DocController): () => void {
  void refreshAiConfig();
  void refreshConsolidation();

  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const clearIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  const scheduleAutoCopyedit = () => {
    clearIdle();
    const st = aiUi.get();
    if (!st.config?.autoCopyedit) return;
    if (st.activeRun?.state === 'running') return;
    if (!c.store.get().payload) return;
    const ms = Math.max(10, st.config.autoCopyeditIdleSec || 45) * 1000;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      const cur = aiUi.get();
      if (!cur.config?.autoCopyedit || cur.activeRun?.state === 'running') return;
      if (!c.store.get().payload) return;
      void startAiRun({
        quickPromptId: 'copyedit',
        scope: 'document',
        changedOnly: true,
        activeBlockId: activeBlockIdOf(c),
      }).catch(() => {});
    }, ms);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    const st = aiUi.get();
    if (!st.config || st.activeRun?.state === 'running' || !c.store.get().payload) return;
    // Ignore shortcuts without any modifier so plain typing is never hijacked.
    if (!e.ctrlKey && !e.metaKey && !e.altKey) return;
    const hit = st.config.quickPrompts.find((qp) => matchesShortcut(e, qp.shortcut));
    if (!hit) return;
    e.preventDefault();
    const ctx = detectEditorScope(c);
    const scope = hit.usesScope ? (st.scopeOverride ?? ctx.autoScope) : undefined;
    c.store.set({ sideTab: 'ai' });
    setPanes({ right: true });
    void c.flush().catch(() => {}).then(() =>
      startAiRun({
        quickPromptId: hit.id,
        ...(scope ? { scope } : {}),
        ...(scope === 'section' && ctx.section ? { section: ctx.section } : {}),
      }).catch(() => {}),
    );
  };
  window.addEventListener('keydown', onKeyDown);

  const off = c.onEvent((e) => {
    if (e.type === 'ai-run-updated') {
      if (e.run.state === 'running') {
        aiUi.set({ activeRun: e.run });
      } else {
        aiUi.set({ activeRun: null, lastRun: e.run });
        if (e.run.task === 'consolidation') void refreshConsolidation();
      }
    } else if (e.type === 'ai-config-changed') {
      void refreshAiConfig();
    } else if (e.type === 'doc-switched') {
      clearIdle();
      if (e.path) void refreshConsolidation();
      else aiUi.set({ consolidation: null });
    } else if (e.type === 'changes-updated') {
      void refreshConsolidation();
    } else if (e.type === 'doc-changed' && e.source === 'editor') {
      scheduleAutoCopyedit();
    }
  });

  return () => {
    clearIdle();
    window.removeEventListener('keydown', onKeyDown);
    off();
  };
}
