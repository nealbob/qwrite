/**
 * External tools discovery (Quarto and git), stored per machine in `~/.qwrite/tools.json`.
 * Searches PATH, standard Quarto install folders, and RStudio / Positron bundled copies so
 * users who already have Quarto via RStudio/Positron work without editing PATH.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { ToolsStatus } from '@qwrite/core';
import { findOnPath } from './aiClients.js';
import { HttpError, programFor, run, setProgramOverride } from './util.js';

type QuartoSource = ToolsStatus['quarto']['source'];

const QUARTO_EXE_RE = /^quarto(?:\.(?:exe|cmd))?$/i;

function isFileSync(p: string): boolean {
  try {
    return fsSync.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Resolve a user-given file or folder path to a Quarto executable, or null if not a valid Quarto binary. */
export function resolveQuartoSetting(raw: string): string | null {
  const s = raw.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!s || s.length > 1024 || /[\u0000-\u001f\u007f]/.test(s) || !path.isAbsolute(s)) return null;
  let st: fsSync.Stats;
  try {
    st = fsSync.statSync(s);
  } catch {
    return null;
  }
  if (!st.isDirectory()) return QUARTO_EXE_RE.test(path.basename(s)) ? s : null;
  const names = process.platform === 'win32' ? ['quarto.exe', 'quarto.cmd'] : ['quarto'];
  for (const sub of ['', 'bin']) {
    for (const n of names) {
      const cand = path.join(s, sub, n);
      if (isFileSync(cand)) return cand;
    }
  }
  return null;
}

/** Find a Quarto binary on this machine in priority order: env, user setting, PATH, standard folders, RStudio, Positron. */
export function discoverQuarto(configured: string | null = null): { path: string | null; source: QuartoSource } {
  if (process.env.QWRITE_QUARTO) {
    const p = resolveQuartoSetting(process.env.QWRITE_QUARTO);
    if (p) return { path: p, source: 'env' };
  }
  if (configured) {
    const p = resolveQuartoSetting(configured);
    if (p) return { path: p, source: 'setting' };
  }
  const names = process.platform === 'win32' ? ['quarto.exe', 'quarto.cmd'] : ['quarto'];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const cand = path.join(dir, n);
      if (isFileSync(cand)) return { path: cand, source: 'path' };
    }
  }
  const candidates: Array<{ file: string; source: Exclude<QuartoSource, null> }> = [];
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA;
    if (local) candidates.push({ file: path.join(local, 'Programs', 'Quarto', 'bin', 'quarto.exe'), source: 'standard' });
    candidates.push(
      { file: path.join(pf, 'Quarto', 'bin', 'quarto.exe'), source: 'standard' },
      { file: path.join(pf86, 'Quarto', 'bin', 'quarto.exe'), source: 'standard' },
      { file: path.join(pf, 'RStudio', 'resources', 'app', 'bin', 'quarto', 'bin', 'quarto.exe'), source: 'rstudio' },
      { file: path.join(pf86, 'RStudio', 'resources', 'app', 'bin', 'quarto', 'bin', 'quarto.exe'), source: 'rstudio' },
    );
    if (local) candidates.push({ file: path.join(local, 'Programs', 'Positron', 'resources', 'app', 'quarto', 'bin', 'quarto.exe'), source: 'positron' });
    candidates.push({ file: path.join(pf, 'Positron', 'resources', 'app', 'quarto', 'bin', 'quarto.exe'), source: 'positron' });
  } else if (process.platform === 'darwin') {
    candidates.push(
      { file: '/Applications/quarto/bin/quarto', source: 'standard' },
      { file: '/opt/homebrew/bin/quarto', source: 'standard' },
      { file: '/usr/local/bin/quarto', source: 'standard' },
      { file: '/Applications/RStudio.app/Contents/Resources/app/bin/quarto/bin/quarto', source: 'rstudio' },
      { file: '/Applications/Positron.app/Contents/Resources/app/quarto/bin/quarto', source: 'positron' },
    );
  } else {
    candidates.push(
      { file: '/usr/local/bin/quarto', source: 'standard' },
      { file: '/opt/quarto/bin/quarto', source: 'standard' },
    );
  }
  for (const c of candidates) if (isFileSync(c.file)) return { path: c.file, source: c.source };
  return { path: null, source: null };
}

interface ToolsConfig {
  quarto?: string | null;
}

export class ToolsService {
  private readonly file: string;
  private configured: string | null = null;
  private versionCache = new Map<string, string | null>();

  constructor(private readonly qwriteDir: string) {
    this.file = path.join(qwriteDir, 'tools.json');
    this.loadSync();
    this.applyOverride();
  }

  private loadSync(): void {
    try {
      const raw = JSON.parse(fsSync.readFileSync(this.file, 'utf8')) as ToolsConfig;
      this.configured = typeof raw?.quarto === 'string' && raw.quarto.trim() ? raw.quarto.trim() : null;
    } catch {
      this.configured = null;
    }
  }

  private applyOverride(): void {
    const found = discoverQuarto(this.configured);
    setProgramOverride('quarto', found.path);
  }

  private async quartoVersion(exe: string): Promise<string | null> {
    if (this.versionCache.has(exe)) return this.versionCache.get(exe) ?? null;
    try {
      const r = await run(exe, ['--version'], { timeoutMs: 15_000 });
      const v = r.code === 0 ? r.stdout.toString('utf8').trim().split(/\r?\n/)[0] || null : null;
      this.versionCache.set(exe, v);
      return v;
    } catch {
      this.versionCache.set(exe, null);
      return null;
    }
  }

  async status(fresh = false): Promise<ToolsStatus> {
    if (fresh) this.versionCache.clear();
    const q = discoverQuarto(this.configured);
    setProgramOverride('quarto', q.path);
    const version = q.path ? await this.quartoVersion(q.path) : null;
    const gitProg = programFor('git');
    let gitFound = false;
    try {
      const gr = await run(gitProg, ['--version'], { timeoutMs: 10_000 });
      gitFound = gr.code === 0;
    } catch {
      gitFound = false;
    }
    const resolvedGitPath = gitFound
      ? path.isAbsolute(gitProg)
        ? gitProg
        : (findOnPath('git', process.platform) ?? gitProg)
      : null;
    return {
      quarto: {
        found: !!q.path && !!version,
        path: q.path,
        version,
        source: q.source,
        configured: this.configured,
      },
      git: {
        found: gitFound,
        path: resolvedGitPath,
        bundled: !!process.env.QWRITE_GIT,
      },
    };
  }

  async setQuarto(raw: unknown): Promise<ToolsStatus> {
    if (raw === null || raw === '') {
      this.configured = null;
    } else {
      if (typeof raw !== 'string') throw new HttpError(400, '`quarto` must be an absolute path or null');
      const resolved = resolveQuartoSetting(raw);
      if (!resolved) throw new HttpError(400, 'Quarto not found at that path. Choose quarto.exe (or the Quarto install folder).');
      this.configured = resolved;
    }
    await fs.mkdir(this.qwriteDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ quarto: this.configured }, null, 2) + '\n', 'utf8');
    await fs.rename(tmp, this.file);
    this.applyOverride();
    return this.status(true);
  }
}
