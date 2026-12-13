/**
 * Detection and safe one-click MCP setup for desktop/CLI AI clients
 * (Claude Code, Claude Desktop, Cursor, Codex CLI, Gemini CLI).
 *
 * Every config-file edit writes a timestamped backup first, refuses to overwrite
 * invalid JSON, and uses atomic temp-file rename.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AiClientId, AiClientInfo, AiClientsResponse } from '@qwrite/core';
import { HttpError, run } from './util.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface AiClientOptions {
  port: number;
  home?: string;
  appData?: string;
  localAppData?: string;
  platform?: NodeJS.Platform;
  pathEnv?: string;
  mcpCommand?: string;
  mcpArgs?: string[];
}

export function resolveMcpLaunch(opts?: Pick<AiClientOptions, 'mcpCommand' | 'mcpArgs'>): { command: string; args: string[] } {
  if (opts?.mcpCommand) return { command: opts.mcpCommand, args: opts.mcpArgs ?? ['mcp'] };
  const desktopExe = process.env.QWRITE_DESKTOP_EXE?.trim();
  if (desktopExe) return { command: desktopExe, args: ['mcp'] };
  const cliJs = path.resolve(here, 'cli.js');
  return { command: process.execPath, args: [cliJs, 'mcp'] };
}

function quoteArg(arg: string, platform: NodeJS.Platform): string {
  if (/^[A-Za-z0-9_./:@=+-]+$/.test(arg) && !arg.includes(' ')) return arg;
  if (platform === 'win32') return `"${arg.replace(/"/g, '\\"')}"`;
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function formatCliCommand(bin: string, prefixArgs: string[], command: string, args: string[], platform: NodeJS.Platform): string {
  return [bin, ...prefixArgs, quoteArg(command, platform), ...args.map((a) => quoteArg(a, platform))].join(' ');
}

function formatTomlString(s: string): string {
  return JSON.stringify(s);
}

function isFileSync(p: string): boolean {
  try {
    return fsSync.statSync(p).isFile();
  } catch {
    return false;
  }
}

function existsSyncSafe(p: string): boolean {
  try {
    fsSync.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

export function findOnPath(baseName: string, platform: NodeJS.Platform, pathEnv?: string): string | null {
  const names = platform === 'win32' ? [`${baseName}.exe`, `${baseName}.cmd`, `${baseName}.bat`, baseName] : [baseName];
  const raw = pathEnv ?? process.env.PATH ?? '';
  for (const dir of raw.split(platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    for (const n of names) {
      const cand = path.join(dir, n);
      if (isFileSync(cand)) return cand;
    }
  }
  return null;
}

function stripJsonc(input: string): string {
  // Pass 1: strip // and /* */ comments outside string literals
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n') i++;
      if (i < input.length) out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  // Pass 2: strip trailing commas before } or ] outside string literals
  let res = '';
  inStr = false;
  esc = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inStr) {
      res += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      res += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === '}' || out[j] === ']') continue;
    }
    res += ch;
  }
  return res;
}

function parseJsonObjectLenient(rawText: string): { valid: boolean; data: Record<string, unknown> | null } {
  const clean = rawText.replace(/^\uFEFF/, '');
  if (!clean.trim()) return { valid: true, data: {} };
  for (const candidate of [clean, stripJsonc(clean)]) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { valid: true, data: parsed as Record<string, unknown> };
      }
      return { valid: false, data: null };
    } catch {
      /* try JSONC fallback */
    }
  }
  return { valid: false, data: null };
}

function readJsonObjectSync(file: string): { exists: boolean; valid: boolean; data: Record<string, unknown> | null } {
  if (!isFileSync(file)) return { exists: false, valid: true, data: null };
  try {
    const res = parseJsonObjectLenient(fsSync.readFileSync(file, 'utf8'));
    return { exists: true, ...res };
  } catch {
    return { exists: true, valid: false, data: null };
  }
}

