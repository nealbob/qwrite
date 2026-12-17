import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { ApplyTemplateResponse, ExportRequest, SaveBlocksRequest, SaveTextRequest, SelectionInfo, ServerEvent } from '@qwrite/core';
import { BibService, scanBibtex } from './bib.js';
import { AssetWatcher, referencedImages } from './assets.js';
import { DocService } from './doc.js';
import { ExportService } from './export.js';
import { referenceDocFor } from './refdoc.js';
import {
  copyMissingTemplates,
  createTemplate,
  findExtensionDir,
  formatWithoutTemplate,
  formatWithTemplate,
  generateTemplate,
  installTemplate,
  isAllowedTemplateDir,
  isSafeTemplateName,
  listFonts,
  listTemplates,
  makeTemplateThumbnail,
  templateThumbnail,
  DEFAULT_TEMPLATE,
  installStyles,
  prepareFromTemplate,
  sourceTemplateDir,
  STYLES_NAME,
  withStyleFormats,
  readSpecFile,
  resetStyles,
  saveSpec,
  SPEC_FILE,
  templateStatus,
} from './template.js';
import { copyDocumentFolder, ensureRepository, gatherDocument, isDocumentFolder, openTarget, placeInFolder, placeNewDocument, recentLabel } from './docfolder.js';
import { applyTemplate } from './applyTemplate.js';
import { moveToOwnFolder } from './moveDocument.js';
import { PictureService } from './pictures.js';
import { saveDocumentAsTemplate } from './saveTemplate.js';
import { findDocxConverter, ProofService } from './proof.js';
import { recentCards, recentThumb } from './gallery.js';
import { McpClients, clientDisplayName, createMcpServer, requestAuthor, type AppContext, type McpClientInfo } from './mcp.js';
import { ReviewService } from './review.js';
import { StatsService } from './stats.js';
import { RepoService, cloneRepo } from './repo.js';
import { GitAuthService } from './gitAuth.js';
import { ThumbService } from './thumbs.js';
import { checkCreatable, checkOpenable, listDir, newDocText, RecentStore, revealInFolder, saveReport } from './fs.js';
import { GUIDE_FILENAME, prepareGuideCopy, seedGuideDemo } from './guide.js';
import { HttpError, lazy } from './util.js';
import { buildStamp } from './launch.js';
import { MemoryService } from './memory.js';
import { cleanContext } from '@qwrite/core';
import { osFullName, readProfile, writeProfile } from './profile.js';
import { ZoteroService, importZoteroItems, refreshZoteroEntries, saveAddedToZotero } from './zotero.js';
import { ToolsService } from './tools.js';
import { connectAiClient, detectAiClients } from './aiClients.js';
import { AiConfigService } from './aiConfig.js';
import { isApiRunnerId } from './aiKeys.js';
import { fetchProviderModels } from './aiApiRunner.js';
import { AiRunnerService } from './aiRunner.js';
import { computeConsolidationStatus } from './consolidation.js';
import type { AiApiRunnerId, AiClientId, AiRunnerMode } from '@qwrite/core';

const here = path.dirname(fileURLToPath(import.meta.url));
/** The code this process started with (a later launch compares it with the code on disk). */
const BUILD = buildStamp();

export const DEFAULT_WEB_DIST = path.resolve(here, '..', '..', 'web', 'dist');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/** In dev (`tsx`), the Vite server on 5173 proxies to us; in production builds only our own port is allowed. */
const DEV_ORIGIN_PORTS = import.meta.url.endsWith('.ts') ? new Set(['5173']) : new Set<string>();

function hostname(h: string): string {
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

function allowedOrigin(origin: string, port: number): boolean {
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:') return false;
    if (!LOCAL_HOSTS.has(hostname(u.host))) return false;
    if (port <= 0) return true;
    const p = u.port || '80';
    return p === String(port) || DEV_ORIGIN_PORTS.has(p);
  } catch {
    return false;
  }
}

/** Local image paths referenced in markdown, HTML, slide attributes or front matter (for `/files-outside`). */
function allowedOutsidePaths(docDir: string, text: string, meta: Record<string, unknown>): Set<string> {
  const norm = (p: string) => {
    const abs = path.resolve(docDir, p);
    return process.platform === 'win32' ? abs.toLowerCase() : abs;
  };
  const out = new Set<string>();
  const add = (raw: string) => {
    const p = raw.trim().replace(/^<|>$/g, '').split(/[?#]/)[0];
    if (!p || p.includes('\0') || /^([a-z][a-z0-9+.-]+:|\/\/|\/|#)/i.test(p)) return;
    out.add(norm(p));
  };
  for (const rel of referencedImages(text)) add(rel);
  for (const m of text.matchAll(/\bbackground-image\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s}\n]+))/gi)) add(m[1] ?? m[2] ?? m[3] ?? '');
  const walkMeta = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const item of v) walkMeta(item);
      return;
    }
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof val === 'string' && /^(?:logo|image|cover-image|background-image|data-background-image)$/i.test(k)) add(val);
      else walkMeta(val);
    }
  };
  walkMeta(meta);
  return out;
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
  /** Called by `POST /api/quit` (File > Quit, `qwrite stop`). Unset: the route answers 501. */
  onQuit?: () => void;
}

/**
 * Everything that belongs to ONE open document. The server holds at most one
 * set at a time; File > Open / New / Save a copy / Close replace it (see
 * `switchTo` in createQwriteApp), which tears the old set down and builds a
 * new one from the new path. To add a per-document service, construct it in
 * `openServices` (and add it to this interface and to the `ctx` getters in
 * createQwriteApp); it is then rebuilt on every switch automatically.
 */
