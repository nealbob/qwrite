/**
 * Settings > Code: whether Quarto may run the document's code (on export, and for an agent's render
 * check) and which Python / R it uses. Kept on this computer only (server/src/code.ts).
 */
import { useEffect, useState } from 'react';
import type { CodeInfo, CodeLanguage, InterpreterCheck } from '@qwrite/core/types';
import { api } from '../api';
import { Store, useStore } from '../state/store';
import { useAppState } from './context';
import { openSettings } from './settingsUi';

const codeTick = new Store<{ n: number }>({ n: 0 });
const bumpCode = () => codeTick.set((s) => ({ n: s.n + 1 }));

const LANG_LABEL: Record<string, string> = { python: 'Python', r: 'R', julia: 'Julia', bash: 'Bash', sql: 'SQL' };
const langLabel = (l: string) => LANG_LABEL[l] ?? l;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** One sentence on what code the document holds and whether Quarto would run it. */
export function codeSummary(info: CodeInfo): string {
  if (!info.engine) return 'This document has no code that Quarto runs.';
  const parts = [info.chunks && plural(info.chunks, 'code chunk'), info.inline && plural(info.inline, 'inline expression')].filter(Boolean).join(' and ');
  const what = `${parts} in ${info.languages.map(langLabel).join(', ')}`;
  if (info.disabledByDocument) return `This document has ${what}, but its front matter turns running code off (${info.disabledByDocument}), so exports never run it.`;
  const engine = info.engine === 'knitr' ? 'knitr' : info.engine === 'julia' ? 'Julia' : 'Jupyter';
  return `This document has ${what}. Quarto runs ${info.chunks + info.inline === 1 ? 'it' : 'them'} with ${engine} when it renders.`;
}

function InterpreterRow({ language, info, onSaved }: { language: CodeLanguage; info: CodeInfo; onSaved: (i: CodeInfo) => void }) {
  const saved = info.settings[language] ?? '';
  const [value, setValue] = useState(saved);
  const [check, setCheck] = useState<InterpreterCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setValue(saved), [saved]);
  const label = language === 'python' ? 'Python' : 'R';
  const used = info.interpreter === language;
  const save = async () => {
    if (value.trim() === saved) return;
    setErr(null);
    setCheck(null);
    try {
      onSaved(await api.patchCode({ [language]: value.trim() || null }));
    } catch (e) {
      setErr(errText(e));
    }
  };
  const test = async () => {
    setBusy(true);
    setErr(null);
    setCheck(null);
    try {
      setCheck(await api.checkInterpreter(language, value.trim() || undefined));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="qw-code-interp">
      <label className="qw-small">
        {label}
        {used && <span className="qw-muted"> · used by this document</span>}
        <input
          className="qw-input qw-mono"
          spellCheck={false}
          placeholder={`Quarto's default (${language === 'python' ? 'python' : 'Rscript'} found on the PATH)`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
          }}
        />
      </label>
      <div className="qw-row">
        <button className="qw-btn qw-btn-sm" disabled={busy} onClick={() => void test()}>
          {busy ? 'Checking…' : 'Check'}
        </button>
        <span className="qw-small qw-muted">
          {language === 'python' ? 'A python.exe, or an environment folder (conda env or venv).' : 'Rscript.exe, or R’s bin folder.'}
        </span>
      </div>
      {err && <p className="qw-error-text">{err}</p>}
      {check && (
        <p className={check.ok ? 'qw-small' : 'qw-error-text'}>
          {check.version && <b>{check.version}</b>} {check.executable && <span className="qw-mono">{check.executable}</span>}
          <br />
          {check.message}
        </p>
      )}
    </div>
  );
}