function hasMcpServer(data: Record<string, unknown> | null, name = 'qwrite'): boolean {
  if (!data) return false;
  const servers = data.mcpServers;
  return !!(servers && typeof servers === 'object' && !Array.isArray(servers) && name in (servers as Record<string, unknown>));
}

function mcpJsonSnippet(command: string, args: string[]): string {
  return JSON.stringify({ mcpServers: { qwrite: { command, args } } }, null, 2);
}

function codexTomlSnippet(command: string, args: string[]): string {
  return `[mcp_servers.qwrite]\ncommand = ${formatTomlString(command)}\nargs = [${args.map(formatTomlString).join(', ')}]`;
}

function findMsixPackageDir(localAppData: string, pattern: RegExp): string | null {
  const packagesDir = path.join(localAppData, 'Packages');
  try {
    for (const entry of fsSync.readdirSync(packagesDir, { withFileTypes: true })) {
      if (entry.isDirectory() && pattern.test(entry.name)) return path.join(packagesDir, entry.name);
    }
  } catch {
    /* no Packages dir */
  }
  return null;
}

function resolveWindowsClaudeDesktop(
  appData: string,
  localAppData: string,
): { config: string; dir: string; detected: boolean } {
  const stdDir = path.join(appData, 'Claude');
  const stdCfg = path.join(stdDir, 'claude_desktop_config.json');
  const stdInstall = path.join(localAppData, 'AnthropicClaude');

  // Claude Desktop installed via MSIX / Microsoft Store virtualizes %APPDATA%\Claude into:
  // %LOCALAPPDATA%\Packages\Claude_<publisher>\LocalCache\Roaming\Claude\claude_desktop_config.json
  const msixPkg = findMsixPackageDir(localAppData, /^Claude_/i);
  const msixDir = msixPkg ? path.join(msixPkg, 'LocalCache', 'Roaming', 'Claude') : null;
  const msixCfg = msixDir ? path.join(msixDir, 'claude_desktop_config.json') : null;

  const stdHasCfg = isFileSync(stdCfg);
  const msixHasCfg = !!(msixCfg && isFileSync(msixCfg));

  if (msixCfg && msixDir && msixHasCfg) {
    if (!stdHasCfg) return { config: msixCfg, dir: msixDir, detected: true };
    // Both config files exist: prefer whichever already configures qwrite, else the more recently modified.
    const stdData = readJsonObjectSync(stdCfg).data;
    const msixData = readJsonObjectSync(msixCfg).data;
    if (hasMcpServer(msixData) && !hasMcpServer(stdData)) return { config: msixCfg, dir: msixDir, detected: true };
    if (hasMcpServer(stdData) && !hasMcpServer(msixData)) return { config: stdCfg, dir: stdDir, detected: true };
    try {
      if (fsSync.statSync(msixCfg).mtimeMs >= fsSync.statSync(stdCfg).mtimeMs) {
        return { config: msixCfg, dir: msixDir, detected: true };
      }
    } catch {
      /* fall through to standard */
    }
    return { config: stdCfg, dir: stdDir, detected: true };
  }

  if (stdHasCfg) return { config: stdCfg, dir: stdDir, detected: true };
  if (msixCfg && msixDir && !existsSyncSafe(stdDir)) return { config: msixCfg, dir: msixDir, detected: true };
  return {
    config: stdCfg,
    dir: stdDir,
    detected: existsSyncSafe(stdDir) || existsSyncSafe(stdInstall) || !!msixDir,
  };
}

