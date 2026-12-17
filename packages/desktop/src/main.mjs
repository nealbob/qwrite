// QWrite desktop, Electron main process. Supervises the existing server: runs it in a
// utilityProcess on one port per machine (or attaches to a QWrite already there), shows it in a
// window, keeps running in the tray when the window is closed so agents can keep working, and in
// `mcp` mode hands off to the server's stdio MCP forwarder. See docs/ELECTRON_PLAN.md.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, session, shell, Tray, utilityProcess } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = app.getAppPath();
const serverDir = path.join(appRoot, 'packages', 'server', 'dist');
const PORT = Number(process.env.QWRITE_PORT || 4777);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DEV_URL = process.env.QWRITE_DEV_URL?.replace(/\/+$/, '') || '';
const UI_ORIGIN = DEV_URL || ORIGIN;

// Bundled git (dugite-native): resources/git when packaged, vendor/git-<arch> in dev (scripts/fetch-git.mjs).
// Prefer system git when installed on PATH so users inherit Git Credential Manager / OS keychain / SSH config;
// fall back to bundled git when no system git is installed (or when QWRITE_USE_BUNDLED_GIT=1).
const hasSystemGit = (() => {
  const names = process.platform === 'win32' ? ['git.exe', 'git.cmd'] : ['git'];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      try {
        if (fs.statSync(path.join(dir, n)).isFile()) return true;
      } catch {}
    }
  }
  return false;
})();
const bundledGit = [
  path.join(process.resourcesPath ?? '', 'git'),
  path.join(here, '..', 'vendor', `git-${process.arch}`),
].map((d) => path.join(d, 'cmd', process.platform === 'win32' ? 'git.exe' : 'git')).find((p) => fs.existsSync(p));
if (
  bundledGit &&
  !process.env.QWRITE_USE_SYSTEM_GIT &&
  !process.env.QWRITE_GIT &&
  (process.env.QWRITE_USE_BUNDLED_GIT || !hasSystemGit)
) {
  process.env.QWRITE_GIT = bundledGit;
}

// argv: packaged `QWrite.exe [args]`; dev `electron stage [args]`.
const userArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2);
const args = userArgs(process.argv);
const mcpMode = args[0] === 'mcp' || args[0] === '--mcp';

const logDir = path.join(app.getPath('userData'), 'logs');
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, mcpMode ? 'mcp.log' : 'main.log');
const log = (...a) => fs.appendFileSync(logFile, `${new Date().toISOString()} ${a.map(String).join(' ')}\n`);

async function probe(timeoutMs = 1500) {
  try {
    const r = await fetch(`${ORIGIN}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const j = await r.json();
    return j?.app === 'qwrite' ? j : null;
  } catch {
    return null;
  }
}

const post = (route, body = {}) =>
  fetch(`${ORIGIN}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) });

if (mcpMode) runMcp();
else startGui();

/**
 * `QWrite.exe mcp`: hand off at once to this same executable in plain-Node mode running the server's
 * stdio forwarder (`cli.js mcp`), with our stdio inherited. Running the forwarder in this Electron main
 * process does not work: Chromium starts its GPU and network processes, which clash with a running
 * window's profile, and the process crashes before answering (spike finding). If no QWrite is
 * running, the forwarder starts this app in the tray (QWRITE_DESKTOP_EXE, server/src/launch.ts).
 */
async function runMcp() {
  app.disableHardwareAcceleration();
  app.setPath('userData', app.getPath('userData') + '-mcp');
  log('mcp mode, port', PORT);
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [path.join(serverDir, 'cli.js'), 'mcp', '--port', String(PORT), ...args.slice(1)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', QWRITE_DESKTOP_EXE: process.execPath },
    windowsHide: true,
  });
  child.on('exit', (code) => app.exit(code ?? 0));
  child.on('error', (e) => {
    log('mcp child failed', e?.stack ?? e);
    app.exit(1);
  });
}

