import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveQuartoSetting, ToolsService } from '../src/tools.js';
import { connectAiClient, detectAiClients } from '../src/aiClients.js';

const temps: string[] = [];

async function makeTemp(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  while (temps.length) {
    const d = temps.pop()!;
    await fs.rm(d, { recursive: true, force: true });
  }
});

describe('tools discovery & settings', () => {
  it('resolveQuartoSetting accepts quarto executable or its install folder and rejects other binaries', async () => {
    const root = await makeTemp('qwrite-tools-');
    const binDir = path.join(root, 'Quarto', 'bin');
    await fs.mkdir(binDir, { recursive: true });
    const exeName = process.platform === 'win32' ? 'quarto.exe' : 'quarto';
    const quartoExe = path.join(binDir, exeName);
    const otherExe = path.join(binDir, process.platform === 'win32' ? 'cmd.exe' : 'sh');
    await fs.writeFile(quartoExe, '');
    await fs.writeFile(otherExe, '');

    expect(resolveQuartoSetting(quartoExe)).toBe(quartoExe);
    expect(resolveQuartoSetting(`"${quartoExe}"`)).toBe(quartoExe);
    expect(resolveQuartoSetting(path.join(root, 'Quarto'))).toBe(quartoExe);
    expect(resolveQuartoSetting(binDir)).toBe(quartoExe);
    expect(resolveQuartoSetting(otherExe)).toBeNull();
    expect(resolveQuartoSetting('quarto.exe')).toBeNull();
    expect(resolveQuartoSetting(path.join(root, 'missing', exeName))).toBeNull();
  });

  it('ToolsService persists and clears custom quarto path and rejects invalid input', async () => {
    const dir = await makeTemp('qwrite-tools-svc-');
    const qwriteDir = path.join(dir, '.qwrite');
    const svc = new ToolsService(qwriteDir);

    await expect(svc.setQuarto('relative/quarto')).rejects.toThrow(/Quarto not found/);

    const binDir = path.join(dir, 'Quarto', 'bin');
    await fs.mkdir(binDir, { recursive: true });
    const exeName = process.platform === 'win32' ? 'quarto.exe' : 'quarto';
    const fakeQuarto = path.join(binDir, exeName);
    await fs.writeFile(fakeQuarto, '');

    await svc.setQuarto(path.join(dir, 'Quarto'));
    const saved = JSON.parse(await fs.readFile(path.join(qwriteDir, 'tools.json'), 'utf8'));
    expect(saved.quarto).toBe(fakeQuarto);

    await svc.setQuarto(null);
    const cleared = JSON.parse(await fs.readFile(path.join(qwriteDir, 'tools.json'), 'utf8'));
    expect(cleared.quarto).toBeNull();
  });
});

