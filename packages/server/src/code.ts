/**
 * Code execution, level 1: Quarto runs a document's code chunks when it renders (knitr for R, Jupyter
 * for Python and Julia). QWrite does not run code itself; it decides whether a render may run the code
 * (`--no-execute` otherwise) and which interpreter Quarto uses (QUARTO_PYTHON / QUARTO_R). The settings
 * are kept on this computer only (SettingsService.getCode).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CodeInfo, CodeLanguage, CodeSettings, InterpreterCheck } from '@qwrite/core';
import { scanChunks } from './chunks.js';
import { patchYamlText, yamlParts, type DocService } from './doc.js';
import { cleanInterpreterPath, isAllowedInterpreterName } from './settings.js';
import { HttpError, run } from './util.js';

/** Fenced `{lang}` blocks that Quarto renders without running code. */
const NOT_EXECUTED = new Set(['ojs', 'mermaid', 'dot', 'embed', 'include']);

/** Inline expressions: `` `{python} x` ``, `` `{r} x` ``, `` `{julia} x` `` and knitr's `` `r x` ``. */
const INLINE = /(?<!`)`(?:\{(?:python|r|julia)\}|r) [^`\n]+`(?!`)/g;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** What code `text` holds and how Quarto would run it, from the text and its parsed front matter. */
export function analyzeCode(text: string, meta: Record<string, unknown>, settings: CodeSettings): CodeInfo {
  const { languages: all, prose } = scanChunks(text);
  const langs = all.filter((l) => !NOT_EXECUTED.has(l.toLowerCase()));
  const inlineExprs = prose.match(INLINE) ?? [];
  const languages: string[] = [];
  for (const l of [...langs.map((x) => x.toLowerCase()), ...inlineExprs.map((e) => (/^`\{(\w+)\}/.exec(e)?.[1] ?? 'r').toLowerCase())])
    if (!languages.includes(l)) languages.push(l);
  const has = langs.length + inlineExprs.length > 0;

  // Quarto's choice of engine: `engine:` wins, then `jupyter:`, then knitr for any R, else Jupyter.
  const declared = typeof meta.engine === 'string' ? meta.engine.toLowerCase() : null;
  let engine: CodeInfo['engine'] = null;
  if (!has) engine = null;
  else if (declared === 'markdown' || declared === 'knitr' || declared === 'jupyter' || declared === 'julia') engine = declared;
  else if (meta.jupyter !== undefined) engine = 'jupyter';
  else if (languages.includes('r')) engine = 'knitr';
  else engine = 'jupyter';

  const exec = obj(meta.execute);
  let disabledByDocument: string | null = null;
  if (engine === 'markdown') disabledByDocument = 'engine: markdown';
  else if (exec?.enabled === false) disabledByDocument = 'execute: enabled: false';
  else if (exec?.eval === false) disabledByDocument = 'execute: eval: false';

  const interpreter: CodeLanguage | null = !has ? null : engine === 'knitr' ? 'r' : engine === 'jupyter' && languages.includes('python') ? 'python' : null;
  const rawFilters = Array.isArray(meta.filters) ? meta.filters : typeof meta.filters === 'string' ? [meta.filters] : [];
  const customFilters = rawFilters
    .map((f) => (typeof f === 'string' ? f : obj(f)?.path))
    .filter((f): f is string => typeof f === 'string' && !!f.trim() && !/^(?:citeproc|quarto|qwrite-|\.)/i.test(path.basename(f.trim())));
  return { languages, chunks: langs.length, inline: inlineExprs.length, engine, disabledByDocument, interpreter, ...(customFilters.length ? { customFilters } : {}), settings };
}

/** True when a render of this document would run code (it has some, and does not turn it off). */
export function hasRunnableCode(info: CodeInfo): boolean {
  return info.engine !== null && info.disabledByDocument === null;
}

const PY_NAMES = process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
const R_NAMES = process.platform === 'win32' ? ['Rscript.exe'] : ['Rscript'];

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

/**
 * The executable a setting names: the file itself, or, for a folder, the interpreter inside it
 * (a conda env has python.exe at its root, a venv in Scripts\ or bin/; R has Rscript in bin\).
 */
export async function resolveInterpreter(language: CodeLanguage, setting: string): Promise<string | null> {
  try {
    if (!(await fs.stat(setting)).isDirectory()) return isAllowedInterpreterName(language, setting) ? setting : null;
  } catch {
    return null;
  }
  const names = language === 'python' ? PY_NAMES : R_NAMES;
  const dirs = language === 'python' ? ['', 'Scripts', 'bin'] : ['', 'bin', path.join('bin', 'x64')];
  for (const d of dirs) for (const n of names) if (await isFile(path.join(setting, d, n))) return path.join(setting, d, n);
  return null;
}

/** Environment for a Quarto render: QUARTO_PYTHON / QUARTO_R set from the settings that are filled in. */
export async function quartoEnv(settings: CodeSettings): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (settings.python) {
    const exe = await resolveInterpreter('python', settings.python);
    if (exe) env.QUARTO_PYTHON = exe;
  }
  if (settings.r) {
    const exe = await resolveInterpreter('r', settings.r);
    if (exe) env.QUARTO_R = exe;
  }
  return env;
}

