#!/usr/bin/env node
import path from 'node:path';
import { createQwriteApp } from './app.js';
import { runStdioForwarder } from './mcp.js';
import { appUrl, buildStamp, openBrowser, openInApp, probe, quitApp, startDetached, stopApp } from './launch.js';

const USAGE = `qwrite [file.qmd] [--port 4777] [--no-open] [--background] [--new]
qwrite mcp [--port 4777] [--author "Name"]
qwrite stop [--port 4777]
qwrite template <folder>...

  <file.qmd>   start the editor for this document (created if missing).
               Without a file the app starts on a start screen (New, Open, recent).
               If qwrite is already running, that app is used: the document is
               opened in it and the browser brought up.
  mcp          run a stdio MCP server forwarding to the qwrite app, which is
               started in the background if it is not running
  stop         stop the running qwrite app
  template     regenerate the template files (reference.docx, Typst, _brand.yml,
               _extension.yml) in each folder from its qwrite-template.yml
  --port N     port to use (default 4777)
  --background start the app without a console (it keeps running; \`qwrite stop\`
               or File > Quit stops it)
  --new        always start a new app, even if one is running (next free port)
  --author X   (mcp) author name for this client's edits; default: the
               launching MCP client's own name (e.g. Claude Code)
  --no-open    do not open the browser
`;

function parse(argv: string[]) {
  const o = { positional: [] as string[], port: 4777, open: true, help: false, portGiven: false, background: false, fresh: false, author: undefined as string | undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') {
      o.port = Number(argv[++i]);
      o.portGiven = true;
    } else if (a.startsWith('--port=')) {
      o.port = Number(a.slice(7));
      o.portGiven = true;
    } else if (a === '--author') o.author = argv[++i];
    else if (a.startsWith('--author=')) o.author = a.slice(9);
    else if (a === '--no-open') o.open = false;
    else if (a === '--background') o.background = true;
    else if (a === '--new') o.fresh = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else o.positional.push(a);
  }
  return o;
}

async function main() {
  const o = parse(process.argv.slice(2));
  if (o.help || !Number.isInteger(o.port) || o.port < 0) {
    process.stdout.write(USAGE);
    process.exit(o.help ? 0 : 1);
  }
  if (o.positional[0] === 'mcp') {
    await runStdioForwarder(o.port, { author: o.author });
    return;
  }
  if (o.positional[0] === 'template') {
    const dirs = o.positional.slice(1);
    if (!dirs.length) throw new Error('usage: qwrite template <folder with qwrite-template.yml>...');
    const { generateTemplate } = await import('./template.js');
    for (const d of dirs) {
      const r = await generateTemplate(path.resolve(d));
      for (const w of r.warnings) console.warn(`qwrite: ${d}: warning: ${w}`);
      console.log(`qwrite: ${r.dir}: ${r.written.length ? `wrote ${r.written.join(', ')}` : 'up to date'}`);
    }
    return;
  }
  if (o.positional[0] === 'stop') {
    if (!(await probe(o.port))) return void console.log(`qwrite: nothing is running on port ${o.port}`);
    await quitApp(o.port);
    console.log('qwrite: stopped');
    return;
  }
  // `npm run dev -w` runs with the package folder as cwd: resolve relative paths against where npm was invoked.
  const fromNpm = process.env.npm_lifecycle_event === 'dev' || process.env.npm_lifecycle_event === 'start';
  const target = o.positional[0] ? path.resolve(fromNpm && process.env.INIT_CWD ? process.env.INIT_CWD : process.cwd(), o.positional[0]) : null;
  // One app per machine: a second `qwrite` hands its document to the running one. Not for `npm run dev`
  // (a development server beside the installed app) or `--new`.
  let file = target;
  if (!o.fresh && process.env.npm_lifecycle_event !== 'dev') {
    let running = await probe(o.port);
    if (running && running.build !== buildStamp()) {
      // qwrite was rebuilt or updated since that app started: restart it on the same document.
      console.log('qwrite: the running app is older than the installed code; restarting it');
      if (!(await stopApp(o.port))) throw new Error(`the old QWrite on port ${o.port} did not stop; use File > Quit QWrite and try again`);
      file ??= running.document;
      running = null;
    }
    if (running || o.background) {
      if (running && file) await openInApp(o.port, file);
      else if (!running) await startDetached(o.port, file);
      console.log(`qwrite: ${running ? 'already running' : 'started in the background'} at ${appUrl(o.port)}`);
      if (o.open) await openBrowser(o.port);
      return;
    }
  }
  const qw = await createQwriteApp(file);
  const port = await qw.listen(o.port, { tryNext: o.portGiven ? 0 : 20 });
  const url = `http://127.0.0.1:${port}/`;
  console.log(`qwrite: ${file ? `editing ${file}` : "no document open (start screen)"}
qwrite: ${url}   (MCP: ${url}mcp)`);
  if (o.open) {
    try {
      const { default: open } = await import('open');
      await open(url);
    } catch {
      /* no browser: the URL is printed above */
    }
  }
  const stop = async () => {
    await qw.close();
    process.exit(0);
  };
  qw.onQuit = () => void stop();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error(`qwrite: ${(e as Error).message}`);
  process.exit(1);
});
