import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { ExportRequest, SaveBlocksRequest, SaveTextRequest, SelectionInfo } from '@qwrite/core';
import { BibService } from './bib.js';
import { DocService } from './doc.js';
import { ExportService } from './export.js';
import { createMcpServer, type AppContext } from './mcp.js';
import { ReviewService } from './review.js';
import { HttpError } from './util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_WEB_DIST = path.resolve(here, '..', '..', 'web', 'dist');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function hostname(h: string): string {
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

const wrap =
  (fn: (req: Request, res: Response) => unknown): RequestHandler =>
  (req, res, next) => {
    Promise.resolve().then(() => fn(req, res)).then((v) => {
      if (v !== undefined && !res.headersSent) res.json(v);
    }, next);
  };

/** Resolve `rel` inside `root`; null if it escapes or touches a dot-file/dir. */
export function safeResolve(root: string, rel: string): string | null {
  if (rel.includes('\0')) return null;
  const segs = rel.split(/[\\/]+/).filter(Boolean);
  if (segs.some((s) => s === '..' || s.startsWith('.'))) return null;
  const abs = path.resolve(root, ...segs);
  const r = path.relative(root, abs);
  if (r.startsWith('..') || path.isAbsolute(r)) return null;
  try {
    const real = fs.realpathSync(abs);
    const realRoot = fs.realpathSync(root);
    const rr = path.relative(realRoot, real);
    if (rr.startsWith('..') || path.isAbsolute(rr)) return null;
  } catch {
    /* missing: let the caller 404 */
  }
  return abs;
}

export interface QwriteApp {
  ctx: AppContext;
  app: express.Express;
  server: http.Server;
  port: number;
  listen(port: number, opts?: { tryNext?: number }): Promise<number>;
  close(): Promise<void>;
}