function startGui() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.setAppUserModelId('org.qwrite.desktop');

  /** @type {BrowserWindow | null} */
  let win = null;
  /** @type {Tray | null} */
  let tray = null;
  /** The server we started (null when attached to a QWrite that was already running). */
  let server = null;
  let quitting = false;
  let hiding = false;
  let restarts = [];
  let attachedWatch = null;
  let docPoll = null;

  // ---------------------------------------------------------------- small persisted state
  const stateFile = path.join(app.getPath('userData'), 'desktop-state.json');
  const readState = () => {
    try {
      return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    } catch {
      return {};
    }
  };
  const writeState = (patch) => {
    try {
      fs.writeFileSync(stateFile, JSON.stringify({ ...readState(), ...patch }, null, 2));
    } catch (e) {
      log('state write failed', e);
    }
  };

  const fileArg = (argv) => userArgs(argv).find((a) => /\.(qmd|md)$/i.test(a));
  const background = args.includes('--background');

  async function openFile(file) {
    if (!file) return;
    try {
      const r = await post('/api/fs/open', { path: path.resolve(file) });
      if (!r.ok) log('open failed', r.status, await r.text());
    } catch (e) {
      log('open failed', e);
    }
  }

  // ---------------------------------------------------------------- server
  function forkServer(file) {
    const cli = path.join(serverDir, 'cli.js');
    const argv = [...(file ? [path.resolve(file)] : []), '--port', String(PORT), '--no-open', '--new'];
    log('starting server', cli, argv.join(' '), 'git:', process.env.QWRITE_GIT ?? 'PATH');
    const serverEnv = { ...process.env, ...(app.isPackaged ? { QWRITE_DESKTOP_EXE: process.execPath } : {}) };
    const child = utilityProcess.fork(cli, argv, { stdio: 'pipe', serviceName: 'QWrite server', env: serverEnv });
    const out = fs.createWriteStream(path.join(logDir, 'server.log'), { flags: 'a' });
    child.stdout?.pipe(out);
    child.stderr?.pipe(out);
    child.on('exit', (code) => {
      log('server exited', code);
      if (server === child) server = null;
      if (quitting) return;
      // Exit 0 is a deliberate stop (File > Quit in a browser tab, `qwrite stop`): end the app too.
      if (code === 0) return void quitNow();
      // A crash: start it again (at most 3 times a minute), on the document it had open.
      const now = Date.now();
      restarts = restarts.filter((t) => now - t < 60000).concat(now);
      if (restarts.length > 3) {
        dialog.showErrorBox('QWrite stopped', `The QWrite server keeps stopping (exit code ${code}). See the logs in ${logDir}.`);
        return void quitNow();
      }
      void (async () => {
        try {
          await waitForServer(forkServer(readState().document ?? null));
          win?.webContents.reload();
        } catch (e) {
          log('restart failed', e);
        }
      })();
    });
    server = child;
    return child;
  }

  async function waitForServer(child, timeoutMs = 20000) {
    let exited = false;
    child?.once?.('exit', () => (exited = true));
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await probe(800)) return;
      if (exited) throw new Error('the QWrite server stopped while starting; see the logs');
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`QWrite server did not start on port ${PORT}`);
  }

  async function ensureServer(file) {
    const running = await probe();
    if (running) {
      // A QWrite started from the command line (or an older desktop run): use it.
      log('attaching to running QWrite pid', running.pid);
      if (file) await openFile(file);
      watchAttached();
      return;
    }
    await waitForServer(forkServer(file));
  }

  /** When attached to a server we did not start, end with it (it was stopped deliberately). */
  function watchAttached() {
    attachedWatch = setInterval(async () => {
      if (quitting || server) return;
      if (!(await probe(1500)) && !(await probe(1500))) {
        log('attached QWrite went away');
        quitNow();
      }
    }, 5000);
  }

  // Remember the open document, so a crashed server restarts on it.
  docPoll = setInterval(async () => {
    const h = await probe(1000);
    if (h) {
      if (h.document !== readState().document) writeState({ document: h.document });
      tray?.setToolTip(h.document ? `QWrite: ${path.basename(h.document)}` : 'QWrite');
    }
  }, 5000);
  docPoll.unref?.();

  // ---------------------------------------------------------------- saving before hide / quit
  let flushWaiters = new Set();
  ipcMain.on('qwrite:flushed', () => {
    const cur = [...flushWaiters];
    flushWaiters.clear();
    for (const w of cur) w();
  });
  /** Asks the page to save pending edits and waits for it (at most 8 s). */
  function flushPage() {
    if (!win || win.isDestroyed()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        flushWaiters.delete(done);
        resolve();
      };
      const t = setTimeout(() => {
        log('flush timed out');
        done();
      }, 8000);
      flushWaiters.add(done);
      win.webContents.send('qwrite:flush');
    });
  }

  /** Quit everything: save, stop the server (ours, or the one we attached to), close. */
  async function quitAll() {
    if (quitting) return;
    quitting = true;
    await flushPage();
    try {
      await post('/api/quit');
    } catch {
      /* already gone */
    }
    if (server) {
      const s = server;
      await new Promise((r) => {
        const t = setTimeout(() => {
          s.kill();
          r();
        }, 5000);
        s.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
    quitNow();
  }

  function quitNow() {
    quitting = true;
    clearInterval(attachedWatch);
    clearInterval(docPoll);
    server?.kill();
    app.exit(0);
  }

  // ---------------------------------------------------------------- window
  function windowBounds() {
    const b = readState().bounds;
    if (!b) return { width: 1280, height: 900 };
    const area = screen.getDisplayMatching(b).workArea;
    const visible = b.x < area.x + area.width - 100 && b.y < area.y + area.height - 100 && b.x + b.width > area.x + 100 && b.y > area.y - 20;
    return visible ? b : { width: b.width, height: b.height };
  }

  function showWindow() {
    hiding = false;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
    const b = windowBounds();
    win = new BrowserWindow({
      ...b,
      title: 'QWrite',
      show: false,
      autoHideMenuBar: true,
      icon: iconPath(),
      // On Windows the page draws the title bar (logo, menus, document name), so the logo
      // sits clear of the screen edge; Windows keeps only its window buttons, laid over the
      // page's top bar in its colours (--qw-pane, --qw-ink). The bar's own height is 40px.
      ...(process.platform === 'win32'
        ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#f7f8fa', symbolColor: '#1a1d23', height: 40 } }
        : {}),
      // plugins: Chromium's PDF viewer, for the proof pane's PDF and Word proofs.
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, plugins: true, preload: path.join(here, 'preload.cjs') },
    });
    if (readState().maximized) win.maximize();
    win.once('ready-to-show', () => win?.show());
    const wc = win.webContents;
    // New windows: everything goes to the default browser.
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => {
      if (!url.startsWith(ORIGIN + '/') && !url.startsWith(UI_ORIGIN + '/')) {
        e.preventDefault();
        if (/^https?:/i.test(url)) void shell.openExternal(url);
      }
    });
    // Zoom is the page's (see the web app's ui/zoom.ts): no pinch zoom of the whole window.
    void wc.setVisualZoomLevelLimits(1, 1);
    // Right-click: the page draws its own menu (web app: ui/ContextMenu.tsx). Electron shows none of
    // its own; pass the page what only it knows: the misspelled word and the spelling suggestions.
    wc.on('context-menu', (_e, p) => {
      wc.send('qwrite:context-menu', {
        x: p.x,
        y: p.y,
        misspelledWord: p.misspelledWord,
        suggestions: p.dictionarySuggestions,
        isEditable: p.isEditable,
        selectionText: p.selectionText,
        editFlags: p.editFlags,
      });
    });
    // The page saves through qwrite:flush before we unload it; never let beforeunload block a quit.
    wc.on('will-prevent-unload', (e) => e.preventDefault());

    const saveBounds = () => {
      if (!win || win.isDestroyed() || win.isMinimized()) return;
      writeState(win.isMaximized() ? { maximized: true } : { maximized: false, bounds: win.getBounds() });
    };
    let t = null;
    const later = () => {
      clearTimeout(t);
      t = setTimeout(saveBounds, 500);
    };
    win.on('resize', later);
    win.on('move', later);
    // Closing the window keeps QWrite running in the tray, so agents can keep working.
    win.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      saveBounds();
      hiding = true;
      void flushPage().then(() => {
        if (hiding && !quitting && win && !win.isDestroyed()) win.hide();
      });
      if (!readState().trayNoticeShown && tray) {
        writeState({ trayNoticeShown: true });
        tray.displayBalloon?.({
          title: 'QWrite is still running',
          content: 'AI agents can keep working on your document. Open QWrite or quit it from this icon.',
          iconType: 'info',
        });
      }
    });
    win.on('closed', () => (win = null));
    void win.loadURL(`${UI_ORIGIN}/`);
  }

  // ---------------------------------------------------------------- tray
  function iconPath() {
    // Windows picks the size it needs from the .ico (16px at 100% scaling, 24px at 150%, ...).
    // Win32 LoadImage cannot read inside app.asar, so on Windows use the unpacked .ico when packaged.
    if (process.platform === 'win32') {
      const ico = path.join(appRoot, 'packages', 'web', 'dist', 'qwrite.ico');
      if (!app.isPackaged) return ico;
      const unpacked = ico.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
      if (fs.existsSync(unpacked)) return unpacked;
    }
    return path.join(appRoot, 'packages', 'web', 'dist', 'favicon.png');
  }
  function createTray() {
    const p = iconPath();
    const img = nativeImage.createFromPath(p);
    const sized = process.platform === 'win32' && p.endsWith('.ico') ? p : img.resize({ width: 16, height: 16 });
    tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : sized);
    tray.setToolTip('QWrite');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open QWrite', click: showWindow },
        { type: 'separator' },
        { label: 'Quit QWrite', click: () => void quitAll() },
      ]),
    );
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
  }

  // ---------------------------------------------------------------- bridge (preload.cjs)
  ipcMain.handle('qwrite:pick', async (e, opts) => {
    const parent = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const o = { title: opts?.title, defaultPath: opts?.defaultPath, filters: opts?.filters, buttonLabel: opts?.buttonLabel || undefined };
    // 'save': a file name to write; also a new document (or a copy), whose name becomes its folder's: the
    // save dialog asks for a place and a name in one step, without making the folder first.
    if (opts?.kind === 'save') {
      const r = await dialog.showSaveDialog(parent, { ...o, nameFieldLabel: opts?.nameFieldLabel || undefined, properties: ['showOverwriteConfirmation', 'createDirectory'] });
      return r.canceled ? null : (r.filePath ?? null);
    }
    // 'openFolder': an existing folder (File > Open chooses a document's folder); 'folder': one that may be made here.
    const properties = opts?.kind === 'openFolder' ? ['openDirectory'] : opts?.kind === 'folder' ? ['openDirectory', 'createDirectory', 'promptToCreate'] : ['openFile'];
    const r = await dialog.showOpenDialog(parent, { ...o, properties });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  /** Only non-executable document, export, and image files may be opened with the OS default app. */
  const SAFE_OPEN_EXT = /\.(pdf|docx|pptx|xlsx|html?|qmd|md|txt|csv|bib|csl|yml|yaml|json|png|jpe?g|gif|svg|webp)$/i;
  ipcMain.handle('qwrite:openPath', async (_e, p) => {
    const s = typeof p === 'string' ? p.trim() : '';
    if (!s || s.includes('\0') || !path.isAbsolute(s) || /^(\\\\|\/\/)/.test(s) || !SAFE_OPEN_EXT.test(s)) {
      throw new Error('Only local document, export, or image files can be opened');
    }
    const err = await shell.openPath(path.resolve(s));
    if (err) throw new Error(err);
  });
  ipcMain.on('qwrite:quit', () => void quitAll());
  // Present: the proof's HTML page full screen, on another display when there is one: a deck's Reveal.js slides
  // (its presenter view, opened with S, then stays on this one) or a document's plain HTML ("Reading view").
  // Esc ends it. The S key is the page's own (Reveal.js), so a plain page ignores it. Only the server's own proof files are shown.
  ipcMain.handle('qwrite:present', async (e, url) => {
    const u = String(url);
    if (!u.startsWith(`${ORIGIN}/api/proof/file?`)) throw new Error('not a proof page');
    const parent = BrowserWindow.fromWebContents(e.sender);
    const here = parent ? screen.getDisplayMatching(parent.getBounds()) : screen.getPrimaryDisplay();
    const other = screen.getAllDisplays().find((d) => d.id !== here.id) ?? here;
    const show = new BrowserWindow({
      ...other.bounds,
      fullscreen: true,
      autoHideMenuBar: true,
      backgroundColor: '#000000',
      title: 'QWrite: slides',
      icon: iconPath(),
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    show.setMenu(null);
    // Reveal.js's presenter view opens about:blank and writes into it; links go to the browser.
    show.webContents.setWindowOpenHandler(({ url: to }) => {
      if (to === 'about:blank' || to.startsWith(`${ORIGIN}/api/proof/file?`)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            autoHideMenuBar: true,
            x: here.bounds.x + 40,
            y: here.bounds.y + 40,
            width: Math.min(1280, here.bounds.width - 80),
            height: Math.min(800, here.bounds.height - 80),
            webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
          },
        };
      }
      if (/^https?:/i.test(to)) void shell.openExternal(to);
      return { action: 'deny' };
    });
    show.webContents.on('before-input-event', (ev, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        ev.preventDefault();
        show.close();
      }
    });
    // The page's "pdf" / "docx" links: export, and open the file in its own app (this window has no PDF viewer).
    // All other external navigations are blocked and handed to the default browser.
    show.webContents.on('will-navigate', (ev, to) => {
      if (to.startsWith(`${ORIGIN}/api/proof/file?`)) return;
      ev.preventDefault();
      if (!to.startsWith(`${ORIGIN}/api/proof/export?`)) {
        if (/^https?:/i.test(to)) void shell.openExternal(to);
        return;
      }
      void (async () => {
        try {
          const r = await (await post('/api/export', { format: new URL(to).searchParams.get('format') })).json();
          if (!r.ok || !r.outputPath) throw new Error(r.log || r.error || 'Export failed.');
          const err = await shell.openPath(r.outputPath);
          if (err) throw new Error(err);
          if (!show.isDestroyed()) show.close();
        } catch (e) {
          dialog.showErrorBox('Export failed', String(e?.message ?? e).slice(-2000));
        }
      })();
    });
    await show.loadURL(u);
  });
  // Right-click menu actions on the focused element (clipboard, spelling).
  const EDIT = new Set(['cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll']);
  ipcMain.on('qwrite:edit', (e, cmd) => {
    if (EDIT.has(cmd)) e.sender[cmd]();
  });
  ipcMain.on('qwrite:replaceMisspelling', (e, word) => typeof word === 'string' && e.sender.replaceMisspelling(word));
  ipcMain.on('qwrite:addToDictionary', (e, word) => typeof word === 'string' && word && e.sender.session.addWordToSpellCheckerDictionary(word));
  ipcMain.on('qwrite:titlebar', (e, opts) => {
    if (process.platform !== 'win32' || !opts || typeof opts !== 'object') return;
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w || w.isDestroyed()) return;
    const color = typeof opts.color === 'string' && /^#[0-9a-f]{6}$/i.test(opts.color) ? opts.color : undefined;
    const symbolColor = typeof opts.symbolColor === 'string' && /^#[0-9a-f]{6}$/i.test(opts.symbolColor) ? opts.symbolColor : undefined;
    if (color || symbolColor) {
      w.setTitleBarOverlay?.({ ...(color ? { color } : {}), ...(symbolColor ? { symbolColor } : {}), height: 40 });
    }
  });

  // ---------------------------------------------------------------- lifecycle
  app.on('second-instance', (_e, argv) => {
    const file = fileArg(argv);
    void openFile(file);
    // A second `--background` start (an agent) does not pop the window up.
    if (file || !userArgs(argv).includes('--background')) showWindow();
  });
  // Windows are hidden, never closed, except when quitting: stay alive in the tray.
  app.on('window-all-closed', () => {});
  app.on('before-quit', (e) => {
    // Logoff / shutdown / an OS quit: save and stop the server first.
    if (quitting) return;
    e.preventDefault();
    void quitAll();
  });

  app.whenReady().then(async () => {
    // macOS View menu without the zoom items: the page handles Cmd+= / Cmd+- / Cmd+0 itself
    // (page zoom in Visual mode, font size in Source mode), and the menu would take the keys first.
    const viewMenu = { label: 'View', submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] };
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, viewMenu, { role: 'windowMenu' }]) : null);
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
      const url = wc.getURL();
      cb((url.startsWith(ORIGIN + '/') || url.startsWith(UI_ORIGIN + '/')) && (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write'));
    });
    createTray();
    try {
      await ensureServer(fileArg(process.argv));
      if (!background) showWindow();
    } catch (e) {
      log('start failed', e?.stack ?? e);
      dialog.showErrorBox('QWrite could not start', String(e?.message ?? e));
      quitNow();
    }
  });
}