export interface Services {
  doc: DocService;
  review: ReviewService;
  bib: BibService;
  exporter: ExportService;
  proof: ProofService;
  repo: RepoService;
  assets: AssetWatcher;
  pictures: PictureService;
  stats: StatsService;
}

/** Build all per-document services for `docPath` (single place; keep it a pure function of the path). */
export async function openServices(docPath: string, opts: { watch?: boolean; gitAuth?: GitAuthService } = {}): Promise<Services> {
  const doc = await DocService.open(docPath, { watch: opts.watch });
  // A template Quarto would not find from here (it is in a parent folder, or was never copied) is put beside the document.
  await doc
    .getMeta()
    .then((m) => copyMissingTemplates(m, doc.dir))
    .catch((e) => console.error('[qwrite] could not copy the template:', (e as Error).message));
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
  const repo = new RepoService(doc, review, { background: opts.watch !== false, gitAuth: opts.gitAuth });
  const assets = new AssetWatcher(
    doc.dir,
    () => fs.promises.readFile(doc.docPath, 'utf8'),
    (p, mtime) => doc.emit({ type: 'asset-changed', path: p, mtime }),
  );
  if (opts.watch !== false) {
    assets.start();
    doc.onEvent((e) => {
      if (e.type === 'doc-changed') void assets.refresh();
    });
  }
  const pictures = new PictureService(doc);
  if (opts.watch !== false) void pictures.start().catch((e) => console.error('[qwrite] could not update linked pictures:', e));
  return { doc, review, bib, exporter, proof: new ProofService(doc, exporter), repo, assets, pictures, stats: new StatsService(doc, review) };
}

async function closeServices(s: Services): Promise<void> {
  await s.repo.close();
  await s.bib.close();
  await s.assets.close();
  await s.pictures.close();
  await s.doc.close();
}

const NO_DOC = 'No document is open. Open or create one in the QWrite app (File > Open) first.';

