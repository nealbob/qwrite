import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { deckFormat, deckLevel, deckOutline, parseComments, splitBlocks, type SelectionInfo } from '@qwrite/core';
import { cleanAuthorName } from './settings.js';
import type { DocService } from './doc.js';
import type { ReviewService } from './review.js';
import { scanBibtex, type BibService } from './bib.js';
import type { ExportService } from './export.js';
import { importZoteroItems, saveAddedToZotero, type ZoteroService } from './zotero.js';
import { withStyleFormats } from './template.js';
import { HttpError, lazy } from './util.js';
import { memoryKey, type MemoryService } from './memory.js';
import { buildDocumentHistory, findRejectedOverlaps, formatHistoryDigest, formatRejectedOverlapWarning, readReviewLog } from './history.js';
import { summarizeToolArgs, type AiConfigService } from './aiConfig.js';
import { computeConsolidationStatus } from './consolidation.js';
import { appUrl, ensureApp, openBrowser, openInApp, probe } from './launch.js';

export interface AppContext {
  doc: DocService;
  review: ReviewService;
  bib: BibService;
  exporter: ExportService;
  selection: { current: SelectionInfo | null };
  zotero: ZoteroService;
  memory: MemoryService;
  aiConfig?: AiConfigService;
  /**
   * Create an empty document at `path` (absolute, .qmd / .md, must not exist) and make it the open
   * document: its QWrite history then starts empty, so whatever is written next is credited.
   */
  /** Create an empty document (from a template: its folder prepared, and its starter text returned). */
  createDocument?: (path: string, template?: string) => Promise<{ path: string; starter: string | null; doc?: DocService }>;
}

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const json = (v: unknown): ToolResult => text(JSON.stringify(v, null, 2));

async function guarded(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof HttpError ? e.message : e instanceof Error ? e.message : String(e);
    return { content: [{ type: 'text', text: `Error: ${msg}` }], isError: true };
  }
}

// ---------------------------------------------------------------------------- helpers

function slugHeading(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_.\- ]+/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