function pathsFor(opts: AiClientOptions) {
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? os.homedir();
  const appData = opts.appData ?? process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
  const localAppData = opts.localAppData ?? process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');

  const winClaude = platform === 'win32' ? resolveWindowsClaudeDesktop(appData, localAppData) : null;
  const claudeDesktopConfig =
    winClaude?.config ??
    (platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      : path.join(home, '.config', 'Claude', 'claude_desktop_config.json'));

  const codexDir = process.env.CODEX_HOME && !opts.home ? process.env.CODEX_HOME : path.join(home, '.codex');
  const codexInstallDetected =
    platform === 'win32'
      ? existsSyncSafe(path.join(localAppData, 'Programs', 'OpenAI', 'Codex')) || !!findMsixPackageDir(localAppData, /^OpenAI\.(?:ChatGPT|Codex)/i)
      : platform === 'darwin'
        ? existsSyncSafe('/Applications/Codex.app') || existsSyncSafe('/Applications/ChatGPT.app')
        : false;

  return {
    platform,
    home,
    appData,
    localAppData,
    claudeCodeConfig: path.join(home, '.claude.json'),
    claudeCodeDir: path.join(home, '.claude'),
    claudeDesktopConfig,
    claudeDesktopDir: winClaude?.dir ?? path.dirname(claudeDesktopConfig),
    claudeDesktopDetectedHint: winClaude?.detected ?? (platform === 'darwin' ? existsSyncSafe('/Applications/Claude.app') : false),
    cursorConfig: path.join(home, '.cursor', 'mcp.json'),
    cursorDir: path.join(home, '.cursor'),
    cursorAppDataDir: platform === 'win32' ? path.join(appData, 'Cursor') : platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Cursor') : path.join(home, '.config', 'Cursor'),
    codexConfig: path.join(codexDir, 'config.toml'),
    codexDir,
    codexInstallDetected,
    antigravityConfig: path.join(home, '.gemini', 'config', 'mcp_config.json'),
    antigravityDir: path.join(home, '.gemini', 'antigravity'),
    geminiConfig: path.join(home, '.gemini', 'settings.json'),
    geminiDir: path.join(home, '.gemini'),
  };
}