export function CodeSettingsForm() {
  const [info, setInfo] = useState<CodeInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const tick = useStore(codeTick, (s) => s.n);
  useEffect(() => {
    api.codeInfo().then(setInfo, (e) => setErr(errText(e)));
  }, [tick]);
  if (!info) return <p className="qw-muted">{err ?? 'Loading…'}</p>;
  const patch = async (p: Parameters<typeof api.patchCode>[0]) => {
    setErr(null);
    try {
      setInfo(await api.patchCode(p));
      bumpCode();
    } catch (e) {
      setErr(errText(e));
    }
  };
  const s = info.settings;
  return (
    <div className="qw-form">
      <div className="qw-settings-section">
        <p className="qw-small">{codeSummary(info)}</p>
        <p className="qw-small qw-muted">
          QWrite never runs code itself: Quarto runs the code chunks when it renders an export, and the results go into the exported file, not into the document. These settings are kept on
          this computer only, never in the document or its repository.
        </p>
      </div>
      <div className="qw-settings-section">
        <h4>When code runs</h4>
        <label className="qw-check">
          <input type="checkbox" checked={s.exportRunsCode} onChange={(e) => void patch({ exportRunsCode: e.target.checked })} />
          <span>
            Run code when exporting <span className="qw-muted">(also in File &gt; Export). Off: code is shown as written, without its output, and inline expressions stay as code.</span>
          </span>
        </label>
        <label className="qw-check">
          <input type="checkbox" checked={s.agentRunsCode} onChange={(e) => void patch({ agentRunsCode: e.target.checked })} />
          <span>
            Let AI agents run code when they check the render <span className="qw-muted">(the check_render tool). An agent that can edit the document can then run any code on this computer.</span>
          </span>
        </label>
      </div>
      <div className="qw-settings-section">
        <h4>Interpreters</h4>
        <p className="qw-small qw-muted">Leave empty to let Quarto find one on the PATH QWrite was started with.</p>
        <InterpreterRow language="python" info={info} onSaved={setInfo} />
        <InterpreterRow language="r" info={info} onSaved={setInfo} />
      </div>
      {err && <p className="qw-error-text">{err}</p>}
    </div>
  );
}

/**
 * Shown above the page when the open document contains executable code that is not yet trusted on this
 * computer (safe-by-default: exports and proofs pass `--no-execute` until the user opts in).
 */
export function CodeTrustBanner() {
  const docPath = useAppState((s) => s.payload?.path ?? null);
  const version = useAppState((s) => s.payload?.version ?? '');
  const tick = useStore(codeTick, (s) => s.n);
  const [info, setInfo] = useState<CodeInfo | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!docPath) {
      setInfo(null);
      return;
    }
    let live = true;
    void api.codeInfo().then(
      (i) => {
        if (live) setInfo(i);
      },
      () => {
        if (live) setInfo(null);
      },
    );
    return () => {
      live = false;
    };
  }, [docPath, version, tick]);

  if (!docPath || !info || dismissed === docPath) return null;
  const runnable = !!info.engine && !info.disabledByDocument;
  const needsTrust = runnable && !info.settings.exportRunsCode;
  const hasFilters = !!info.customFilters?.length;
  if (!needsTrust && !hasFilters) return null;

  const langs = info.languages.map(langLabel).join(' / ') || 'code';
  const trust = async () => {
    setBusy(true);
    try {
      setInfo(await api.patchCode({ exportRunsCode: true }));
      bumpCode();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="qw-banner qw-banner-warn" role="status">
      <div className="qw-banner-body">
        {needsTrust && (
          <span>
            This document contains runnable <b>{langs}</b> code. Exports and proofs won&apos;t run it until you trust this document on this computer.
          </span>
        )}
        {hasFilters && (
          <span className={needsTrust ? 'qw-small qw-muted' : undefined}>
            {needsTrust ? ' ' : ''}Note: front matter defines custom Quarto filter{info.customFilters!.length === 1 ? '' : 's'} ({info.customFilters!.join(', ')}), which run during Quarto renders even when code is off.
          </span>
        )}
      </div>
      <div className="qw-banner-actions">
        {needsTrust && (
          <button className="qw-btn qw-btn-primary qw-btn-sm" disabled={busy} onClick={() => void trust()}>
            {busy ? 'Enabling…' : 'Trust & run code'}
          </button>
        )}
        <button className="qw-btn qw-btn-sm" onClick={() => openSettings('code')}>
          Code settings…
        </button>
        <button className="qw-btn qw-btn-sm" onClick={() => setDismissed(docPath)}>
          {needsTrust ? 'Keep off' : 'Dismiss'}
        </button>
      </div>
    </div>
  );
}