/** `docPath` may be null: the server then starts with no document (start screen) until one is opened. */
export async function createQwriteApp(
  docPath: string | null,
  opts: {
    webDist?: string;
    watch?: boolean;
    /** Folder holding `.qwrite/recent.json` (default: the user's home). */
    home?: string;
    /** Override AI runner mode (`cli` or `api`) instead of build-config/env default. */
    aiMode?: AiRunnerMode;
    /** Zotero API endpoints and fetch (tests). */
    zotero?: ConstructorParameters<typeof ZoteroService>[1];
  } = {},
): Promise<QwriteApp> {
  const recent = new RecentStore(opts.home);
  const tools = new ToolsService(path.dirname(recent.file));
  const gitAuth = new GitAuthService(path.dirname(recent.file));
  let cur: Services | null = docPath ? await openServices(docPath, { watch: opts.watch, gitAuth }) : null;
  const thumbs = new ThumbService(path.join(path.dirname(recent.file), 'thumbs'));
  // Machine-level (not per document): the Zotero connection and its search index.
  const zotero = new ZoteroService(path.dirname(recent.file), opts.zotero);
  // Writing memory: the user's store is machine-level; template and project stores follow the open document.
  const memory = new MemoryService(
    path.dirname(recent.file),
    async () => (cur ? { dir: cur.doc.dir, meta: await cur.doc.getMeta() } : null),
    () => broadcast({ type: 'memory-changed' }),
  );
  const aiConfig = new AiConfigService(path.dirname(recent.file), () => broadcast({ type: 'ai-config-changed' }), {
    home: opts.home,
    mode: opts.aiMode,
  });
  const aiRunner = new AiRunnerService(
    aiConfig,
    () => cur?.doc ?? null,
    (run) => broadcast({ type: 'ai-run-updated', run }),
    () => ctx,
  );
  const reviewer = () => (cur ? cur.doc.humanActor().name : undefined);
  const need = (): Services => {
    if (!cur) throw new HttpError(409, NO_DOC);
    return cur;
  };
  // Routes and MCP tools hold these stand-ins; they resolve to the *current*
  // document's services on every call and throw 409 when none is open.
  const ctx: AppContext = {
    get doc() {
      return need().doc;
    },
    get review() {
      return need().review;
    },
    get bib() {
      return need().bib;
    },
    get exporter() {
      return need().exporter;
    },
    selection: { current: null },
    zotero,
    memory,
    aiConfig,
    createDocument: async (p, template) => {
      // Where the document exists already, the agent should edit it.
      const there = (f: string) => new HttpError(409, `A file already exists at ${f}: open it with open_document and edit it with propose_edit`);
      const asked = await checkCreatable(p);
      const stem = path.basename(asked).replace(/\.[^.]+$/, '');
      for (const f of [asked, path.join(path.dirname(asked), stem, path.basename(asked))]) if (fs.existsSync(f)) throw there(f);
      // From a template: its folder is prepared first (styles, pictures); the caller writes the text.
      let starter: string | null = null;
      const abs = await makeDocument(p, async (file) => {
        if (template) starter = (await prepareFromTemplate(path.dirname(file), template)).text;
        return '';
      });
      let openedDoc: DocService | null = null;
      await switchTo(abs, async (s) => {
        openedDoc = s.doc;
      });
      return { path: abs, starter, doc: openedDoc ?? need().doc };
    },
  };
  const doc = lazy(() => need().doc);
  const review = lazy(() => need().review);
  const bib = lazy(() => need().bib);
  const exporter = lazy(() => need().exporter);
  const repo = lazy(() => need().repo);
  const stats = lazy(() => need().stats);
  const mcpClients = new McpClients(path.join(path.dirname(recent.file), 'mcp-clients.json'));
  if (cur) void recent.add(cur.doc.docPath);
  const webDist = opts.webDist ?? DEFAULT_WEB_DIST;

  const app = express();
  app.disable('x-powered-by');

  // Local only: refuse foreign Host (DNS rebinding) and foreign or cross-port Origin (CSRF).
  let listenPort = 0;
  app.use((req, res, next) => {
    if (!LOCAL_HOSTS.has(hostname(req.headers.host ?? ''))) return void res.status(403).json({ error: 'forbidden host' });
    const origin = req.headers.origin;
    if (origin && !allowedOrigin(origin, listenPort)) return void res.status(403).json({ error: 'forbidden origin' });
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
  app.get('/api/stats', wrap(() => stats.stats()));
  app.get('/api/origin', wrap(() => stats.origin()));
  app.post('/api/stats/save', wrap((req) => saveReport(req.body?.path, req.body?.html, req.body?.overwrite)));
  app.post('/api/changes/accept-all', wrap(() => review.acceptAll()));
  app.post('/api/changes/reject-all', wrap(() => review.rejectAll()));
  app.post('/api/changes/accept-selected', wrap((req) => review.acceptMany(req.body)));
  app.post('/api/changes/reject-selected', wrap((req) => review.rejectMany(req.body)));
  app.post('/api/changes/:id/accept', wrap((req) => review.accept(req.params.id, req.body)));
  app.post('/api/changes/:id/reject', wrap((req) => review.reject(req.params.id, req.body)));
  // re-attribution ("Change author…", "who made this outside edit?"): overrides, git history untouched
  app.post('/api/changes/:id/attribute', wrap((req) => review.attribute(req.params.id, req.body ?? {})));
  app.post('/api/attribute', wrap((req) => review.attribute(null, req.body ?? {})));
  // per-document settings (track my changes)
  // The user's name (machine-level): shown on their edits and comments, and used for their commits.
  const profileDir = path.dirname(recent.file);
  const profileOut = async () => {
    const p = await readProfile(profileDir);
    const git = cur?.doc.git;
    const fallback = git ? git.defaultName : await osFullName();
    return { displayName: p.displayName, defaultName: fallback || null, user: git ? git.human.name : (p.displayName ?? fallback) || null, userAliases: git ? git.names().slice(1) : [] };
  };
  app.get('/api/profile', wrap(profileOut));
  app.patch(
    '/api/profile',
    wrap(async (req) => {
      const p = await writeProfile(req.body ?? {}, profileDir);
      if (cur) {
        cur.doc.git.setDisplayName(p.displayName);
        broadcast({ type: 'changes-updated' });
      }
      return profileOut();
    }),
  );
  app.get('/api/settings', wrap(() => review.getSettings()));
  app.patch('/api/settings', wrap((req) => review.patchSettings(req.body ?? {})));

  // ------------------------------------------------------------------ tools & AI clients (machine-level)
  app.get('/api/tools', wrap((req) => tools.status(req.query.fresh === '1')));
  app.patch('/api/tools', wrap((req) => tools.setQuarto(req.body?.quarto ?? null)));
  app.get('/api/ai-clients', wrap(() => detectAiClients({ port: listenPort, home: opts.home })));
  app.post(
    '/api/ai-clients/connect',
    wrap((req) => {
      const id = req.body?.id as AiClientId;
      if (typeof id !== 'string') throw new HttpError(400, '`id` is required');
      return connectAiClient(id, { port: listenPort, home: opts.home });
    }),
  );

  // ------------------------------------------------------------------ in-app AI runner, Quick Prompts & consolidation
  const aiStatusPayload = async (fresh = false) => ({
    mode: aiConfig.mode,
    config: aiConfig.get(),
    runners: await aiConfig.runnersAsync(fresh),
    activeRun: aiRunner.activeRun(),
    lastRun: aiRunner.lastRun(),
    connectionChecks: aiRunner.connectionChecks(),
  });
  app.get('/api/ai/config', wrap((req) => aiStatusPayload(req.query.fresh === '1')));
  app.patch(
    '/api/ai/config',
    wrap(async (req) => {
      await aiConfig.patch(req.body);
      return aiStatusPayload(true);
    }),
  );
  app.post(
    '/api/ai/key',
    wrap(async (req) => {
      const runner = req.body?.runner as AiApiRunnerId;
      if (typeof runner !== 'string') throw new HttpError(400, '`runner` is required');
      await aiConfig.setApiKey(runner, req.body?.apiKey ?? null);
      return aiStatusPayload();
    }),
  );
  app.post(
    '/api/ai/check',
    wrap(async (req) => {
      const check = await aiRunner.testConnection(req.body?.runner);
      return { check, connectionChecks: aiRunner.connectionChecks() };
    }),
  );
  app.get(
    '/api/ai/models',
    wrap(async (req) => {
      const runner = String(req.query.runner ?? '').trim();
      if (!isApiRunnerId(runner)) throw new HttpError(400, `Unsupported API provider: ${runner || '(empty)'}`);
      const apiKey = aiConfig.keys.resolve(runner).key;
      const baseUrl = aiConfig.get().apiProviders?.[runner]?.baseUrl;
      const models = await fetchProviderModels({
        runner,
        apiKey,
        baseUrl,
        signal: AbortSignal.timeout(10_000),
      });
      return { runner, models };
    }),
  );
  app.post('/api/ai/run', wrap((req) => aiRunner.start(req.body ?? {}, ctx.selection.current?.text)));
  app.post('/api/ai/prompt', wrap(async (req) => ({ prompt: await aiRunner.buildPrompt(req.body ?? {}, ctx.selection.current?.text) })));
  app.post('/api/ai/cancel', wrap(() => ({ cancelled: aiRunner.cancel() })));
  app.get(
    '/api/ai/consolidation',
    wrap(async () => {
      const s = need();
      const text = await s.doc.currentText();
      const versions = await s.doc.git.fullHistory(text, await s.review.attribution.get(), 100).catch(() => undefined);
      return computeConsolidationStatus({
        gitDir: s.doc.git.gitDir,
        logPath: s.review.logPath,
        docName: s.doc.name,
        versions,
      });
    }),
  );

  // ------------------------------------------------------------------ repository (git)
  // Network operations (fetch, sync, publish, clone) never hold the document lock across network I/O.
  app.get('/api/git/status', wrap(() => repo.status()));
  app.get('/api/git/settings', wrap(() => review.getSettings()));
  app.patch('/api/git/settings', wrap((req) => review.patchSettings(req.body ?? {})));
  app.get('/api/git/identities', wrap(() => repo.identities()));
  app.get('/api/git/commit-draft', wrap(() => repo.draft()));
  app.post('/api/git/commit', wrap((req) => repo.commit(req.body?.message)));
  app.post('/api/git/fetch', wrap(() => repo.fetch()));
  app.post('/api/git/sync', wrap(() => repo.sync()));
  app.post('/api/git/conflicts/resolve', wrap((req) => repo.resolveConflict(req.body?.choices ?? {})));
  app.post('/api/git/conflicts/dismiss', wrap(() => repo.dismissConflict()));
  app.post('/api/git/publish', wrap((req) => repo.publish(req.body?.remote)));
  app.post('/api/git/publish-clean', wrap((req) => repo.publishClean(req.body ?? {})));
  app.post('/api/git/clone', wrap((req) => cloneRepo(req.body ?? {}, gitAuth)));
  app.get('/api/git/remote', wrap(() => gitAuth.status()));
  app.post('/api/git/remote/connect', wrap((req) => gitAuth.connect(req.body ?? {})));
  app.post('/api/git/remote/login-browser', wrap(() => gitAuth.loginWithBrowser()));
  app.post('/api/git/remote/disconnect', wrap(() => gitAuth.disconnect()));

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
  app.get('/api/comments/resolved', wrap(() => doc.resolvedComments()));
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
      await bib.add(req.body.bibtex);
      const zotero_ = await saveAddedToZotero(zotero, bib, scanBibtex(req.body.bibtex).map((x) => x.key));
      return { entries: await bib.entries(), ...(zotero_ ? { zotero: zotero_ } : {}) };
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
  // ------------------------------------------------------------------ Zotero (a library to find references in)
  app.get('/api/memory', wrap(() => memory.list()));
  app.post('/api/memory/accept', wrap((req) => memory.accept(String(req.body?.id ?? ''), { text: req.body?.text, reviewer: reviewer() })));
  app.post('/api/memory/reject', wrap((req) => memory.reject(String(req.body?.id ?? ''), { reason: req.body?.reason, reviewer: reviewer() }).then(() => ({ ok: true }))));
  app.post(
    '/api/memory/delete',
    wrap((req) => memory.remove(req.body?.scope, String(req.body?.name ?? ''), req.body?.template, reviewer()).then(() => ({ ok: true }))),
  );

  app.get('/api/zotero', wrap(() => zotero.status()));
  app.post(
    '/api/zotero/connect',
    wrap((req) => {
      if (req.body?.local) return zotero.connectLocal();
      if (typeof req.body?.apiKey !== 'string') throw new HttpError(400, '`apiKey` or `local: true` is required');
      return zotero.connectWeb(req.body.apiKey);
    }),
  );
  app.post('/api/zotero/disconnect', wrap(() => zotero.disconnect()));
  app.patch('/api/zotero/options', wrap((req) => zotero.setOptions(req.body ?? {})));
  app.get('/api/zotero/collections', wrap(async () => ({ collections: await zotero.collections() })));
  app.post(
    '/api/zotero/sync',
    wrap(async () => {
      await zotero.sync();
      return zotero.status();
    }),
  );
  app.get(
    '/api/zotero/search',
    wrap(async (req) => {
      const hits = await zotero.search(String(req.query.q ?? ''), Math.min(50, Number(req.query.limit) || 20));
      // Mark what this document has already imported (when one is open).
      const imported = cur ? await bib.sourcedKeys().catch(() => new Map<string, string>()) : new Map<string, string>();
      return { hits: hits.map((h) => (imported.has(h.id) ? { ...h, inBib: imported.get(h.id) } : h)) };
    }),
  );
  app.post(
    '/api/zotero/import',
    wrap(async (req) => {
      const ids = req.body?.ids;
      if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === 'string')) throw new HttpError(400, '`ids` must be a non-empty array of item ids');
      const items = await importZoteroItems(zotero, bib, ids);
      return { items, entries: await bib.entries() };
    }),
  );
  app.post(
    '/api/zotero/refresh',
    wrap(async () => ({ ...(await refreshZoteroEntries(zotero, bib)), entries: await bib.entries() })),
  );
  app.post(
    '/api/citations/render',
    wrap((req) => {
      if (!Array.isArray(req.body?.cites)) throw new HttpError(400, '`cites` must be an array');
      return bib.renderCitations(req.body);
    }),
  );

  // ------------------------------------------------------------------ export, selection
  app.post('/api/export', wrap((req) => exporter.export(req.body as ExportRequest)));
  // The proof pane: the real output, rendered outside the document's folder (proof.ts).
  app.post('/api/proof', wrap((req) => need().proof.render(req.body?.format)));
  app.get('/api/proof/file', (req, res) => {
    try {
      const f = need().proof.file(String(req.query.name ?? ''));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // Isolate rendered HTML proofs in an opaque origin so untrusted <script> cannot touch /api/* or window.parent.
      if (f.endsWith('.html')) res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-forms');
      res.sendFile(f);
    } catch (e) {
      res.status(e instanceof HttpError ? e.status : 500).json({ error: (e as Error).message });
    }
  });
  // The "pdf" / "docx" links of the HTML reading view (proof.ts). Same-origin only: an export may run code.
  app.get('/api/proof/export', async (req, res) => {
    const format = req.query.format;
    if (req.headers['sec-fetch-site'] !== 'same-origin' || (format !== 'pdf' && format !== 'docx')) return void res.status(403).json({ error: 'forbidden' });
    try {
      const r = await exporter.export({ format });
      if (r.ok && r.url) res.redirect(r.url);
      else res.status(500).type('text/plain').send(r.log || 'Export failed.');
    } catch (e) {
      res.status(e instanceof HttpError ? e.status : 500).type('text/plain').send((e as Error).message);
    }
  });
  app.get('/api/proof/converter', wrap(async (req) => ({ converter: await findDocxConverter(req.query.fresh === '1') })));
  // code execution settings (server/src/code.ts): on this computer only
  app.get('/api/code', wrap(() => exporter.code.info()));
  app.patch('/api/code', wrap((req) => exporter.code.patch(req.body ?? {})));
  app.post('/api/code/check', wrap((req) => exporter.code.check(req.body ?? {})));
  app.get('/api/reference-doc', wrap(async () => referenceDocFor(await doc.getMeta(), doc.dir)));

  // ------------------------------------------------------------------ templates (server/src/template.ts)
  const templateDir = (name: unknown) => {
    if (!isSafeTemplateName(name)) throw new HttpError(400, '`name` must be a valid template name');
    const hit = findExtensionDir(doc.dir, name);
    if (!hit?.hasSpec) throw new HttpError(404, `no ${SPEC_FILE} for template "${name}" in the document's _extensions/ folders`);
    return hit.dir;
  };
  app.get('/api/template', wrap(async () => templateStatus(await doc.getMeta(), doc.dir, undefined, doc.docPath)));
  // A template's gallery picture (thumbnail.png: its starter's first page as rendered).
  app.get('/api/template/thumbnail', (req, res) => {
    const baseDir = cur?.doc.dir ?? process.cwd();
    const rawDir = typeof req.query.dir === 'string' && req.query.dir ? req.query.dir : '';
    const f =
      (rawDir && isAllowedTemplateDir(rawDir, baseDir) ? thumbs.ofTemplateDir(rawDir) : null) ??
      templateThumbnail(baseDir, String(req.query.name ?? ''));
    if (!f) return void res.status(404).json({ error: 'no thumbnail' });
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(f);
  });
  // Templates for File > New from template; works with no document open. `draw=1`: make the pictures that are missing.
  app.get(
    '/api/template/list',
    wrap(async (req) => {
      // My templates and the bundled ones only: not whatever `_extensions/` folders lie around the open document.
      const templates = await listTemplates(null);
      for (const t of templates) {
        if (t.thumb) continue;
        const own = thumbs.template(t, req.query.draw === '1');
        Object.assign(t, { thumb: !!own.file, thumbPending: own.pending });
      }
      return { templates };
    }),
  );
  app.post(
    '/api/template/generate',
    wrap(async (req) => {
      const names: string[] = req.body?.name ? [req.body.name] : (await templateStatus(await doc.getMeta(), doc.dir)).used.map((u) => u.name);
      return { results: await Promise.all(names.map((n) => generateTemplate(templateDir(n)))) };
    }),
  );
  app.post(
    '/api/template/use',
    wrap(async (req) => {
      const s = need();
      const name = req.body?.name;
      if (typeof name !== 'string' || !name) throw new HttpError(400, '`name` is required');
      // Installs and generates; the client then sets `format:` through PATCH /api/doc/frontmatter.
      const r = await installTemplate(s.doc.dir, name);
      return { ...r, format: formatWithTemplate((await s.doc.getMeta()).format, name) };
    }),
  );
  // Template editor (web/src/ui/TemplateEditor.tsx): read and save a project template's spec, make a new one.
  app.get('/api/template/spec', wrap((req) => readSpecFile(templateDir(req.query.name))));
  app.put(
    '/api/template/spec',
    wrap((req) => {
      const dir = templateDir(req.body?.name);
      // The panel saves after a moment: never into another document's styles (they are all called "qwrite").
      if (typeof req.body?.dir === 'string' && path.resolve(req.body.dir).toLowerCase() !== path.resolve(dir).toLowerCase()) throw new HttpError(409, 'These are the styles of another document');
      return saveSpec(dir, req.body?.spec);
    }),
  );
  app.post('/api/template/reset', wrap((req) => resetStyles(templateDir(req.body?.name))));
  // File > Apply template (applyTemplate.ts).
  app.post(
    '/api/template/apply',
    wrap(async (req): Promise<ApplyTemplateResponse> => {
      const s = need();
      const { name, mode } = req.body ?? {};
      if (typeof name !== 'string' || !name) throw new HttpError(400, '`name` is required');
      if (!['styles', 'front', 'all'].includes(mode)) throw new HttpError(400, '`mode` must be styles, front or all');
      const text = await s.doc.currentText();
      const r = await applyTemplate({ docPath: s.doc.docPath, text, meta: await s.doc.getMeta(), name, mode });
      const saved = await s.doc.applyHuman((now) => {
        if (now !== text) throw new HttpError(409, 'The document changed meanwhile; try again');
        return r.text;
      }, `Apply template: ${r.title}`);
      return { ...saved, title: r.title, backup: r.backup };
    }),
  );
  app.post(
    '/api/template/new',
    wrap(async (req) => {
      const { name, from, title, description } = req.body ?? {};
      if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, '`name` is required');
      if (typeof from !== 'string' || !from) throw new HttpError(400, '`from` is required');
      return createTemplate(doc.dir, name.trim(), from, { title, description });
    }),
  );
  // File > Save as template: the open document (with the Styles tab's unsaved changes, if sent) into My templates.
  app.post(
    '/api/template/save-as',
    wrap(async (req) => {
      const s = need();
      const b = req.body ?? {};
      if (typeof b.name !== 'string' || !b.name.trim()) throw new HttpError(400, '`name` is required');
      const saved = await saveDocumentAsTemplate({
        docPath: s.doc.docPath,
        text: await s.doc.currentText(),
        meta: await s.doc.getMeta(),
        req: { name: b.name, title: String(b.title ?? ''), description: typeof b.description === 'string' ? b.description : undefined, keepText: b.keepText !== false, spec: b.spec ?? null, replace: b.replace === true },
      });
      // Its gallery picture, in the background (a render takes some seconds); the card is drawn from the spec until then.
      void makeTemplateThumbnail(saved.name, saved.dir).catch((e) => console.error(`[qwrite] thumbnail for "${saved.name}":`, (e as Error).message));
      return saved;
    }),
  );
  app.get('/api/fonts', wrap((req) => listFonts(req.query.fresh === '1')));
  // The client saves the returned `format:` with PATCH /api/doc/frontmatter (as for /use).
  app.post(
    '/api/template/stop',
    wrap(async (req) => {
      const name = req.body?.name;
      if (typeof name !== 'string' || !name) throw new HttpError(400, '`name` is required');
      return { format: formatWithoutTemplate((await doc.getMeta()).format, name) };
    }),
  );
  app.post(
    '/api/template/reveal',
    wrap((req) => {
      revealInFolder(path.join(templateDir(req.body?.name), SPEC_FILE));
      return { ok: true };
    }),
  );
  app.post(
    '/api/selection',
    wrap((req) => {
      const s = req.body as SelectionInfo;
      if (!s || typeof s.text !== 'string') throw new HttpError(400, '`text` is required');
      ctx.selection.current = { text: s.text, blockId: s.blockId, blockSource: s.blockSource };
      return { ok: true };
    }),
  );

  // ------------------------------------------------------------------ app lifecycle
  // `qwrite` asks this before starting: a running app is reused instead of starting a second one.
  app.get('/api/health', (_req, res) => void res.json({ app: 'qwrite', pid: process.pid, document: cur?.doc.docPath ?? null, viewers: clients.size, build: BUILD }));
  app.post('/api/quit', (_req, res) => {
    if (!qw.onQuit) return void res.status(501).json({ error: 'This QWrite cannot be stopped from here' });
    res.json({ ok: true });
    setTimeout(() => qw.onQuit?.(), 50);
  });

  // ------------------------------------------------------------------ file dialog / switching documents
  app.get('/api/fs/list', wrap((req) => listDir(req.query.dir, cur?.doc.dir, req.query.filter)));
  // Each listed as its folder when it has one of its own (label), with the folder that is in (where).
  app.get('/api/fs/recent', wrap(async () => ({ current: cur?.doc.docPath ?? null, recent: (await recent.list()).map(recentLabel) })));
  // The start screen's gallery: recent documents as cards (gallery.ts), and each card's picture.
  app.get('/api/fs/recent-cards', wrap(async (req) => ({ cards: await recentCards(await recent.list(), thumbs, req.query.draw === '1') })));
  app.get('/api/fs/recent-thumb', async (req, res, next) => {
    try {
      const f = recentThumb(await recent.list(), thumbs, String(req.query.path ?? ''), String(req.query.template ?? ''));
      if (!f) return void res.status(404).json({ error: 'no picture' });
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(f);
    } catch (e) {
      next(e);
    }
  });
  app.post(
    '/api/fs/open',
    wrap(async (req) => {
      const abs = await checkOpenable(openTarget(req.body?.path));
      await switchTo(abs);
      return { path: abs };
    }),
  );
  app.post(
    '/api/fs/guide',
    wrap(async (req) => {
      const fresh = req.body?.fresh !== false;
      const guideDir = path.join(path.dirname(recent.file), 'guide');
      const guidePath = path.join(guideDir, GUIDE_FILENAME);
      if (fresh || !fs.existsSync(guidePath)) {
        if (cur && path.resolve(cur.doc.docPath).toLowerCase() === path.resolve(guidePath).toLowerCase()) {
          await switchTo(null);
        }
        await prepareGuideCopy(guideDir);
        await switchTo(guidePath, async (s) => {
          await seedGuideDemo(s.doc);
        });
      } else {
        await switchTo(guidePath);
      }
      return { path: guidePath };
    }),
  );
  app.post(
    '/api/fs/new',
    wrap(async (req) => {
      const given = await checkCreatable(req.body?.path, true);
      const template = req.body?.template;
      const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      const purpose = str(req.body?.purpose);
      const context = cleanContext(req.body?.context);
      const authors = Array.isArray(req.body?.authors) ? req.body.authors.map(str).filter(Boolean) : [];
      // What the new-document dialog asked for; a field left blank keeps what the starter has.
      const details: Record<string, unknown> = {};
      if (typeof template === 'string' && template && str(req.body?.title)) details.title = str(req.body.title);
      if (str(req.body?.subtitle)) details.subtitle = str(req.body.subtitle);
      if (authors.length) details.author = authors.length === 1 ? authors[0] : authors;
      if (str(req.body?.date)) details.date = str(req.body.date);
      const applyDetails = async (s: Services) => {
        const set = { ...details };
        if (purpose || context.length) {
          const meta = await s.doc.getMeta().catch(() => ({} as Record<string, unknown>));
          const q = meta.qwrite && typeof meta.qwrite === 'object' && !Array.isArray(meta.qwrite) ? { ...(meta.qwrite as Record<string, unknown>) } : {};
          if (purpose) q.purpose = purpose;
          if (context.length) q.context = context;
          set.qwrite = q;
        }
        if (Object.keys(set).length) await s.doc.setFrontMatter(set);
      };
      if (typeof template === 'string' && template) {
        // File > New from template: the template's starter document, its assets beside it, the template installed.
        const abs = await makeDocument(given, async (file) => (await prepareFromTemplate(path.dirname(file), template)).text, req.body?.folder === true);
        // The starter's text came with the template: credit it to "Template" rather than "Pre-existing".
        await switchTo(abs, async (s) => {
          await applyDetails(s);
          const o = await s.stats.origin();
          if (o.sha && !o.author) await s.review.creditStart(o.sha, 'template');
        });
        return { path: abs };
      }
      const abs = await makeDocument(given, async (file, folder) => {
        const text = newDocText(file, req.body?.title);
        const dir = path.dirname(file);
        // A new folder gets the standard styles; a document added to another's folder shares its styles.
        if (folder) await installStyles(dir, sourceTemplateDir(DEFAULT_TEMPLATE)!).catch((e) => console.error('[qwrite] styles:', (e as Error).message));
        return findExtensionDir(dir, STYLES_NAME)?.hasSpec ? withStyleFormats(text) : text;
      }, req.body?.folder === true);
      // Its front matter holds the title the user gave it: theirs, not "Pre-existing".
      await switchTo(abs, async (s) => {
        await applyDetails(s);
        const o = await s.stats.origin();
        if (o.sha && !o.author) await s.review.creditStart(o.sha, 'me');
      });
      return { path: abs };
    }),
  );
  app.post(
    '/api/fs/save-as',
    wrap(async (req) => {
      const src = need();
      const d = src.doc;
      const from = d.docPath;
      const given = await checkCreatable(req.body?.path, true);
      let warnings: string[] = [];
      const abs = await makeDocument(given, async (file, folder) => {
        const text = await d.currentText();
        const dir = path.dirname(file);
        // Beside the original: they share the folder's styles and pictures.
        if (path.resolve(dir).toLowerCase() === d.dir.toLowerCase()) return text;
        if (folder && isDocumentFolder(d.dir)) {
          await copyDocumentFolder(from, dir, path.basename(file));
          return null;
        }
        const g = await gatherDocument(from, text, await d.getMeta(), dir, path.basename(file));
        warnings = g.warnings;
        return g.text;
      }, req.body?.folder === true);
      const links = await src.pictures.originals();
      await switchTo(abs, (s) => s.pictures.link(links));
      return { path: abs, warnings };
    }),
  );
  // File > Move to its own folder (moveDocument.ts).
  app.post(
    '/api/fs/own-folder',
    wrap(async () => {
      const src = need();
      const links = await src.pictures.originals();
      const { path: to, warnings, old } = await moveToOwnFolder(src.doc);
      await switchTo(to, (s) => (old ? s.pictures.link(links) : Promise.resolve()));
      // Only now that the new one is open.
      if (old) await fs.promises.rm(old).catch((e) => warnings.push(`The old file could not be deleted: ${(e as Error).message}`));
      return { path: to, warnings };
    }),
  );
  // Pictures put into the document (pictures.ts): `{path, keep}` or pasted `{name, data}` (base64).
  app.post(
    '/api/picture',
    wrap((req) => {
      const { path: p, name, data, keep } = req.body ?? {};
      return need().pictures.add({
        path: typeof p === 'string' ? p : undefined,
        name: typeof name === 'string' ? name : undefined,
        data: typeof data === 'string' ? Buffer.from(data, 'base64') : undefined,
        keep: keep === true,
      });
    }),
  );
  app.get('/api/picture/conflicts', wrap(async () => ({ conflicts: await need().pictures.refresh() })));
  app.post('/api/picture/resolve', wrap(async (req) => ({ conflicts: await need().pictures.refresh({ [String(req.body?.path)]: req.body?.use === 'original' ? 'original' : 'copy' }) })));
  app.post(
    '/api/fs/reveal',
    wrap(() => {
      revealInFolder(need().doc.docPath);
      return { ok: true };
    }),
  );
  app.post(
    '/api/fs/close',
    wrap(async () => {
      await switchTo(null);
      return { ok: true };
    }),
  );

  // ------------------------------------------------------------------ files
  const sendInside = (rootOf: () => string, allow?: RegExp, sandboxHtml = false): RequestHandler => (req, res) => {
    const rel = String((req.params as Record<string, string>)[0] ?? '');
    if (!cur) return void res.status(404).json({ error: NO_DOC });
    const root = rootOf();
    const abs = safeResolve(root, rel);
    if (!abs || (allow && !allow.test(abs))) return void res.status(403).json({ error: 'forbidden' });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (/\.(svg|html?)$/i.test(abs)) {
      res.setHeader(
        'Content-Security-Policy',
        sandboxHtml && /\.html?$/i.test(abs) ? 'sandbox allow-scripts allow-popups allow-forms' : "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      );
    }
    res.sendFile(path.relative(root, abs), { root, dotfiles: 'deny' }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
    });
  };
  // no-cache = always revalidate (ETag / Last-Modified), so a regenerated figure is never served stale
  app.get('/files/*', (_req, res, next) => (res.setHeader('Cache-Control', 'no-cache'), next()), sendInside(() => doc.dir));
  // Pictures the document refers to outside its folder (`../figs/a.png`, `C:/figs/a.png`), which a browser URL
  // under /files/ cannot name. Restricted strictly to pictures referenced by the currently open document.
  app.get('/files-outside', async (req, res, next) => {
    try {
      const site = req.headers['sec-fetch-site'];
      const p = String(req.query.path ?? '');
      const s = cur;
      if (!s) return void res.status(404).json({ error: NO_DOC });
      if ((site && site !== 'same-origin' && site !== 'none') || !p || p.includes('\0') || !/\.(png|jpe?g|gif|svg|webp|pdf)$/i.test(p))
        return void res.status(403).json({ error: 'forbidden' });
      const abs = path.resolve(s.doc.dir, p);
      const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
      const text = await s.doc.currentText();
      const allowed = allowedOutsidePaths(s.doc.dir, text, await s.doc.getMeta());
      if (!allowed.has(key)) return void res.status(403).json({ error: 'forbidden' });
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (/\.svg$/i.test(abs)) res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
      res.sendFile(abs, { dotfiles: 'allow' }, (err) => {
        if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
      });
    } catch (e) {
      next(e);
    }
  });
  app.get('/exports/*', sendInside(() => doc.dir, /\.(pdf|docx|html)$/i, true));

  // ------------------------------------------------------------------ MCP (stateless Streamable HTTP)
  // Each request gets a fresh server. To know who is editing, `initialize` is answered with an
  // Mcp-Session-Id that remembers the client's clientInfo (clients send it back on every request);
  // `X-Qwrite-Author` / `?author=` (and a tool's own `author` argument) take precedence.
  app.post('/mcp', async (req, res) => {
    try {
      const msgs: any[] = Array.isArray(req.body) ? req.body : [req.body];
      const init = msgs.find((m) => m && m.method === 'initialize');
      let client: McpClientInfo | undefined;
      if (init) {
        client = init.params?.clientInfo;
        res.setHeader('Mcp-Session-Id', mcpClients.add(client));
      } else {
        const sid = req.headers['mcp-session-id'];
        client = typeof sid === 'string' ? mcpClients.get(sid) : undefined;
      }
      const server = createMcpServer(ctx, { author: requestAuthor(req.headers['x-qwrite-author'], req.query.author) ?? clientDisplayName(client) });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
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
          '<!doctype html><meta charset="utf-8"><title>QWrite</title><body style="font:16px system-ui;max-width:36em;margin:4em auto">' +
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
      if (info.origin) return allowedOrigin(info.origin, listenPort);
      return true;
    },
  });
  const clients = new Set<WebSocket>();
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('error', () => clients.delete(ws));
  });
  const broadcast = (e: ServerEvent) => {
    const msg = JSON.stringify(e);
    for (const c of clients) if (c.readyState === c.OPEN) c.send(msg);
  };
  let off = cur ? cur.doc.onEvent(broadcast) : () => {};

  /**
   * Make the file of a new document, in a folder of its own where it needs one (docfolder.ts). `fill` puts the
   * rest in the folder and returns the text (null: it wrote the file itself). A folder made here is removed
   * again when that fails.
   */
  async function makeDocument(given: string, fill: (file: string, folder: string | null) => Promise<string | null>, chosenFolder = false): Promise<string> {
    const place = chosenFolder ? placeInFolder(given) : placeNewDocument(given);
    const made = place.folder && !fs.existsSync(place.folder) ? place.folder : null;
    if (place.folder) await fs.promises.mkdir(place.folder, { recursive: true });
    try {
      const text = await fill(place.path, place.folder);
      if (text !== null) await fs.promises.writeFile(place.path, text, { encoding: 'utf8', flag: 'wx' });
      if (place.folder) await ensureRepository(place.folder);
    } catch (e) {
      if (made) await fs.promises.rm(made, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
    return place.path;
  }

  // Swap the active document: tear the old services down, build new ones, tell the clients.
  // Switches are serialised; a failed open leaves the previous document active.
  let switching: Promise<unknown> = Promise.resolve();
  /** `onOpen` runs on the new document's services before the switch is announced (so the client sees its result). */
  function switchTo(target: string | null, onOpen?: (s: Services) => Promise<void>): Promise<void> {
    const run = async () => {
      const next = target ? await openServices(target, { watch: opts.watch, gitAuth }) : null;
      if (next && onOpen) await onOpen(next).catch((e) => console.error('[qwrite] after opening the document:', e));
      off();
      const old = cur;
      cur = next;
      ctx.selection.current = null;
      off = next ? next.doc.onEvent(broadcast) : () => {};
      if (old) await closeServices(old).catch((e) => console.error('[qwrite] closing the previous document failed:', e));
      if (next) await recent.add(next.doc.docPath);
      broadcast({ type: 'doc-switched', path: next ? next.doc.docPath : null });
    };
    const p = switching.then(run, run);
    switching = p.catch(() => {});
    return p;
  }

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
            listenPort = (server.address() as { port: number }).port;
            qw.port = listenPort;
            resolve(qw.port);
          });
        };
        tryListen(port);
      }),
    close: async () => {
      aiRunner.close();
      thumbs.close();
      off();
      for (const c of clients) c.terminate();
      wss.close();
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections?.();
      });
      await switching.catch(() => {});
      if (cur) await closeServices(cur);
      cur = null;
    },
  };
  return qw;
}