export function detectAiClients(opts: AiClientOptions): AiClientsResponse {
  const p = pathsFor(opts);
  const { command, args } = resolveMcpLaunch(opts);
  const port = opts.port > 0 ? opts.port : 4777;
  const mcpUrl = `http://127.0.0.1:${port}/mcp`;
  const jsonSnippet = mcpJsonSnippet(command, args);

  const claudeExe = findOnPath('claude', p.platform, opts.pathEnv);
  const claudeCodeJson = readJsonObjectSync(p.claudeCodeConfig);
  const claudeCodeDetected = !!claudeExe || claudeCodeJson.exists || existsSyncSafe(p.claudeCodeDir);

  const claudeDesktopJson = readJsonObjectSync(p.claudeDesktopConfig);
  const claudeDesktopDetected =
    claudeDesktopJson.exists || existsSyncSafe(p.claudeDesktopDir) || p.claudeDesktopDetectedHint;

  const cursorJson = readJsonObjectSync(p.cursorConfig);
  const cursorDetected = cursorJson.exists || existsSyncSafe(p.cursorDir) || existsSyncSafe(p.cursorAppDataDir);

  const codexExe = findOnPath('codex', p.platform, opts.pathEnv);
  let codexConnected = false;
  if (isFileSync(p.codexConfig)) {
    try {
      codexConnected = /^\s*\[mcp_servers\.qwrite\]/m.test(fsSync.readFileSync(p.codexConfig, 'utf8'));
    } catch {
      codexConnected = false;
    }
  }
  const codexDetected = !!codexExe || existsSyncSafe(p.codexDir) || p.codexInstallDetected;

  const antigravityExe = findOnPath('agy', p.platform, opts.pathEnv);
  const antigravityJson = readJsonObjectSync(p.antigravityConfig);
  const antigravityDetected = !!antigravityExe || antigravityJson.exists || existsSyncSafe(p.antigravityDir);

  const geminiExe = findOnPath('gemini', p.platform, opts.pathEnv);
  const geminiJson = readJsonObjectSync(p.geminiConfig);
  const geminiDetected = !!geminiExe || geminiJson.exists;

  const clients: AiClientInfo[] = [
    {
      id: 'claude-code',
      name: 'Claude Code',
      detected: claudeCodeDetected,
      connected: hasMcpServer(claudeCodeJson.data),
      canConnect: true,
      detail: claudeExe ? 'CLI detected (user scope)' : p.claudeCodeConfig,
      command: formatCliCommand('claude', ['mcp', 'add', '-s', 'user', 'qwrite', '--'], command, args, p.platform),
      snippet: jsonSnippet,
      restartNote: 'Start a new Claude Code session to use QWrite.',
    },
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      detected: claudeDesktopDetected,
      connected: hasMcpServer(claudeDesktopJson.data),
      canConnect: true,
      detail: p.claudeDesktopConfig,
      snippet: jsonSnippet,
      restartNote: 'Quit and reopen Claude Desktop for QWrite to appear.',
    },
    {
      id: 'cursor',
      name: 'Cursor',
      detected: cursorDetected,
      connected: hasMcpServer(cursorJson.data),
      canConnect: true,
      detail: p.cursorConfig,
      snippet: jsonSnippet,
      restartNote: 'Restart Cursor (or refresh MCP tools in Cursor Settings) to pick up QWrite.',
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      detected: antigravityDetected,
      connected: hasMcpServer(antigravityJson.data),
      canConnect: true,
      detail: p.antigravityConfig,
      snippet: jsonSnippet,
      restartNote: 'Reload MCP servers in Antigravity (or start a new session) to pick up QWrite.',
    },
    {
      id: 'codex',
      name: 'Codex / ChatGPT',
      detected: codexDetected,
      connected: codexConnected,
      canConnect: true,
      detail: p.codexConfig,
      command: formatCliCommand('codex', ['mcp', 'add', 'qwrite', '--'], command, args, p.platform),
      snippet: codexTomlSnippet(command, args),
      restartNote: 'Restart Codex / ChatGPT (or start a new session) to pick up QWrite.',
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      detected: geminiDetected,
      connected: hasMcpServer(geminiJson.data),
      canConnect: true,
      detail: p.geminiConfig,
      snippet: jsonSnippet,
      restartNote: 'Start a new Gemini CLI session to use QWrite.',
    },
  ];

  // Show detected clients first, preserving relative order within each group.
  clients.sort((a, b) => Number(b.detected) - Number(a.detected));

  return { mcpCommand: command, mcpArgs: args, mcpUrl, clients };
}

async function mergeMcpJsonConfig(file: string, command: string, args: string[]): Promise<{ backupPath: string | null }> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  let existing: Record<string, unknown> = {};
  let backupPath: string | null = null;
  if (isFileSync(file)) {
    const rawText = await fs.readFile(file, 'utf8');
    const parsed = parseJsonObjectLenient(rawText);
    if (!parsed.valid || !parsed.data) {
      throw new HttpError(409, `${path.basename(file)} is not valid JSON. Please copy the snippet and edit it manually.`);
    }
    existing = { ...parsed.data };
    if (rawText.trim()) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      backupPath = `${file}.qwrite-backup-${stamp}.json`;
      await fs.writeFile(backupPath, rawText, 'utf8');
    }
  }

  const prevServers =
    existing.mcpServers && typeof existing.mcpServers === 'object' && !Array.isArray(existing.mcpServers)
      ? { ...(existing.mcpServers as Record<string, unknown>) }
      : {};
  prevServers.qwrite = { command, args };
  existing.mcpServers = prevServers;

  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(existing, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
  return { backupPath };
}