describe('AI client detection & safe connect', () => {
  it('detects installed clients, sorts detected first, and merges JSON safely with backup', async () => {
    const home = await makeTemp('qwrite-ai-home-');
    const appData = path.join(home, 'AppData', 'Roaming');
    const claudeDir = path.join(appData, 'Claude');
    await fs.mkdir(claudeDir, { recursive: true });
    const claudeCfg = path.join(claudeDir, 'claude_desktop_config.json');
    await fs.writeFile(
      claudeCfg,
      JSON.stringify({ theme: 'light', mcpServers: { other: { command: 'other-mcp', args: [] } } }, null, 2),
      'utf8',
    );
    await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
    await fs.mkdir(path.join(home, '.gemini', 'antigravity'), { recursive: true });

    const opts = {
      port: 4777,
      home,
      appData,
      localAppData: path.join(home, 'AppData', 'Local'),
      platform: 'win32' as const,
      pathEnv: '',
      mcpCommand: 'C:\\Program Files\\QWrite\\QWrite.exe',
      mcpArgs: ['mcp'],
    };

    const before = detectAiClients(opts);
    expect(before.mcpUrl).toBe('http://127.0.0.1:4777/mcp');
    const cdBefore = before.clients.find((c) => c.id === 'claude-desktop')!;
    const curBefore = before.clients.find((c) => c.id === 'cursor')!;
    const agyBefore = before.clients.find((c) => c.id === 'antigravity')!;
    const codexBefore = before.clients.find((c) => c.id === 'codex')!;
    expect(cdBefore.detected).toBe(true);
    expect(cdBefore.connected).toBe(false);
    expect(curBefore.detected).toBe(true);
    expect(agyBefore.detected).toBe(true);
    expect(agyBefore.connected).toBe(false);
    expect(codexBefore.detected).toBe(false);
    // Detected clients appear before undetected ones
    expect(before.clients.indexOf(cdBefore)).toBeLessThan(before.clients.indexOf(codexBefore));

    // Connect Antigravity: creates ~/.gemini/config/mcp_config.json
    const agyRes = await connectAiClient('antigravity', opts);
    expect(agyRes.backupPath).toBeNull();
    expect(agyRes.status.clients.find((c) => c.id === 'antigravity')!.connected).toBe(true);
    const agyJson = JSON.parse(await fs.readFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
    expect(agyJson.mcpServers.qwrite).toEqual({
      command: 'C:\\Program Files\\QWrite\\QWrite.exe',
      args: ['mcp'],
    });

    // Connect Claude Desktop: preserves existing keys and writes a backup
    const res = await connectAiClient('claude-desktop', opts);
    expect(res.backupPath).toBeTruthy();
    const afterJson = JSON.parse(await fs.readFile(claudeCfg, 'utf8'));
    expect(afterJson.theme).toBe('light');
    expect(afterJson.mcpServers.other).toEqual({ command: 'other-mcp', args: [] });
    expect(afterJson.mcpServers.qwrite).toEqual({
      command: 'C:\\Program Files\\QWrite\\QWrite.exe',
      args: ['mcp'],
    });
    expect(res.status.clients.find((c) => c.id === 'claude-desktop')!.connected).toBe(true);
    const backupJson = JSON.parse(await fs.readFile(res.backupPath!, 'utf8'));
    expect(backupJson.mcpServers.qwrite).toBeUndefined();

    // Connect Cursor when mcp.json does not exist yet
    const curRes = await connectAiClient('cursor', opts);
    expect(curRes.backupPath).toBeNull();
    expect(curRes.status.clients.find((c) => c.id === 'cursor')!.connected).toBe(true);
  });

  it('detects Windows Store / MSIX Claude Desktop config under LocalAppData\\Packages', async () => {
    const home = await makeTemp('qwrite-ai-msix-');
    const appData = path.join(home, 'AppData', 'Roaming');
    const localAppData = path.join(home, 'AppData', 'Local');
    const msixClaudeDir = path.join(localAppData, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude');
    await fs.mkdir(msixClaudeDir, { recursive: true });
    const msixCfg = path.join(msixClaudeDir, 'claude_desktop_config.json');
    await fs.writeFile(
      msixCfg,
      JSON.stringify({ mcpServers: { qwrite: { command: 'QWrite.exe', args: ['mcp'] } } }, null, 2),
      'utf8',
    );

    const res = detectAiClients({
      port: 4777,
      home,
      appData,
      localAppData,
      platform: 'win32',
      pathEnv: '',
      mcpCommand: 'C:\\Program Files\\QWrite\\QWrite.exe',
      mcpArgs: ['mcp'],
    });
    const cd = res.clients.find((c) => c.id === 'claude-desktop')!;
    expect(cd.detected).toBe(true);
    expect(cd.connected).toBe(true);
    expect(cd.detail).toBe(msixCfg);
  });

  it('detects Windows Store ChatGPT/Codex desktop app and safely updates config.toml with backup', async () => {
    const home = await makeTemp('qwrite-ai-codex-');
    const appData = path.join(home, 'AppData', 'Roaming');
    const localAppData = path.join(home, 'AppData', 'Local');
    await fs.mkdir(path.join(localAppData, 'Packages', 'OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0'), { recursive: true });

    const opts = {
      port: 4777,
      home,
      appData,
      localAppData,
      platform: 'win32' as const,
      pathEnv: '',
      mcpCommand: 'C:\\Program Files\\QWrite\\QWrite.exe',
      mcpArgs: ['mcp'],
    };

    const before = detectAiClients(opts);
    const codexBefore = before.clients.find((c) => c.id === 'codex')!;
    expect(codexBefore.detected).toBe(true);
    expect(codexBefore.connected).toBe(false);

    // First connect creates ~/.codex/config.toml
    const first = await connectAiClient('codex', opts);
    expect(first.backupPath).toBeNull();
    expect(first.status.clients.find((c) => c.id === 'codex')!.connected).toBe(true);

    // Second connect backs up and preserves existing settings + updates qwrite entry
    const cfgFile = path.join(home, '.codex', 'config.toml');
    await fs.writeFile(cfgFile, 'model = "o3"\n\n[mcp_servers.qwrite]\ncommand = "old"\nargs = ["mcp"]\n\n[mcp_servers.other]\ncommand = "other"\n', 'utf8');
    const second = await connectAiClient('codex', opts);
    expect(second.backupPath).toBeTruthy();
    const updated = await fs.readFile(cfgFile, 'utf8');
    expect(updated).toContain('model = "o3"');
    expect(updated).toContain('command = "C:\\\\Program Files\\\\QWrite\\\\QWrite.exe"');
    expect(updated).toContain('[mcp_servers.other]\ncommand = "other"');
  });

  it('handles empty, UTF-8 BOM, and JSONC (comments + trailing commas) MCP configs cleanly', async () => {
    const home = await makeTemp('qwrite-ai-jsonc-');
    const cfgDir = path.join(home, '.gemini', 'config');
    await fs.mkdir(cfgDir, { recursive: true });
    const cfgFile = path.join(cfgDir, 'mcp_config.json');
    const opts = {
      port: 4777,
      home,
      platform: 'win32' as const,
      pathEnv: '',
      mcpCommand: 'C:\\Program Files\\QWrite\\QWrite.exe',
      mcpArgs: ['mcp'],
    };

    // 1) Empty file
    await fs.writeFile(cfgFile, '', 'utf8');
    const r1 = await connectAiClient('antigravity', opts);
    expect(r1.status.clients.find((c) => c.id === 'antigravity')!.connected).toBe(true);

    // 2) UTF-8 BOM + JSONC comments + URL inside string + trailing comma
    await fs.writeFile(
      cfgFile,
      '\uFEFF{\n  // existing remote server\n  "mcpServers": {\n    "docs": {\n      "url": "https://example.com/mcp", /* trailing comma */\n    },\n  },\n}\n',
      'utf8',
    );
    const r2 = await connectAiClient('antigravity', opts);
    expect(r2.backupPath).toBeTruthy();
    const parsed = JSON.parse(await fs.readFile(cfgFile, 'utf8'));
    expect(parsed.mcpServers.docs.url).toBe('https://example.com/mcp');
    expect(parsed.mcpServers.qwrite).toEqual({
      command: 'C:\\Program Files\\QWrite\\QWrite.exe',
      args: ['mcp'],
    });
  });

  it('refuses to overwrite invalid JSON config', async () => {
    const home = await makeTemp('qwrite-ai-bad-');
    const cursorDir = path.join(home, '.cursor');
    await fs.mkdir(cursorDir, { recursive: true });
    const mcpJson = path.join(cursorDir, 'mcp.json');
    await fs.writeFile(mcpJson, '{ invalid json // comment', 'utf8');

    const opts = {
      port: 4777,
      home,
      platform: 'linux' as const,
      pathEnv: '',
      mcpCommand: '/usr/bin/qwrite',
      mcpArgs: ['mcp'],
    };

    await expect(connectAiClient('cursor', opts)).rejects.toThrow(/not valid JSON/);
    expect(await fs.readFile(mcpJson, 'utf8')).toBe('{ invalid json // comment');
  });
});
