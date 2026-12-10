/**
 * Instant-HMR desktop dev launcher:
 * 1. Starts Vite for @qwrite/web on http://127.0.0.1:5173 (proxying /api & /ws to port 4777).
 * 2. Launches Electron (packages/desktop/src/main.mjs) pointed at Vite via QWRITE_DEV_URL.
 *
 * Edits to theme.css, styles.css, copy.ts, or any React component hot-reload in ~100ms
 * inside the real Electron window — no desktop rebuild required.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = path.join(root, 'packages', 'desktop');
const vitePort = Number(process.env.QWRITE_VITE_PORT || 5173);
const devUrl = `http://127.0.0.1:${vitePort}`;
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

const vite = spawn(npmCmd, ['run', 'dev', '-w', '@qwrite/web', '--', '--port', String(vitePort), '--host', '127.0.0.1'], {
  cwd: root,
  stdio: 'inherit',
  shell: isWin,
});

async function waitForUrl(url, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(800) });
      if (r.ok) return;
    } catch {
      /* starting */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Vite did not respond at ${url} within ${timeoutMs}ms`);
}

let electron = null;
const cleanup = () => {
  try {
    electron?.kill();
  } catch {
    /* ignore */
  }
  try {
    vite.kill();
  } catch {
    /* ignore */
  }
};
process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});

try {
  await waitForUrl(devUrl);
  const electronBin = path.join(desktopDir, 'node_modules', '.bin', isWin ? 'electron.cmd' : 'electron');
  const stageDir = path.join(desktopDir, 'stage');
  electron = spawn(electronBin, [stageDir, ...process.argv.slice(2)], {
    cwd: desktopDir,
    stdio: 'inherit',
    shell: isWin,
    env: { ...process.env, QWRITE_DEV_URL: devUrl },
  });
  electron.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
} catch (err) {
  console.error(err);
  cleanup();
  process.exit(1);
}