/** Extract one section (heading to the next heading of the same or higher level). */
export function extractSection(md: string, which: string): string | null {
  const lines = md.split('\n');
  const want = which.trim().replace(/^#/, '').toLowerCase();
  let inFence: string | null = null;
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
    if (f) {
      if (!inFence) inFence = f[1][0];
      else if (f[1][0] === inFence) inFence = null;
      continue;
    }
    if (inFence) continue;
    const h = /^(#{1,6})\s+(.*?)\s*$/.exec(l);
    if (!h) continue;
    const lv = h[1].length;
    if (start >= 0) {
      if (lv <= level) return lines.slice(start, i).join('\n').replace(/\s+$/, '') + '\n';
      continue;
    }
    const idm = /\{[^}]*#([\w:.-]+)[^}]*\}\s*$/.exec(h[2]);
    const title = h[2].replace(/\s*\{[^}]*\}\s*$/, '').replace(/\s+#+$/, '').trim();
    if (title.toLowerCase() === want || idm?.[1].toLowerCase() === want || slugHeading(title) === want) {
      start = i;
      level = lv;
    }
  }
  return start >= 0 ? lines.slice(start).join('\n').replace(/\s+$/, '') + '\n' : null;
}

function words(s: string): Set<string> {
  return new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function nearMatches(text: string, find: string, max = 3): string[] {
  const out: string[] = [];
  const flat = find
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  if (flat) {
    const m = new RegExp(flat).exec(text);
    if (m) out.push(`same words, different whitespace or line wrapping: ${JSON.stringify(m[0].slice(0, 200))}`);
  }
  const lines = text.split('\n');
  const k = Math.max(1, find.split('\n').length);
  const fw = words(find);
  if (fw.size === 0) return out;
  const scored: Array<{ s: number; t: string }> = [];
  for (let i = 0; i + k <= lines.length; i++) {
    const t = lines.slice(i, i + k).join('\n');
    if (!t.trim()) continue;
    const tw = words(t);
    let inter = 0;
    for (const w of fw) if (tw.has(w)) inter++;
    const s = inter / (fw.size + tw.size - inter);
    if (s > 0.2) scored.push({ s, t });
  }
  scored.sort((a, b) => b.s - a.s);
  for (const x of scored) {
    if (out.length >= max) break;
    out.push(`similar text: ${JSON.stringify(x.t.slice(0, 200))}`);
  }
  return out;
}

function contexts(text: string, find: string): Array<{ index: number; context: string }> {
  const res: Array<{ index: number; context: string }> = [];
  let from = 0;
  let n = 1;
  while (true) {
    const i = text.indexOf(find, from);
    if (i < 0) break;
    const ctx = text.slice(Math.max(0, i - 40), i) + '[[' + find.slice(0, 60) + ']]' + text.slice(i + find.length, i + find.length + 40);
    res.push({ index: n++, context: ctx.replace(/\n/g, '⏎') });
    from = i + Math.max(1, find.length);
  }
  return res;
}

/** A deck's slides, for agents: where each starts and what it has (docs/SLIDES_PLAN.md). '' for a document. */
async function deckSummary(ctx: AppContext, text: string): Promise<string> {
  try {
    const meta = await ctx.doc.getMeta();
    if (!deckFormat(meta)) return '';
    const level = deckLevel(meta);
    const slides = deckOutline(text, level, !!meta.title);
    const lines = [
      `This document is a slide deck (Reveal.js / PowerPoint). Slides start at headings of level ${level} or above (${'#'.repeat(level)}) and at ---; higher headings are section title slides. ` +
        'Speaker notes go in a ::: notes div at the end of a slide; ::: {.incremental} shows a list one item at a time and ::: {.fragment} on a click. Keep slide text short; put the detail in the notes.',
      `Slides (${slides.length + (meta.title ? 1 : 0)}):`,
    ];
    if (meta.title) lines.push('  1. title slide (from the front matter)');
    for (const sl of slides) {
      const tags = [sl.section ? 'section' : '', sl.notes ? 'notes' : 'no notes', sl.builds ? 'builds' : '', `${sl.words} words`].filter(Boolean).join(', ');
      lines.push(`  ${sl.num}. ${sl.line ? `line ${sl.line}: ` : ''}${sl.title || '(no title)'} [${tags}]`);
    }
    return lines.join('\n') + '\n';
  } catch {
    return '';
  }
}

/** Extract document purpose (`qwrite.purpose`, fallback legacy `qwrite.about`) and linked reference paths/URLs (`qwrite.links`). */
export function documentBackground(meta: Record<string, unknown>): { purpose: string; about: string; links: string[] } {
  const q = meta.qwrite && typeof meta.qwrite === 'object' && !Array.isArray(meta.qwrite) ? (meta.qwrite as Record<string, unknown>) : null;
  const purpose = (typeof q?.purpose === 'string' ? q.purpose.trim() : '') || (typeof q?.about === 'string' ? q.about.trim() : '');
  const rawLinks = q?.links;
  const links = (Array.isArray(rawLinks) ? rawLinks : typeof rawLinks === 'string' ? rawLinks.split(/\r?\n/) : [])
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim())
    .filter(Boolean);
  return { purpose, about: purpose, links };
}

async function backgroundSummary(ctx: AppContext): Promise<string> {
  try {
    const { purpose, links } = documentBackground(await ctx.doc.getMeta());
    if (!purpose && !links.length) return '';
    const lines: string[] = [];
    if (purpose) lines.push(`Document purpose: ${purpose}`);
    if (links.length) {
      lines.push(`Linked reference material (use read_linked_file for local paths):`);
      for (const l of links) lines.push(`  - ${l}`);
    }
    return `\n${lines.join('\n')}\n`;
  } catch {
    return '';
  }
}

async function memorySummary(ctx: AppContext): Promise<string> {
  try {
    const m = await ctx.memory.list();
    const n = m.entries.filter((e) => m.applies[memoryKey(e)]).length;
    if (!n && !m.proposals.length) return '';
    const pending = m.proposals.length ? `; ${m.proposals.length} proposed update(s) await the author` : '';
    return `\nWriting memory: ${n} ${n === 1 ? 'memory applies' : 'memories apply'} to this document${pending}. Read them with get_memory before drafting or rewording.\n`;
  } catch {
    return '';
  }
}

async function historySummary(ctx: AppContext, fullText: string, scopeText: string, section?: string): Promise<string> {
  try {
    const [resolvedComments, overrides] = await Promise.all([ctx.doc.resolvedComments(), ctx.review.attribution.get()]);
    const versions = await ctx.doc.git.fullHistory(fullText, overrides, 100).catch(() => undefined);
    const [h, cons] = await Promise.all([
      buildDocumentHistory({
        logPath: ctx.review.logPath,
        docName: ctx.doc.name,
        currentText: fullText,
        scopeText,
        section,
        resolvedComments,
        versions,
        limit: 12,
      }),
      computeConsolidationStatus({
        gitDir: ctx.doc.git.gitDir,
        logPath: ctx.review.logPath,
        docName: ctx.doc.name,
        versions,
      }).catch(() => null),
    ]);
    let out = formatHistoryDigest(h);
    if (cons?.due) {
      out += `\nWriting-memory consolidation due: ${cons.newReviews} new review(s) (${cons.newRejections} rejection(s), ${cons.newRewrites} hand rewrite(s)) since the last consolidation.\n`;
    }
    return out;
  } catch {
    return '';
  }
}

async function pendingSummary(ctx: AppContext): Promise<string> {
  const c = await ctx.review.compute();
  const lines: string[] = [];
  const ch = c.set.changes;
  lines.push(`Pending tracked changes: ${ch.length}`);
  const by = new Map<string, number>();
  for (const x of ch) by.set(x.author, (by.get(x.author) ?? 0) + 1);
  if (by.size) lines.push(`  by author: ${[...by].map(([a, n]) => `${a} ${n}`).join(', ')}`);
  for (const x of ch.slice(0, 20)) {
    const body =
      x.kind === 'insert' ? `+ ${JSON.stringify(x.inserted.slice(0, 80))}` : x.kind === 'delete' ? `- ${JSON.stringify(x.deleted.slice(0, 80))}` : `${JSON.stringify(x.deleted.slice(0, 40))} -> ${JSON.stringify(x.inserted.slice(0, 40))}`;
    lines.push(`  [${x.id}] ${x.kind} by ${x.author}: ${body}${x.message ? ` (${x.message.split('\n')[0]})` : ''}`);
  }
  if (ch.length > 20) lines.push(`  ... and ${ch.length - 20} more (use get_pending_changes)`);
  return lines.join('\n');
}

function commentsSummary(t: string): string {
  const threads = parseComments(t);
  const lines = [`Open comments: ${threads.length}`];
  for (const th of threads) {
    const first = th.entries[0];
    lines.push(
      `  #${th.id}${th.anchor ? ` on ${JSON.stringify(th.anchor.slice(0, 60))}` : ' (point)'} @${first?.author ?? '?'}${first?.to ? ` to @${first.to}` : ''}: ${first?.body ?? ''}${th.entries.length > 1 ? ` (+${th.entries.length - 1} replies)` : ''}`,
    );
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------- who is calling

export interface McpClientInfo {
  name?: string;
  title?: string;
  version?: string;
}

/** Client names that say nothing about who is editing (bridges, our own forwarder). */
const ANONYMOUS_CLIENTS = new Set(['qwrite-stdio-forwarder', 'mcp-remote', 'mcp', 'client', 'mcp-client', 'test-client']);

const KNOWN_CLIENTS: Array<[RegExp, string]> = [
  [/^claude[-_ ]?code\b/i, 'Claude Code'],
  [/^(claude[-_ ]?ai|claude[-_ ]?desktop|claude)$/i, 'Claude'],
  [/^cursor\b/i, 'Cursor'],
  [/^windsurf\b/i, 'Windsurf'],
  [/^(visual studio code|vscode|github[-_ ]?copilot)\b/i, 'Copilot'],
  [/^codex\b/i, 'Codex'],
  [/^gemini[-_ ]?cli\b/i, 'Gemini CLI'],
  [/^(chatgpt|openai)\b/i, 'ChatGPT'],
  [/^zed\b/i, 'Zed'],
  [/^cline\b/i, 'Cline'],
  [/^continue\b/i, 'Continue'],
  [/^goose\b/i, 'Goose'],
];

const UPPER = new Set(['ai', 'cli', 'mcp', 'llm', 'gpt', 'ide']);

function titleCase(s: string): string {
  return s
    .split(/[-_\s]+/)
    .filter((w) => w && !/^(mcp|client)$/i.test(w))
    .map((w) => (UPPER.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

/**
 * Friendly author name for an MCP client from its `initialize` clientInfo: "claude-ai" / "Claude
 * Desktop" -> "Claude", "claude-code" -> "Claude Code", a few other known clients, otherwise the
 * client's own title or name, title-cased. Undefined when the client gave no useful name.
 */
export function clientDisplayName(info: McpClientInfo | undefined | null): string | undefined {
  if (!info) return undefined;
  for (const raw of [info.name, info.title]) {
    const n = typeof raw === 'string' ? raw.trim() : '';
    if (!n || ANONYMOUS_CLIENTS.has(n.toLowerCase())) continue;
    for (const [re, label] of KNOWN_CLIENTS) if (re.test(n)) return label;
  }
  const title = typeof info.title === 'string' ? cleanAuthorName(info.title) : null;
  if (title && !ANONYMOUS_CLIENTS.has(title.toLowerCase())) return title;
  const name = typeof info.name === 'string' ? info.name.trim() : '';
  if (!name || ANONYMOUS_CLIENTS.has(name.toLowerCase())) return undefined;
  return cleanAuthorName(titleCase(name)) ?? undefined;
}

/** Author named by the request itself: header `X-Qwrite-Author` (URI-encoded allowed) or `?author=` on the /mcp URL. */
export function requestAuthor(header: unknown, query: unknown): string | undefined {
  for (const v of [header, query]) {
    const s = Array.isArray(v) ? v[0] : v;
    if (typeof s !== 'string' || !s.trim()) continue;
    let d = s;
    try {
      d = decodeURIComponent(s);
    } catch {
      /* keep as is */
    }
    const n = cleanAuthorName(d);
    if (n) return n;
  }
  return undefined;
}

/**
 * clientInfo of MCP sessions by the Mcp-Session-Id qwrite hands out on `initialize`. The HTTP
 * endpoint stays stateless (a new server per request); this only remembers who each session is.
 * Persisted (best effort) so a restarted qwrite still knows the clients that are connected.
 */
export class McpClients {
  private map = new Map<string, McpClientInfo>();
  private loaded = false;
  private static MAX = 200;

  constructor(private file?: string) {}

  private load() {
    if (this.loaded || !this.file) return;
    this.loaded = true;
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (v && typeof v === 'object') for (const [k, info] of Object.entries(v)) if (info && typeof info === 'object') this.map.set(k, info as McpClientInfo);
    } catch {
      /* none yet */
    }
  }

  add(info: McpClientInfo | undefined): string {
    this.load();
    const id = randomUUID();
    const clean: McpClientInfo = {};
    if (info && typeof info.name === 'string') clean.name = info.name.slice(0, 100);
    if (info && typeof info.title === 'string') clean.title = info.title.slice(0, 100);
    if (info && typeof info.version === 'string') clean.version = info.version.slice(0, 40);
    this.map.set(id, clean);
    while (this.map.size > McpClients.MAX) this.map.delete(this.map.keys().next().value!);
    if (this.file) {
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.map)) + '\n', 'utf8');
      } catch {
        /* memory only */
      }
    }
    return id;
  }

  get(id: string): McpClientInfo | undefined {
    this.load();
    return this.map.get(id);
  }
}

// ---------------------------------------------------------------------------- server

/**
 * Core co-writing instructions sent to every MCP client on `initialize` (Claude Desktop, Claude Code,
 * Cursor, Codex, Gemini CLI, etc.), so agents follow QWrite's workflow even without a client-specific skill.
 */
export const QWRITE_MCP_INSTRUCTIONS = [
  'QWrite is a local-first Quarto (.qmd) editor for human + AI co-writing. The .qmd file on disk is the only truth; tracked changes are derived from git and never written into the file.',
  'Ground rules:',
  '- Never write CriticMarkup change syntax ({++ ++}, {-- --}, {~~ ~> ~~}). Just edit the text with `propose_edit`.',
  '- Always start NEW documents with `create_document` (never with your own file-writing tools), so QWrite credits your draft to you as a reviewable tracked change. Pass `template` for reports, briefs, preprints, working papers, CVs, letters, or slide decks.',
  '- Read writing memory with `get_memory` before drafting or rewording (`get_document` reports how many memories apply). Precedence: project > template > user. Propose lasting preferences via `propose_memory_update`, never edit memory files directly.',
  '- If `get_document` lists a document `Purpose` or linked reference material (code, data, notes), respect that context and use `read_linked_file` to inspect local linked files when relevant.',
  '- Respect the document history digest in `get_document` (and `get_history` when you need more): do not re-propose edits the author already rejected or rewrote by hand unless asked.',
  '- Make minimal, targeted edits: quote the smallest unique span in `propose_edit`, split unrelated edits into separate calls, and write a specific one-sentence rationale. Preserve the author\'s wrapping, emphasis style, citations ([@key]), cross-refs (@sec-/@fig-/@tbl-/@eq-), callouts, YAML front matter, and code chunks.',
  '- Never run `git commit`, `git push`, `git pull`, `git rebase`, or modify `refs/qwrite/*` or `.qwrite/`. Committing and syncing are the human\'s decisions.',
  '- When asked to handle comments, call `list_comments` (with `to: "ai"`), make requested edits via `propose_edit`, reply briefly via `reply_comment`, and do NOT resolve threads (the human resolves them).',
  '- Never fabricate citations: check `list_references`, then `search_library` (Zotero) or `search_references` (Crossref), and add via `add_reference`.',
  '- Call `check_render` before finishing to catch broken cross-references, missing citation keys, or syntax errors.',
].join('\n');

export function createMcpServer(ctx: AppContext, opts: { /** Default author of this request's tool calls (the MCP client's name). */ author?: string } = {}): McpServer {
  const server = new McpServer({ name: 'qwrite', version: '0.1.0' }, { instructions: QWRITE_MCP_INSTRUCTIONS });
  // Resolved per call so a switched or closed document is respected (throws a clear error when none is open).
  const doc = lazy(() => ctx.doc);
  const fallback = opts.author;
  const author = z
    .string()
    .optional()
    .describe(
      `Your name as an author, shown on your changes and comments (default: ${fallback ? `"${fallback}", from your MCP client` : 'your MCP client\'s name'}). Pass it when your client name does not say which assistant you are.`,
    );
  const actor = (who?: string) => doc.aiActor(cleanAuthorName(who) ?? fallback);

  // Wrap tool registration to record opt-in usage telemetry (`~/.qwrite/usage.jsonl`, never in the doc repo).
  const rawRegisterTool = server.registerTool.bind(server) as (...a: any[]) => any;
  (server as any).registerTool = (name: string, config: any, cb: (...a: any[]) => Promise<ToolResult>) => {
    return rawRegisterTool(name, config, async (...callArgs: any[]) => {
      const t0 = Date.now();
      const args = callArgs.length >= 2 ? callArgs[0] : {};
      const res = await cb(...callArgs);
      if (ctx.aiConfig?.get().telemetryEnabled) {
        let docPath: string | null = null;
        try {
          docPath = ctx.doc.docPath;
        } catch {
          /* no document open */
        }
        const resultChars = (res?.content ?? []).reduce((n: number, c: any) => n + (typeof c?.text === 'string' ? c.text.length : 0), 0);
        void ctx.aiConfig.logUsage({
          tool: name,
          author: cleanAuthorName(args?.author) ?? fallback ?? 'AI',
          document: docPath,
          argsSummary: summarizeToolArgs(args),
          resultChars,
          isError: !!res?.isError,
          durationMs: Date.now() - t0,
        });
      }
      return res;
    });
  };

  server.registerTool(
    'get_document',
    {
      description:
        'Read the current document as raw markdown (.qmd), including CriticMarkup comments ({==anchor==}{>>@author: text<<}). ' +
        'Optionally pass `section` (a heading text or {#id}) to get only that section. Also returns a summary of pending tracked changes, open comments, writing memory, and recent document history (rejected edits, hand rewrites, resolved comments for surviving text). ' +
        'For a slide deck (first format revealjs/pptx), also lists its slides: number, starting line, title, speaker notes and builds.',
      inputSchema: { section: z.string().optional().describe('Heading text or id of the section to return.') },
    },
    ({ section }) =>
      guarded(async () => {
        const t = await doc.currentText();
        let body = t;
        if (section) {
          const s = extractSection(t, section);
          if (s === null) throw new Error(`section ${JSON.stringify(section)} not found. Headings: ${splitBlocks(t).filter((b) => b.kind === 'heading').map((b) => b.source.trim().split('\n')[0]).join(' | ')}`);
          body = s;
        }
        return {
          content: [
            { type: 'text', text: body },
            {
              type: 'text',
              text: `---\n${await deckSummary(ctx, t)}${await pendingSummary(ctx)}\n${commentsSummary(t)}${await backgroundSummary(ctx)}${await memorySummary(ctx)}${await historySummary(ctx, t, body, section)}`,
            },
          ],
        };
      }),
  );

  server.registerTool(
    'get_selection',
    { description: 'Return the text the human currently has selected in the editor (last selection posted by the browser), with the containing block.', inputSchema: {} },
    () => guarded(async () => json(ctx.selection.current ?? { text: '', note: 'no selection has been reported by the editor' })),
  );

  server.registerTool(
    'read_linked_file',
    {
      description:
        'Read a local file or list a local folder explicitly linked in this document\'s Details > Background & linked material (`qwrite.links` in front matter). ' +
        'Only paths listed in `qwrite.links` (or files directly inside a linked folder) can be read. Useful for inspecting related analysis scripts, data schemas, or notes.',
      inputSchema: {
        path: z.string().min(1).describe('One of the linked local paths from `qwrite.links` (or a file inside a linked folder).'),
        max_chars: z.number().int().min(500).max(60000).optional().describe('Maximum characters to return (default: 20000).'),
      },
    },
    ({ path: wanted, max_chars }) =>
      guarded(async () => {
        if (/^https?:\/\//i.test(wanted.trim())) {
          throw new Error(`"${wanted}" is a URL, not a local file. Fetch it with your web tools if needed.`);
        }
        const { links } = documentBackground(await doc.getMeta());
        const localLinks = links.filter((l) => !/^https?:\/\//i.test(l));
        if (!localLinks.length) throw new Error('This document has no local linked files in Details > Background & linked material (`qwrite.links`).');
        const resolveLink = (p: string) => path.resolve(doc.dir, p);
        const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
        const targetAbs = resolveLink(wanted.trim());
        const targetNorm = norm(targetAbs);

        let allowed = false;
        for (const l of localLinks) {
          const linkAbs = resolveLink(l);
          const linkNorm = norm(linkAbs);
          if (targetNorm === linkNorm) {
            allowed = true;
            break;
          }
          try {
            if (fs.statSync(linkAbs).isDirectory()) {
              const rel = path.relative(linkAbs, targetAbs);
              if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
                allowed = true;
                break;
              }
            }
          } catch {
            /* ignore missing link */
          }
        }
        if (!allowed) {
          throw new Error(`Path "${wanted}" is not listed in this document's linked files (${localLinks.join(', ')}).`);
        }

        const st = await fs.promises.stat(targetAbs);
        if (st.isDirectory()) {
          const entries = (await fs.promises.readdir(targetAbs, { withFileTypes: true }))
            .filter((e) => !e.name.startsWith('.'))
            .slice(0, 200)
            .map((e) => ({ name: e.name, kind: e.isDirectory() ? 'dir' : 'file' }));
          return json({ path: targetAbs, kind: 'dir', entries });
        }
        const limit = max_chars ?? 20000;
        const buf = await fs.promises.readFile(targetAbs);
        // Quick binary check (NUL byte in first 4 KB).
        if (buf.subarray(0, 4096).includes(0)) {
          return json({ path: targetAbs, kind: 'binary', bytes: buf.length, note: 'Binary file; cannot return as plain text.' });
        }
        const full = buf.toString('utf8');
        const truncated = full.length > limit;
        return text(
          `File: ${targetAbs} (${buf.length} bytes${truncated ? `, showing first ${limit} of ${full.length} chars` : ''})\n---\n${full.slice(0, limit)}`,
        );
      }),
  );

  server.registerTool(
    'list_comments',
    {
      description:
        'List open comment threads in the document. Pass `to` (e.g. "ai" or "claude") to list only threads addressed to that name. ' +
        'Resolved threads are removed from the file but kept in a history: pass `include_resolved: true` to also get them (marked `resolved: true`, with who/when).',
      inputSchema: {
        to: z.string().optional().describe('Only threads addressed to this handle, without @.'),
        include_resolved: z.boolean().optional().describe('Also list previously resolved threads from the resolved-comment history.'),
      },
    },
    ({ to, include_resolved }) =>
      guarded(async () => {
        const t = await doc.currentText();
        const want = to?.replace(/^@/, '').toLowerCase();
        const threads: Array<Record<string, unknown>> = parseComments(t)
          .filter((th) => !want || th.entries[0]?.to?.toLowerCase() === want)
          .map((th) => ({ id: th.id, anchor: th.anchor, to: th.entries[0]?.to ?? null, entries: th.entries }));
        if (include_resolved) {
          for (const r of await doc.resolvedComments()) {
            const to = r.entries[0]?.to ?? null;
            if (want && to?.toLowerCase() !== want) continue;
            threads.push({ id: r.id, anchor: r.anchor, to, entries: r.entries, resolved: true, resolvedBy: r.resolvedBy, resolvedAt: r.resolvedAt });
          }
        }
        return json(threads);
      }),
  );

  server.registerTool(
    'create_document',
    {
      description:
        'Create a NEW Quarto document (.qmd / .md) and open it in qwrite, with `text` as its content. Use this, never your own file-writing tools, to start a new document: ' +
        'qwrite starts the document’s history empty and records `text` as a version by you (the AI author), so the draft is credited to you and the human reviews it as a tracked change. ' +
        'A file written directly to disk is credited to the human when qwrite first opens it. Fails if the file exists (then use open_document and propose_edit). ' +
        'With `template` (a template name, as in File > New from template: report, brief, preprint, working-paper, cv, cv-modern, letter, letter-modern, or one from the user\'s My templates or project), ' +
        'the template becomes the document\'s own styles and its pictures are copied into assets/; without `text` the document is the template\'s starter, otherwise `text` is yours and its `format:` is set to those styles (`qwrite-docx`, `qwrite-typst`, `qwrite-html`). ' +
        'A document gets a folder of its own: asking for `Documents/report.qmd` makes `Documents/report/report.qmd` (inside a Quarto project or another document\'s folder only the file is added). The result gives the real path.',
      inputSchema: {
        path: z.string().min(1).describe('Absolute path of the new .qmd (or .md) file; its folder must exist.'),
        text: z.string().optional().describe('The whole document, front matter included. Optional with `template` (then the starter document).'),
        template: z.string().optional().describe('Start from this template: its styles and pictures come with the document.'),
        rationale: z.string().min(1).describe('What this draft is and what it is based on: becomes the version message.'),
        author,
      },
    },
    ({ path: file, text: body, template, rationale, author: who }) =>
      guarded(async () => {
        if (!ctx.createDocument) throw new Error('creating documents is not available in this qwrite');
        if (!body && !template) throw new Error('give `text`, or a `template` to start from');
        const made = await ctx.createDocument(file, template || undefined);
        const targetDoc = made.doc ?? doc;
        const content = body ? (template ? withStyleFormats(body.replace(/\r\n/g, '\n')) : body) : made.starter || '';
        const res = await targetDoc.writeAs(content.replace(/\r\n/g, '\n'), { actor: targetDoc.aiActor(cleanAuthorName(who) ?? fallback), message: rationale, source: 'mcp' });
        return text(
          `Created ${made.path}${template ? ` from template "${template}"` : ''} and recorded its text as ${targetDoc.aiActor(cleanAuthorName(who) ?? fallback).name}; it is open in qwrite as a tracked change for the human to review (they can accept it all at once). ` +
            `Document version ${res.doc.version}. Edit it further with propose_edit.`,
        );
      }),
  );

  server.registerTool(
    'propose_edit',
    {
      description:
        'Edit the document by exact text replacement. `find` must match the file text exactly once (or pass `occurrence`, 1-based). ' +
        'The edit is written to the file and recorded in qwrite\'s history as the AI author with `rationale` as the message; the human then reviews it as a tracked change. ' +
          'Do not run `git commit` / `git push` yourself for the document: committing to the branch is the human\'s decision. ' +
        'Keep `find` short but unique, and do not touch CriticMarkup comments you are not answering.',
      inputSchema: {
        find: z.string().min(1).describe('Exact text to replace, as it appears in the markdown source.'),
        replace: z.string().describe('Replacement text (may be empty to delete).'),
        rationale: z.string().min(1).describe('Why: becomes the commit message and is shown with the change.'),
        occurrence: z.number().int().min(1).optional().describe('1-based occurrence when `find` appears more than once.'),
        author,
      },
    },
    ({ find, replace, rationale, occurrence, author: who }) =>
      guarded(async () => {
        const f = find.replace(/\r\n/g, '\n');
        const r = replace.replace(/\r\n/g, '\n');
        let matchedAt = -1;
        let beforeText = '';
        const res = await doc.applyText(
          (t) => {
            const hits = contexts(t, f);
            if (hits.length === 0) {
              const near = nearMatches(t, f);
              throw new Error(`\`find\` text not found in the document.${near.length ? ' Near matches:\n- ' + near.join('\n- ') : ''}`);
            }
            if (hits.length > 1 && occurrence === undefined) {
              throw new Error(`\`find\` matches ${hits.length} times; pass \`occurrence\` (1-based) or a longer \`find\`:\n` + hits.map((h) => `  ${h.index}: ...${h.context}...`).join('\n'));
            }
            const n = occurrence ?? 1;
            if (n > hits.length) throw new Error(`occurrence ${n} out of range (found ${hits.length})`);
            let at = -1;
            for (let i = 0; i < n; i++) at = t.indexOf(f, at + 1);
            matchedAt = at;
            beforeText = t;
            return t.slice(0, at) + r + t.slice(at + f.length);
          },
          { actor: actor(who), message: rationale, source: 'mcp' },
        );
        const sha = await doc.git.tipSha();
        let warning = '';
        if (matchedAt >= 0) {
          const entries = await readReviewLog(ctx.review.logPath, doc.name).catch(() => []);
          const overlaps = findRejectedOverlaps(entries, beforeText, matchedAt, matchedAt + f.length, r);
          warning = formatRejectedOverlapWarning(overlaps);
        }
        return text(
          `Edit applied and recorded as ${actor(who).name}${sha ? ` (${sha.slice(0, 8)})` : ''}; it is now a tracked change for the human to review. ` +
            `New document version ${res.doc.version}. (QWrite records versions in its own history; committing to the user's branch is left to the human.)${warning}`,
        );
      }),
  );

  server.registerTool(
    'add_comment',
    {
      description: 'Add a comment thread anchored to exact text in the document, as the AI author. Use `to` to address someone (e.g. "neal").',
      inputSchema: {
        anchorText: z.string().min(1).describe('Exact source text to attach the comment to.'),
        body: z.string().min(1),
        to: z.string().optional(),
        occurrence: z.number().int().min(1).optional().describe('1-based occurrence of anchorText.'),
        author,
      },
    },
    ({ anchorText, body, to, occurrence, author: who }) =>
      guarded(async () => {
        const before = new Set(parseComments(await doc.currentText()).map((t) => t.id));
        const r = await doc.addComment({ anchorText, body, to, occurrence, actor: actor(who) });
        const id = Object.keys(r.doc.threads).find((k) => !before.has(k));
        return text(`Comment added${id ? ` (id ${id})` : ''}.`);
      }),
  );

  server.registerTool(
    'reply_comment',
    { description: 'Reply to a comment thread as the AI author.', inputSchema: { id: z.string(), body: z.string().min(1), author } },
    ({ id, body, author: who }) =>
      guarded(async () => {
        await doc.replyComment(id, body, actor(who));
        return text(`Replied to ${id}.`);
      }),
  );

  server.registerTool(
    'resolve_comment',
    { description: 'Resolve a comment thread: its markup is removed from the file (the anchored text is kept) and the thread is saved to the resolved-comment history (see `list_comments` `include_resolved`). Normally the human resolves threads; only resolve one if the user asked you to.', inputSchema: { id: z.string(), author } },
    ({ id, author: who }) =>
      guarded(async () => {
        await doc.resolveComment(id, actor(who));
        return text(`Resolved ${id}.`);
      }),
  );

  server.registerTool(
    'get_pending_changes',
    { description: 'List pending tracked changes (differences between the last reviewed baseline and now), with author and rationale.', inputSchema: {} },
    () =>
      guarded(async () => {
        const c = await ctx.review.compute();
        return json(
          c.set.changes.map((x) => ({
            id: x.id,
            kind: x.kind,
            author: x.author,
            authorKind: x.authorKind,
            rationale: x.message ?? null,
            date: x.date ?? null,
            deleted: x.deleted,
            inserted: x.inserted,
            context: c.set.curText.slice(Math.max(0, x.curStart - 40), x.curEnd + 40),
          })),
        );
      }),
  );

  server.registerTool(
    'get_history',
    {
      description:
        "Read the document's curated review and edit history: rejected AI edits (with rationales and reject reasons), accepted edits, AI edits the author later rewrote by hand, and resolved comment threads. " +
        'Defaults to surviving text only and excludes bulk accept-all/reject-all actions; pass `surviving_only: false` or `include_bulk: true` for a broader view (e.g. when consolidating writing memory).',
      inputSchema: {
        section: z.string().optional().describe('Heading text or {#id} of a section to filter history to.'),
        kind: z.enum(['all', 'rejected', 'accepted', 'rewritten', 'comments']).optional().describe('Which kind of history to return (default: "all").'),
        include_bulk: z.boolean().optional().describe('Include bulk accept-all / reject-all actions (default: false).'),
        surviving_only: z.boolean().optional().describe('Only include items whose text/anchor still exists in the document (default: true).'),
        limit: z.number().int().min(1).max(200).optional().describe('Maximum items per category (default: 30).'),
      },
    },
    ({ section, kind, include_bulk, surviving_only, limit }) =>
      guarded(async () => {
        const t = await doc.currentText();
        let scopeText = t;
        if (section) {
          const s = extractSection(t, section);
          if (s === null) throw new Error(`section ${JSON.stringify(section)} not found.`);
          scopeText = s;
        }
        const needVersions = !kind || kind === 'all' || kind === 'rewritten';
        const [resolvedComments, versions] = await Promise.all([
          doc.resolvedComments(),
          needVersions ? doc.git.fullHistory(t, await ctx.review.attribution.get(), 150).catch(() => undefined) : Promise.resolve(undefined),
        ]);
        return json(
          await buildDocumentHistory({
            logPath: ctx.review.logPath,
            docName: doc.name,
            currentText: t,
            scopeText,
            section,
            resolvedComments,
            versions,
            kind,
            includeBulk: include_bulk,
            survivingOnly: surviving_only,
            limit,
          }),
        );
      }),
  );

  server.registerTool(
    'check_render',
    {
      description:
        'Render the document to HTML with Quarto in a temp folder and report errors and warnings (unresolved cross-references, missing citations). Code chunks are run only when the user allows it in QWrite (Settings > Code); `code` in the result says whether they ran.',
      inputSchema: {},
    },
    () =>
      guarded(async () => {
        const r = await ctx.exporter.checkRender();
        return {
          ...json({ ok: r.ok, errors: r.errors, warnings: r.warnings, code: r.code, log: r.log.split('\n').slice(-40).join('\n') }),
          isError: !r.ok,
        };
      }),
  );

  const brief = (e: Record<string, any>) => ({
    key: e.id,
    type: e.type,
    title: e.title,
    authors: Array.isArray(e.author) ? e.author.map((a: any) => a.family ?? a.literal ?? '').join('; ') : undefined,
    year: e.issued?.['date-parts']?.[0]?.[0],
    doi: e.DOI,
  });

  server.registerTool(
    'list_references',
    { description: 'List the bibliography entries (citation keys) available to cite with [@key].', inputSchema: {} },
    () => guarded(async () => json((await ctx.bib.entries()).map(brief))),
  );

  server.registerTool(
    'add_reference',
    {
      description:
        "Add a reference to the bibliography. Provide `zotero_id` (an item from search_library: the user's own library, preferred), a `doi` (fetched as BibTeX from doi.org) or `bibtex` (one or more entries). With `zotero_id` the result is the citation key to use; an item already in the bibliography is not added twice.",
      inputSchema: { zotero_id: z.string().optional(), bibtex: z.string().optional(), doi: z.string().optional() },
    },
    ({ zotero_id, bibtex, doi }) =>
      guarded(async () => {
        if (zotero_id) {
          const [r] = await importZoteroItems(ctx.zotero, ctx.bib, [zotero_id]);
          return json({ key: r.key, added: r.added, cite: `[@${r.key}]` });
        }
        if (!bibtex && !doi) throw new Error('provide `zotero_id`, `bibtex` or `doi`');
        const src = bibtex ?? (await ctx.bib.bibtexFromDoi(doi!));
        await ctx.bib.add(src);
        const keys = scanBibtex(src).map((x) => x.key);
        // Also into the user's Zotero library, when they have switched that on.
        const saved = await saveAddedToZotero(ctx.zotero, ctx.bib, keys);
        return json({ added: keys, ...(saved ? { zotero: saved } : {}), entries: (await ctx.bib.entries()).map(brief) });
      }),
  );

  server.registerTool(
    'update_reference',
    { description: 'Replace the BibTeX entry with citation key `key`.', inputSchema: { key: z.string(), bibtex: z.string() } },
    ({ key, bibtex }) => guarded(async () => json((await ctx.bib.update(key, bibtex)).map(brief))),
  );

  server.registerTool(
    'remove_reference',
    { description: 'Delete the bibliography entry with citation key `key`.', inputSchema: { key: z.string() } },
    ({ key }) => guarded(async () => json((await ctx.bib.remove(key)).map(brief))),
  );

  server.registerTool(
    'search_library',
    {
      description:
        "Search the user's Zotero library (when connected in QWrite) by author, year, title words, citation key or DOI. Prefer it to search_references: these are works the user keeps. Pass a result's `id` as `zotero_id` to add_reference; `inBib` is the key of one already in the bibliography.",
      inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(50).optional() },
    },
    ({ query, limit }) =>
      guarded(async () => {
        if (!ctx.zotero.isConnected()) throw new Error('No Zotero library is connected (File > Settings > Zotero in QWrite). Use search_references instead.');
        const hits = await ctx.zotero.search(query, limit ?? 10);
        const imported = await ctx.bib.sourcedKeys().catch(() => new Map<string, string>());
        return json(hits.map((h) => (imported.has(h.id) ? { ...h, inBib: imported.get(h.id) } : h)));
      }),
  );

  server.registerTool(
    'search_references',
    { description: 'Search Crossref (all published works) for a query. Each result includes ready-to-add BibTeX (pass it to add_reference). When a Zotero library is connected, try search_library first.', inputSchema: { query: z.string().min(1) } },
    ({ query }) =>
      guarded(async () => {
        const r = await ctx.bib.search(query);
        if (r.error) throw new Error(r.error);
        return json(r.results);
      }),
  );

  // ---------------------------------------------------------------- writing memory

  const tagsSchema = z
    .object({ genre: z.array(z.string()).optional(), venue: z.array(z.string()).optional(), audience: z.array(z.string()).optional() })
    .optional();

  server.registerTool(
    'get_memory',
    {
      description:
        "Read the author's writing memory: what QWrite knows about their style and preferences (user), the house style of the venue the document's template is for (template), and decisions for this project (project). " +
        'Returns the memories that apply to the open document in full, most specific first (project over template over user where they conflict), and the others by name. ' +
        'Works with no document open (user memory only). Pass `all: true` for every memory in full (before proposing updates, to avoid duplicates), `samples: true` for the recorded writing samples.',
      inputSchema: { all: z.boolean().optional(), samples: z.boolean().optional() },
    },
    ({ all, samples }) =>
      guarded(async () => {
        const m = await ctx.memory.list();
        const full = (e: (typeof m.entries)[number]) => ({
          scope: e.scope,
          ...(e.template ? { template: e.template } : {}),
          name: e.name,
          kind: e.kind,
          appliesTo: e.appliesTo,
          evidence: e.evidence,
          text: e.text,
        });
        const applying = m.entries.filter((e) => all || m.applies[memoryKey(e)]);
        const others = all ? [] : m.entries.filter((e) => !m.applies[memoryKey(e)]);
        return json({
          documentTags: m.docTags,
          stores: m.stores.map((s) => ({ scope: s.scope, ...(s.template ? { template: s.template } : {}) })),
          memories: applying.map(full),
          ...(others.length ? { notApplying: others.map((e) => ({ scope: e.scope, name: e.name, appliesTo: e.appliesTo })) } : {}),
          pendingProposals: m.proposals.map((p) => ({ id: p.id, action: p.action, name: p.entry.name, scope: p.entry.scope, proposedBy: p.proposedBy })),
          ...(samples ? { samples: await ctx.memory.samples() } : {}),
        });
      }),
  );

  server.registerTool(
    'propose_memory_update',
    {
      description:
        'Propose adding, changing or deleting one writing memory. Nothing changes until the author accepts it in QWrite; a newer proposal for the same memory replaces a pending one. ' +
        'One fact per memory. Write specific, checkable rules with a short quoted example ("Leads paragraphs with the claim, then the evidence. > ..."), not adjectives ("clear, concise"). ' +
        "Scopes: `user` for the author's own voice and preferences; `template` for a venue's house style (the document's template, e.g. a journal or organisation); `project` for decisions about this document or project. " +
        '`applies_to` limits a user memory to documents with those tags (genre e.g. journal-article, report, op-ed; venue e.g. jqas, abares; audience e.g. economists); leave it out for rules that hold everywhere. ' +
        'Cite `evidence` (sample:<id>, review:<date>, comment:<id>) and give a one-sentence `rationale`.',
      inputSchema: {
        scope: z.enum(['user', 'template', 'project']),
        name: z.string().describe('Lower-case slug naming the memory, e.g. "claim-first-paragraphs". Reuse an existing name to change that memory.'),
        text: z.string().optional().describe('The memory, in Markdown. Required unless action is "delete".'),
        kind: z.enum(['mechanics', 'voice', 'structure', 'terminology', 'dislike', 'other']).optional(),
        applies_to: tagsSchema,
        evidence: z.array(z.string()).optional(),
        rationale: z.string().optional(),
        template: z.string().optional().describe('For scope "template", when the document uses more than one template.'),
        action: z.enum(['set', 'delete']).optional(),
        author,
      },
    },
    (a) =>
      guarded(async () => {
        const p = await ctx.memory.propose(
          { scope: a.scope, name: a.name, text: a.text, kind: a.kind, appliesTo: a.applies_to, evidence: a.evidence, rationale: a.rationale, template: a.template, action: a.action },
          cleanAuthorName(a.author) ?? fallback ?? 'AI',
        );
        return json({ proposed: p.id, action: p.action, replaces: p.current ? p.current.text : null, note: 'Waiting for the author to accept or reject it in QWrite (File > Writing memory…).' });
      }),
  );

  server.registerTool(
    'record_writing_samples',
    {
      description:
        'Record past writing samples the author shared for seeding memory (kept in ~/.qwrite/samples.yaml), so memories can cite them as evidence (sample:<id>) and later sessions can find a sample again. Replaces samples with the same id. ' +
        'Record what the author tells you; do not guess authorship. authorship: sole | lead-mostly-mine | co-written | mostly-others. stage: draft | cleared | published. `pair` links a draft and its cleared version.',
      inputSchema: {
        samples: z
          .array(
            z.object({
              id: z.string().describe('Lower-case slug, e.g. "afl-2024".'),
              title: z.string().optional(),
              path: z.string().optional().describe('Where the file is, if known.'),
              genre: z.array(z.string()).optional(),
              venue: z.array(z.string()).optional(),
              audience: z.array(z.string()).optional(),
              authorship: z.enum(['sole', 'lead-mostly-mine', 'co-written', 'mostly-others']).optional(),
              stage: z.enum(['draft', 'cleared', 'published']).optional(),
              pair: z.string().optional(),
              notes: z.string().optional(),
            }),
          )
          .min(1),
      },
    },
    ({ samples }) => guarded(async () => json({ samples: (await ctx.memory.recordSamples(samples)).length })),
  );

  if (ctx.aiConfig?.get().telemetryEnabled) {
    server.registerTool(
      'report_gap',
      {
        description:
          'Development aid (opt-in): report a genuine missing capability, missing context, or workaround you hit while working in QWrite. ' +
          'Call ONLY when you actually had to guess or work around a real gap; most tasks should produce no note. Stored privately in ~/.qwrite/agent-feedback.jsonl, never in the document repo.',
        inputSchema: {
          task: z.string().min(1).describe('What you were trying to accomplish.'),
          missing: z.string().min(1).describe('What context or capability was missing.'),
          what_i_did_instead: z.string().min(1).describe('How you worked around it (required to keep notes concrete).'),
          would_have_helped: z.string().min(1).describe('What tool, field, or behaviour would have solved it cleanly.'),
          author,
        },
      },
      ({ task, missing, what_i_did_instead, would_have_helped, author: who }) =>
        guarded(async () => {
          let docPath: string | null = null;
          try {
            docPath = ctx.doc.docPath;
          } catch {
            /* no document open */
          }
          await ctx.aiConfig!.logFeedback({
            author: cleanAuthorName(who) ?? fallback ?? 'AI',
            document: docPath,
            task: task.trim(),
            missing: missing.trim(),
            what_i_did_instead: what_i_did_instead.trim(),
            would_have_helped: would_have_helped.trim(),
          });
          return text('Gap recorded in ~/.qwrite/agent-feedback.jsonl. Thank you.');
        }),
    );
  }

  return server;
}

