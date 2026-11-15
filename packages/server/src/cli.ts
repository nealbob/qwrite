#!/usr/bin/env node
import path from 'node:path';
import { createQwriteApp } from './app.js';
import { runStdioForwarder } from './mcp.js';

const USAGE = `qwrite [file.qmd] [--port 4777] [--no-open]
qwrite mcp [--port 4777] [--author "Name"]

  <file.qmd>   start the editor for this document (created if missing).
               Without a file the app starts on a start screen (New, Open, recent).
  mcp          run a stdio MCP server forwarding to a running qwrite app
  --port N     port to use (default 4777)
  --author X   (mcp) author name for this client's edits; default: the
               launching MCP client's own name (e.g. Claude Code)
  --no-open    do not open the browser
`;

function parse(argv: string[]) {
  const o = { positional: [] as string[], port: 4777, open: true, help: false, portGiven: false, author: undefined as string | undefined };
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
  // `npm run dev -w` runs with the package folder as cwd: resolve relative paths against where npm was invoked.
  const fromNpm = process.env.npm_lifecycle_event === 'dev' || process.env.npm_lifecycle_event === 'start';
  const file = o.positional[0] ? path.resolve(fromNpm && process.env.INIT_CWD ? process.env.INIT_CWD : process.cwd(), o.positional[0]) : null;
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
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error(`qwrite: ${(e as Error).message}`);
  process.exit(1);
});
