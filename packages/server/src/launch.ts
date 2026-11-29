/**
 * One qwrite per machine: finding a running app, starting one in the background, opening the browser.
 * Used by the CLI (a second `qwrite` reuses the running app) and by `qwrite mcp` (starts the app when
 * the MCP client is launched before it).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Health {
  app: 'qwrite';
  pid: number;
  /** Absolute path of the open document, or null on the start screen. */
  document: string | null;
  /** Browser tabs connected to the app. */
  viewers: number;
  /** Fingerprint of the code the app started with (see buildStamp); absent from apps older than it. */
  build?: string;
}

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Fingerprint of the installed code as it is on disk now: names, sizes and times of the server's and
 * core's compiled files and the web UI's index (which names its hashed bundles). The app takes it at
 * start-up; when a later launch finds a different one, the running app is older than the code and is
 * restarted (a rebuild or update while it runs would otherwise leave the old server behind a new UI).
 */
export function buildStamp(): string {
  const h = createHash('sha1');
  const add = (dir: string, only?: (name: string) => boolean) => {
    let names: string[];
    try {
      names = fs.readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (only && !only(n)) continue;
      try {
        const st = fs.statSync(path.join(dir, n));
        if (st.isFile()) h.update(`${dir}|${n}|${st.size}|${Math.round(st.mtimeMs)}
`);
      } catch {
        /* vanished */
      }
    }
  };
  const js = (n: string) => n.endsWith('.js') || n.endsWith('.ts');
  add(here, js);
  add(path.resolve(here, '..', '..', 'core', 'dist'), js);
  add(path.resolve(here, '..', '..', 'web', 'dist'), (n) => n === 'index.html');
  return h.digest('hex').slice(0, 16);
}

export const appUrl = (port: number): string => `http://127.0.0.1:${port}/`;

/** The qwrite app listening on `port`, or null (nothing there, or something that is not qwrite). */
export async function probe(port: number, timeoutMs = 1500): Promise<Health | null> {
  try {
    const res = await fetch(`${appUrl(port)}api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const j = (await res.json()) as Partial<Health>;
    return j && j.app === 'qwrite'
      ? { app: 'qwrite', pid: Number(j.pid) || 0, document: j.document ?? null, viewers: Number(j.viewers) || 0, build: typeof j.build === 'string' ? j.build : undefined }
      : null;
  } catch {
    return null;
  }
}

async function post(port: number, route: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${appUrl(port)}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const j = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(j.error ?? `${route} answered ${res.status}`);
  return j;
}

export const openInApp = (port: number, file: string): Promise<unknown> => post(port, 'api/fs/open', { path: file });
export const quitApp = (port: number): Promise<unknown> => post(port, 'api/quit');

/** Asks the app on `port` to quit and waits until the port is free. False if it is still answering. */
export async function stopApp(port: number, timeoutMs = 10000): Promise<boolean> {
  await quitApp(port);
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (!(await probe(port, 500))) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/**
 * Starts the app as a detached process with no window (it outlives this process) and waits until it
 * answers. Resolves with its health, or throws when it does not come up.
 */
export async function startDetached(port: number, file: string | null, timeoutMs = 20000): Promise<Health> {
  // Inside the desktop app (`QWrite.exe mcp` sets QWRITE_DESKTOP_EXE), start the app itself in the
  // tray, without a window, rather than a bare server: one kind of running QWrite.
  const desktopExe = process.env.QWRITE_DESKTOP_EXE;
  let child;
  if (desktopExe) {
    const env: NodeJS.ProcessEnv = { ...process.env, QWRITE_PORT: String(port) };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.QWRITE_DESKTOP_EXE;
    child = spawn(desktopExe, ['--background', ...(file ? [file] : [])], { detached: true, stdio: 'ignore', windowsHide: true, env });
  } else {
    const cli = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './cli.ts' : './cli.js', import.meta.url));
    const args = [...process.execArgv, cli, ...(file ? [file] : []), '--port', String(port), '--no-open', '--new'];
    child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true });
  }
  let failed: string | null = null;
  child.once('error', (e) => (failed = e.message));
  child.once('exit', (code) => (failed = `the QWrite app exited at once (code ${code})`));
  child.unref();
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const h = await probe(port, 800);
    if (h) return h;
    if (failed) throw new Error(failed);
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`the QWrite app did not start on port ${port} within ${Math.round(timeoutMs / 1000)} s`);
}

/** The running app, started first if there is none. */
export async function ensureApp(port: number, file: string | null = null): Promise<Health> {
  return (await probe(port)) ?? (await startDetached(port, file));
}

export async function openBrowser(port: number): Promise<void> {
  try {
    const { default: open } = await import('open');
    await open(appUrl(port));
  } catch {
    /* no browser: the caller prints the URL */
  }
}
