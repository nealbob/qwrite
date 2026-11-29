// QWrite desktop, Electron main process (spike). Supervises the existing server: runs it in a
// utilityProcess on one port per machine (or attaches to a QWrite already there), shows it in a
// window, and in `mcp` mode acts as the stdio MCP forwarder with no window.
import { app, BrowserWindow, Menu, session, shell, utilityProcess } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = app.getAppPath();
const serverDir = path.join(appRoot, 'packages', 'server', 'dist');
const PORT = Number(process.env.QWRITE_PORT || 4777);

// Bundled git (dugite-native): resources/git when packaged, vendor/git-<arch> in dev (scripts/fetch-git.mjs).
// QWRITE_USE_SYSTEM_GIT=1 keeps the git on PATH. The server reads QWRITE_GIT (util.ts programFor).
const bundledGit = [
  path.join(process.resourcesPath ?? '', 'git'),
  path.join(here, '..', 'vendor', `git-${process.arch}`),
].map((d) => path.join(d, 'cmd', process.platform === 'win32' ? 'git.exe' : 'git')).find((p) => fs.existsSync(p));
if (bundledGit && !process.env.QWRITE_USE_SYSTEM_GIT && !process.env.QWRITE_GIT) process.env.QWRITE_GIT = bundledGit;
const ORIGIN = `http://127.0.0.1:${PORT}`;

// argv: packaged `QWrite.exe [args]`; dev `electron stage [args]`.
const args = process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('--') || a === '--mcp');
const mcpMode = args[0] === 'mcp' || args[0] === '--mcp';

const logDir = path.join(app.getPath('userData'), 'logs');
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, mcpMode ? 'mcp.log' : 'main.log');
const log = (...a) => fs.appendFileSync(logFile, `${new Date().toISOString()} ${a.join(' ')}\n`);

async function probe(timeoutMs = 1500) {
  try {
    const r = await fetch(`${ORIGIN}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const j = await r.json();
    return j?.app === 'qwrite' ? j : null;
  } catch {
    return null;
  }
}

if (mcpMode) {
  // `QWrite.exe mcp`: hand off at once to this same executable in plain-Node mode running the
  // server's stdio forwarder (`cli.js mcp`), with our stdio inherited. Running the forwarder in this
  // Electron main process does not work: Chromium starts its GPU and network processes, which clash
  // with a running window's profile, and the process crashes before answering (spike finding).
  app.disableHardwareAcceleration();
  app.setPath('userData', app.getPath('userData') + '-mcp');
  log('mcp mode, port', PORT);
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [path.join(serverDir, 'cli.js'), 'mcp', '--port', String(PORT), ...args.slice(1)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
  });
  child.on('exit', (code) => app.exit(code ?? 0));
  child.on('error', (e) => {
    log('mcp child failed', e?.stack ?? e);
    app.exit(1);
  });
} else {
  startGui();
}

function startGui() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  let win = null;
  let server = null;
  let quitting = false;

  const fileArg = (argv) => argv.slice(app.isPackaged ? 1 : 2).find((a) => /\.(qmd|md)$/i.test(a));

  async function openFile(file) {
    if (!file) return;
    await fetch(`${ORIGIN}/api/fs/open`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ path: path.resolve(file) }) }).catch((e) => log('open failed', e));
  }

  async function ensureServer(file) {
    const running = await probe();
    if (running) {
      log('attaching to running QWrite pid', running.pid);
      if (file) await openFile(file);
      return;
    }
    const cli = path.join(serverDir, 'cli.js');
    const argv = [...(file ? [path.resolve(file)] : []), '--port', String(PORT), '--no-open', '--new'];
    log('starting server', cli, argv.join(' '), 'git:', process.env.QWRITE_GIT ?? 'PATH');
    server = utilityProcess.fork(cli, argv, { stdio: 'pipe', serviceName: 'QWrite server', env: process.env });
    const out = fs.createWriteStream(path.join(logDir, 'server.log'), { flags: 'a' });
    server.stdout?.pipe(out);
    server.stderr?.pipe(out);
    server.on('exit', (code) => {
      log('server exited', code);
      server = null;
      // File > Quit QWrite (POST /api/quit) ends the server: end the app with it.
      if (!quitting) app.quit();
    });
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      if (await probe(800)) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`QWrite server did not start on port ${PORT}`);
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1280,
      height: 900,
      title: 'QWrite',
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(here, 'preload.cjs') },
    });
    const wc = win.webContents;
    // New windows: everything goes to the default browser / app (exports open in Word etc. via the URL).
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => {
      if (!url.startsWith(ORIGIN + '/')) {
        e.preventDefault();
        if (/^https?:/i.test(url)) void shell.openExternal(url);
      }
    });
    // The page's beforeunload refuses to unload while edits are unsaved (after starting a flush).
    // Electron shows no prompt and silently keeps the window open, so give the flush a moment, then close.
    wc.on('will-prevent-unload', (e) => {
      log('unload prevented (unsaved edits): closing after flush');
      setTimeout(() => win && !win.isDestroyed() && win.destroy(), 1500);
    });
    win.on('closed', () => (win = null));
    void win.loadURL(`${ORIGIN}/`);
  }

  app.on('second-instance', (_e, argv) => {
    void openFile(fileArg(argv));
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    } else createWindow();
  });

  app.on('window-all-closed', () => app.quit()); // spike: no tray yet
  app.on('before-quit', () => {
    quitting = true;
    server?.kill();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]) : null);
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
      cb(wc.getURL().startsWith(ORIGIN + '/') && (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write'));
    });
    try {
      await ensureServer(fileArg(process.argv));
      createWindow();
    } catch (e) {
      log('start failed', e?.stack ?? e);
      const { dialog } = await import('electron');
      dialog.showErrorBox('QWrite could not start', String(e?.message ?? e));
      app.quit();
    }
  });
}