/**
 * With a chosen Python, QUARTO_PYTHON picks the Jupyter that Quarto uses, but Jupyter still picks the
 * kernel, and with no `jupyter:` in the front matter it may take any registered Python kernel (another
 * env's). `jupyter: python3` is the kernel that runs on the Jupyter's own Python, so the export copy
 * gets it when the document does not name a kernel itself.
 */
export function pinKernel(source: string, meta: Record<string, unknown>, info: CodeInfo): { source: string; note: string | null } {
  if (!info.settings.python || info.interpreter !== 'python' || meta.jupyter !== undefined) return { source, note: null };
  const y = yamlParts(source);
  const next = y ? y.open + patchYamlText(y.inner, { jupyter: 'python3' }, []) + y.close + y.rest : `---\njupyter: python3\n---\n\n${source}`;
  return { source: next, note: 'QWrite: added "jupyter: python3" to the temporary export copy so the code runs on the Python chosen in Settings > Code (your document is unchanged).' };
}

const PY_CHECK = [
  'import sys, importlib.util as u',
  'missing = [m for m in ("jupyter_client", "nbformat", "nbclient", "ipykernel", "yaml") if u.find_spec(m) is None]',
  'print("EXE=" + sys.executable)',
  'print("VER=Python " + sys.version.split()[0])',
  'print("MISSING=" + ",".join(missing))',
].join('\n');

const R_CHECK = [
  'cat("EXE=", file.path(R.home("bin"), "Rscript"), "\\n", sep = "")',
  'cat("VER=", R.version.string, "\\n", sep = "")',
  'm <- c("knitr", "rmarkdown")',
  'cat("MISSING=", paste(m[!vapply(m, requireNamespace, logical(1), quietly = TRUE)], collapse = ","), "\\n", sep = "")',
].join('\n');

/** Run the interpreter a setting names (or the one on PATH) and report its version and missing packages. */
export async function checkInterpreter(language: CodeLanguage, setting: string | null): Promise<InterpreterCheck> {
  let exe: string;
  if (setting) {
    const r = await resolveInterpreter(language, setting);
    if (!r) return { ok: false, language, executable: null, message: `No ${language === 'python' ? 'Python' : 'Rscript'} found at ${setting}.` };
    exe = r;
  } else exe = language === 'python' ? 'python' : 'Rscript';
  const args = language === 'python' ? ['-c', PY_CHECK] : ['-e', R_CHECK];
  let out: string;
  try {
    const r = await run(exe, args, { timeoutMs: 60_000 });
    out = r.stdout.toString('utf8') + '\n' + r.stderr;
    if (r.timedOut) return { ok: false, language, executable: exe, message: `${exe} did not answer within a minute.` };
  } catch (e) {
    const why = setting ? (e as Error).message : `it is not on the PATH QWrite was started with; enter its full path`;
    return { ok: false, language, executable: null, message: `Could not run ${exe}: ${why}.` };
  }
  const field = (k: string) => new RegExp(`^${k}=(.*)$`, 'm').exec(out)?.[1]?.trim();
  const executable = field('EXE') ?? exe;
  const version = field('VER');
  if (!version) return { ok: false, language, executable, message: `Unexpected output from ${exe}: ${out.trim().slice(0, 300)}` };
  const missing = (field('MISSING') ?? '').split(',').filter(Boolean);
  if (missing.length) {
    const fix = language === 'python' ? `pip install jupyter pyyaml (or conda install jupyter pyyaml) in that environment` : `install.packages(c(${missing.map((m) => `"${m}"`).join(', ')}))`;
    return { ok: false, language, executable, version, message: `Quarto needs ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not installed. Fix: ${fix}.` };
  }
  if (language === 'r') return { ok: true, language, executable, version, message: 'Ready: Quarto can run R chunks with this.' };
  return {
    ok: true,
    language,
    executable,
    version,
    message: setting
      ? 'Ready: Quarto runs Python chunks with this.'
      : 'Quarto can use this, but with no Python chosen, Jupyter may run the code in another registered kernel (such as a conda env). Choose a Python here to be sure which one runs.',
  };
}

/** The code settings and analysis of one open document. */
export class CodeService {
  constructor(private doc: DocService) {}

  settings(): Promise<CodeSettings> {
    return this.doc.settings.getCode();
  }

  async info(): Promise<CodeInfo> {
    return analyzeCode(await this.doc.currentText(), await this.doc.getMeta(), await this.settings());
  }

  async patch(p: Partial<CodeSettings>): Promise<CodeInfo> {
    await this.doc.settings.patchCode(p);
    return this.info();
  }

  async check(req: { language?: unknown; path?: unknown }): Promise<InterpreterCheck> {
    const language = req?.language;
    if (language !== 'python' && language !== 'r') throw new HttpError(400, '`language` must be "python" or "r"');
    // Check what was typed (not yet saved) when a path is given, else the saved setting.
    const typed = typeof req.path === 'string' && req.path.trim() ? await cleanInterpreterPath(req.path, language) : null;
    return checkInterpreter(language, typed ?? (await this.settings())[language]);
  }
}