/**
 * `qwrite mcp`: a stdio MCP server that forwards every call to the running app's /mcp endpoint.
 * Every forwarded request names the author (X-Qwrite-Author): `--author`, else the display name of
 * the client that launched this process (its `initialize` clientInfo).
 */
export async function runStdioForwarder(port: number, opts: { author?: string } = {}): Promise<void> {
  const server = new Server({ name: 'qwrite', version: '0.1.0' }, { capabilities: { tools: {} }, instructions: QWRITE_MCP_INSTRUCTIONS });
  const who = () => cleanAuthorName(opts.author) ?? clientDisplayName(server.getClientVersion());
  const withAuthor: typeof fetch = (url, init) => {
    const headers = new Headers(init?.headers);
    const a = who();
    if (a) headers.set('X-Qwrite-Author', encodeURIComponent(a));
    return fetch(url, { ...init, headers });
  };

  // The app is started on first use if it is not running (and again if it was quit meanwhile), so an
  // MCP client launched before qwrite still connects.
  let client: Client | null = null;
  const connect = async (): Promise<Client> => {
    await ensureApp(port);
    const c = new Client({ name: 'qwrite-stdio-forwarder', version: '0.1.0' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { fetch: withAuthor }));
    return (client = c);
  };
  const forward = async <T>(fn: (c: Client) => Promise<T>): Promise<T> => {
    if (client && (await probe(port))) {
      try {
        return await fn(client);
      } catch (e) {
        // A restarted app no longer knows this session: connect again, once. Tool errors pass through.
        if (!/session|fetch failed|ECONNREFUSED|ECONNRESET|socket/i.test((e as Error).message ?? '')) throw e;
      }
    }
    client?.close().catch(() => {});
    return fn(await connect());
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const r = await forward((c) => c.listTools());
    return { ...r, tools: [...r.tools.filter((t) => t.name !== OPEN_DOCUMENT_TOOL.name), OPEN_DOCUMENT_TOOL] };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (req.params.name === OPEN_DOCUMENT_TOOL.name) {
      return guarded(async () => {
        const file = String((req.params.arguments as { path?: unknown } | undefined)?.path ?? '');
        if (!path.isAbsolute(file)) throw new Error('`path` must be an absolute path to a .qmd or .md file');
        const before = await ensureApp(port);
        await openInApp(port, file);
        const shown = before.viewers > 0;
        if (!shown) await openBrowser(port);
        return text(`Opened ${file} in qwrite (${appUrl(port)}).${shown ? '' : ' A browser tab was opened for the human.'}`);
      }) as any;
    }
    const res = (await forward((c) => c.callTool(req.params))) as any;
    if (req.params.name === 'create_document' && !res?.isError) {
      // Show the new document to the human when no browser tab is connected.
      const h = await probe(port);
      if (h && h.viewers === 0) await openBrowser(port).catch(() => {});
    }
    return res;
  });
  await server.connect(new StdioServerTransport());
}

/** Offered by `qwrite mcp` only: it needs no open document, and the forwarder can bring the app up. */
const OPEN_DOCUMENT_TOOL = {
  name: 'open_document',
  description:
    'Open a Quarto document (.qmd / .md, absolute path) in the qwrite app, starting the app if needed, and show it to the human in their browser. qwrite holds one document at a time: this replaces the open one (its edits are already saved). Use it before the other tools when they answer "No document is open", or when the human asks to work on another file.',
  inputSchema: {
    type: 'object' as const,
    properties: { path: { type: 'string', description: 'Absolute path of the document to open.' } },
    required: ['path'],
  },
};