export async function createQwriteApp(docPath: string, opts: { webDist?: string; watch?: boolean } = {}): Promise<QwriteApp> {
  const doc = await DocService.open(docPath, { watch: opts.watch });
  const review = new ReviewService(doc);
  const bib = new BibService(
    {
      docDir: doc.dir,
      getMeta: () => doc.getMeta(),
      setFrontMatter: (set) => doc.setFrontMatter(set),
      onBibChanged: () => doc.emit({ type: 'bib-changed' }),
    },
    doc.pandoc,
  );
  if (opts.watch !== false) {
    bib.startWatching();
    doc.onEvent((e) => {
      if (e.type === 'doc-changed') void bib.refreshWatch();
    });
  }
  const exporter = new ExportService(doc, review);
  const ctx: AppContext = { doc, review, bib, exporter, selection: { current: null } };
  const webDist = opts.webDist ?? DEFAULT_WEB_DIST;

  const app = express();
  app.disable('x-powered-by');

  // Local only: refuse foreign Host (DNS rebinding) and foreign Origin (CSRF from other sites).
  app.use((req, res, next) => {
    if (!LOCAL_HOSTS.has(hostname(req.headers.host ?? ''))) return void res.status(403).json({ error: 'forbidden host' });
    const origin = req.headers.origin;
    if (origin) {
      try {
        if (!LOCAL_HOSTS.has(hostname(new URL(origin).host))) return void res.status(403).json({ error: 'forbidden origin' });
      } catch {
        return void res.status(403).json({ error: 'forbidden origin' });
      }
    }
    next();
  });
  app.use(express.json({ limit: '50mb' }));

  // ------------------------------------------------------------------ document
  app.get('/api/doc', wrap(() => doc.load()));
  app.put('/api/doc/blocks', wrap((req) => doc.saveBlocks(req.body as SaveBlocksRequest)));
  app.put('/api/doc/text', wrap((req) => doc.saveText(req.body as SaveTextRequest)));
  app.patch('/api/doc/frontmatter', wrap((req) => doc.patchFrontMatter(req.body ?? {})));

  // ------------------------------------------------------------------ changes
  app.get('/api/changes', wrap(() => review.changes()));
  app.post('/api/changes/accept-all', wrap(() => review.acceptAll()));
  app.post('/api/changes/reject-all', wrap(() => review.rejectAll()));
  app.post('/api/changes/:id/accept', wrap((req) => review.accept(req.params.id)));
  app.post('/api/changes/:id/reject', wrap((req) => review.reject(req.params.id)));

  // ------------------------------------------------------------------ comments
  app.post(
    '/api/comments',
    wrap((req) => {
      const b = req.body ?? {};
      if (typeof b.anchorText !== 'string' || typeof b.body !== 'string' || !b.body) throw new HttpError(400, '`anchorText` and `body` are required');
      return doc.addComment({ anchorText: b.anchorText, occurrence: b.occurrence, body: b.body, to: b.to, actor: doc.humanActor() });
    }),
  );
  app.post(
    '/api/comments/:id/reply',
    wrap((req) => {
      if (typeof req.body?.body !== 'string' || !req.body.body) throw new HttpError(400, '`body` is required');
      return doc.replyComment(req.params.id, req.body.body, doc.humanActor());
    }),
  );
  app.post('/api/comments/:id/resolve', wrap((req) => doc.resolveComment(req.params.id, doc.humanActor())));

  // ------------------------------------------------------------------ pandoc snippets
  app.post(
    '/api/pandoc/parse',
    wrap(async (req) => {
      if (typeof req.body?.markdown !== 'string') throw new HttpError(400, '`markdown` is required');
      return { blocks: await doc.pandoc.parse(req.body.markdown) };
    }),
  );
  app.post(
    '/api/pandoc/write',
    wrap(async (req) => {
      if (!Array.isArray(req.body?.blocks)) throw new HttpError(400, '`blocks` is required');
      return { markdown: await doc.pandoc.write(req.body.blocks) };
    }),
  );

  // ------------------------------------------------------------------ bibliography
  app.get('/api/bib', wrap(() => bib.list()));
  app.get(
    '/api/bib/search',
    wrap((req) => bib.search(String(req.query.q ?? ''))),
  );
  app.post(
    '/api/bib',
    wrap(async (req) => {
      if (typeof req.body?.bibtex !== 'string') throw new HttpError(400, '`bibtex` is required');
      return { entries: await bib.add(req.body.bibtex) };
    }),
  );
  app.put(
    '/api/bib/:key',
    wrap(async (req) => {
      if (typeof req.body?.bibtex !== 'string') throw new HttpError(400, '`bibtex` is required');
      return { entries: await bib.update(req.params.key, req.body.bibtex) };
    }),
  );
  app.delete('/api/bib/:key', wrap(async (req) => ({ entries: await bib.remove(req.params.key) })));
  app.post(
    '/api/citations/render',
    wrap((req) => {
      if (!Array.isArray(req.body?.cites)) throw new HttpError(400, '`cites` must be an array');
      return bib.renderCitations(req.body);
    }),
  );

  // ------------------------------------------------------------------ export, selection
  app.post('/api/export', wrap((req) => exporter.export(req.body as ExportRequest)));
  app.post(
    '/api/selection',
    wrap((req) => {
      const s = req.body as SelectionInfo;
      if (!s || typeof s.text !== 'string') throw new HttpError(400, '`text` is required');
      ctx.selection.current = { text: s.text, blockId: s.blockId, blockSource: s.blockSource };
      return { ok: true };
    }),
  );

  // ------------------------------------------------------------------ files
  const sendInside = (root: string, allow?: RegExp): RequestHandler => (req, res) => {
    const rel = String((req.params as Record<string, string>)[0] ?? '');
    const abs = safeResolve(root, rel);
    if (!abs || (allow && !allow.test(abs))) return void res.status(403).json({ error: 'forbidden' });
    res.sendFile(abs, { dotfiles: 'deny' }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
    });
  };
  app.get('/files/*', sendInside(doc.dir));
  app.get('/exports/*', sendInside(doc.dir, /\.(pdf|docx|html)$/i));

  // ------------------------------------------------------------------ MCP (stateless Streamable HTTP)
  app.post('/mcp', async (req, res) => {
    const server = createMcpServer(ctx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: (e as Error).message }, id: null });
    }
  });
  const noSessions: RequestHandler = (_req, res) => {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed (stateless server: use POST)' }, id: null });
  };
  app.get('/mcp', noSessions);
  app.delete('/mcp', noSessions);

  // ------------------------------------------------------------------ web UI
  app.use('/api', (_req, res) => void res.status(404).json({ error: 'unknown API route' }));
  const hasUi = fs.existsSync(path.join(webDist, 'index.html'));
  if (hasUi) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
      if (/^\/(files|exports|mcp|ws)(\/|$)/.test(req.path)) return next();
      res.sendFile(path.join(webDist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .type('html')
        .send(
          '<!doctype html><meta charset="utf-8"><title>qwrite</title><body style="font:16px system-ui;max-width:36em;margin:4em auto">' +
            '<h1>qwrite</h1><p>The web UI is not built yet. Run <code>npm run build -w @qwrite/web</code> and reload.</p>' +
            '<p>The API is running: <a href="/api/doc">/api/doc</a>.</p></body>',
        );
    });
  }

  // ------------------------------------------------------------------ errors
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message });
    const e = err as { status?: number; type?: string; message?: string };
    if (e.type === 'entity.parse.failed') return void res.status(400).json({ error: 'invalid JSON body' });
    if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) return void res.status(e.status).json({ error: e.message ?? 'bad request' });
    console.error('[qwrite]', err);
    res.status(500).json({ error: e.message ?? 'internal error' });
  });

  // ------------------------------------------------------------------ server + websocket
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: (info: { origin: string; req: http.IncomingMessage }) => {
      if (!LOCAL_HOSTS.has(hostname(info.req.headers.host ?? ''))) return false;
      if (info.origin) {
        try {
          return LOCAL_HOSTS.has(hostname(new URL(info.origin).host));
        } catch {
          return false;
        }
      }
      return true;
    },
  });
  const clients = new Set<WebSocket>();
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('error', () => clients.delete(ws));
  });
  const off = doc.onEvent((e) => {
    const msg = JSON.stringify(e);
    for (const c of clients) if (c.readyState === c.OPEN) c.send(msg);
  });

  const qw: QwriteApp = {
    ctx,
    app,
    server,
    port: 0,
    listen: (port, o = {}) =>
      new Promise<number>((resolve, reject) => {
        let attempt = 0;
        const tryListen = (p: number) => {
          const onError = (e: NodeJS.ErrnoException) => {
            if (e.code === 'EADDRINUSE' && attempt < (o.tryNext ?? 0)) {
              attempt++;
              tryListen(p + 1);
            } else reject(e);
          };
          server.once('error', onError);
          server.listen(p, '127.0.0.1', () => {
            server.off('error', onError);
            qw.port = (server.address() as { port: number }).port;
            resolve(qw.port);
          });
        };
        tryListen(port);
      }),
    close: async () => {
      off();
      for (const c of clients) c.terminate();
      wss.close();
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections?.();
      });
      await bib.close();
      await doc.close();
    },
  };
  return qw;
}