async function mergeCodexTomlConfig(file: string, command: string, args: string[]): Promise<{ backupPath: string | null }> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  let existing = '';
  let backupPath: string | null = null;
  if (isFileSync(file)) {
    existing = await fs.readFile(file, 'utf8');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = `${file}.qwrite-backup-${stamp}.toml`;
    await fs.writeFile(backupPath, existing, 'utf8');
  }

  const block = codexTomlSnippet(command, args);
  const lines = existing ? existing.split(/\r?\n/) : [];
  const startIdx = lines.findIndex((l) => /^\s*\[mcp_servers\.qwrite\]\s*(?:#.*)?$/.test(l));
  let nextText: string;
  if (startIdx >= 0) {
    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !/^\s*\[/.test(lines[endIdx])) endIdx++;
    const before = lines.slice(0, startIdx);
    const after = lines.slice(endIdx);
    const merged = [...before, block, ...(after.length ? ['', ...after] : [])].join('\n');
    nextText = merged.replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n');
  } else if (!existing.trim()) {
    nextText = `${block}\n`;
  } else {
    nextText = `${existing.replace(/\s*$/, '')}\n\n${block}\n`;
  }

  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, nextText, 'utf8');
  await fs.rename(tmp, file);
  return { backupPath };
}

export async function connectAiClient(
  id: AiClientId,
  opts: AiClientOptions,
): Promise<{ status: AiClientsResponse; backupPath: string | null; restartNote?: string }> {
  const p = pathsFor(opts);
  const { command, args } = resolveMcpLaunch(opts);
  let backupPath: string | null = null;
  let restartNote: string | undefined;

  if (id === 'claude-code') {
    const claudeExe = findOnPath('claude', p.platform, opts.pathEnv);
    if (claudeExe && !opts.home) {
      // Official CLI registration when running against the user's real home.
      const add = await run(claudeExe, ['mcp', 'add', '-s', 'user', 'qwrite', '--', command, ...args], { timeoutMs: 20_000 });
      if (add.code !== 0) {
        // Already exists? Remove and re-add so the path updates cleanly.
        const out = `${add.stdout.toString('utf8')} ${add.stderr}`;
        if (/already exists/i.test(out)) {
          await run(claudeExe, ['mcp', 'remove', '-s', 'user', 'qwrite'], { timeoutMs: 15_000 });
          const retry = await run(claudeExe, ['mcp', 'add', '-s', 'user', 'qwrite', '--', command, ...args], { timeoutMs: 20_000 });
          if (retry.code !== 0) {
            throw new HttpError(500, retry.stderr.trim() || 'Could not run `claude mcp add`.');
          }
        } else {
          // Fall back to direct ~/.claude.json merge if CLI failed unexpectedly.
          ({ backupPath } = await mergeMcpJsonConfig(p.claudeCodeConfig, command, args));
        }
      }
    } else {
      ({ backupPath } = await mergeMcpJsonConfig(p.claudeCodeConfig, command, args));
    }
    restartNote = 'Start a new Claude Code session to use QWrite.';
  } else if (id === 'claude-desktop') {
    ({ backupPath } = await mergeMcpJsonConfig(p.claudeDesktopConfig, command, args));
    restartNote = 'Quit and reopen Claude Desktop for QWrite to appear.';
  } else if (id === 'cursor') {
    ({ backupPath } = await mergeMcpJsonConfig(p.cursorConfig, command, args));
    restartNote = 'Restart Cursor (or refresh MCP tools in Cursor Settings) to pick up QWrite.';
  } else if (id === 'antigravity') {
    ({ backupPath } = await mergeMcpJsonConfig(p.antigravityConfig, command, args));
    restartNote = 'Reload MCP servers in Antigravity (or start a new session) to pick up QWrite.';
  } else if (id === 'gemini-cli') {
    ({ backupPath } = await mergeMcpJsonConfig(p.geminiConfig, command, args));
    restartNote = 'Start a new Gemini CLI session to use QWrite.';
  } else if (id === 'codex') {
    ({ backupPath } = await mergeCodexTomlConfig(p.codexConfig, command, args));
    restartNote = 'Restart Codex / ChatGPT (or start a new session) to pick up QWrite.';
  } else {
    throw new HttpError(400, `Unknown AI client: ${String(id)}`);
  }

  return { status: detectAiClients(opts), backupPath, restartNote };
}
