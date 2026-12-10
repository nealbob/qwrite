/**
 * Writing memory (docs/WRITING_MEMORY.md): one fact per Markdown file with YAML front matter, in three
 * stores — the user's (`~/.qwrite/memory/`), a template's (`<template dir>/memory/`, a venue's house
 * style) and the project's (`<document folder>/.qwrite/memory/`). Agents never write memory directly:
 * `propose` writes `<store>/proposed/<id>.md`, and the author accepts or rejects it. Every decision is
 * appended to `<store>/memory-log.jsonl` (the evidence for later consolidation).
 *
 * The document's tags come from the `memory:` key of each template it uses (qwrite-template.yml) and
 * its front matter's `qwrite:` key (`qwrite: {genre: report, venue: ABARES}`).
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import YAML from 'yaml';
import {
  MEMORY_KINDS,
  emptyMemoryTags,
  isMemoryName,
  memoryApplies,
  mergeMemoryTags,
  normalizeMemoryTags,
  sortMemories,
  splitExtensionFormat,
  type MemoryEntry,
  type MemoryKind,
  type MemoryProposal,
  type MemoryResponse,
  type MemoryScope,
  type MemoryStoreInfo,
  type MemoryTags,
} from '@qwrite/core';
import { HttpError, Mutex } from './util.js';
import { SPEC_FILE, findExtensionDir, formatKeys, parentTemplate } from './template.js';

/** What the open document contributes: its folder, front matter and the templates its formats use. */
export interface MemoryDocContext {
  dir: string;
  meta: Record<string, unknown>;
}

export interface ProposeMemoryRequest {
  scope: MemoryScope;
  /** Scope 'template': which template (default: the only one the document uses). */
  template?: string;
  name: string;
  /** 'delete' removes the memory `name`; the other fields are then ignored. */
  action?: 'set' | 'delete';
  kind?: string;
  appliesTo?: unknown;
  evidence?: string[];
  text?: string;
  rationale?: string;
}

export interface WritingSample {
  id: string;
  title?: string;
  path?: string;
  genre?: string[] | string;
  venue?: string[] | string;
  audience?: string[] | string;
  /** sole | lead-mostly-mine | co-written | mostly-others */
  authorship?: string;
  /** draft | cleared | published */
  stage?: string;
  /** Id of the draft or cleared version of the same work (draft/cleared pairs). */
  pair?: string;
  notes?: string;
}

const README = `# Writing memory

QWrite keeps what it learns about your writing here, one fact per file.
Each file has YAML front matter:

    ---
    kind: voice          # mechanics | voice | structure | terminology | dislike | other
    applies_to:          # leave out to apply to everything
      genre: [journal-article]
      venue: [jqas]
      audience: [economists]
    evidence: [sample:afl-2024]
    ---
    Leads paragraphs with the claim, then the evidence.

Agents propose changes (in proposed/); you accept or reject them in QWrite
(File > Writing memory…). You can also edit these files by hand.
`;

const now = () => new Date().toISOString();

function frontMatter(src: string): { data: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { data: {}, body: src.trim() };
  let data: unknown;
  try {
    data = YAML.parse(m[1]);
  } catch {
    data = {};
  }
  return { data: data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}, body: src.slice(m[0].length).trim() };
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' || typeof x === 'number').map(String) : typeof v === 'string' && v ? [v] : []);
const asKind = (v: unknown): MemoryKind => ((MEMORY_KINDS as readonly string[]).includes(String(v)) ? (v as MemoryKind) : 'other');

function tagsYaml(t: MemoryTags): Record<string, string[]> | undefined {
  const o: Record<string, string[]> = {};
  for (const k of ['genre', 'venue', 'audience'] as const) if (t[k].length) o[k] = t[k];
  return Object.keys(o).length ? o : undefined;
}

export function serializeMemory(e: Pick<MemoryEntry, 'kind' | 'appliesTo' | 'evidence' | 'text' | 'updated'>, extra: Record<string, unknown> = {}): string {
  const data: Record<string, unknown> = { ...extra, kind: e.kind };
  const at = tagsYaml(e.appliesTo);
  if (at) data.applies_to = at;
  if (e.evidence.length) data.evidence = e.evidence;
  if (e.updated) data.updated = e.updated;
  // Short lists stay on one line (`genre: [journal-article]`), as people write them by hand.
  const doc = new YAML.Document(data);
  YAML.visit(doc, { Seq: (_k, n) => void (n.flow = true) });
  return `---\n${doc.toString({ flowCollectionPadding: false }).trimEnd()}\n---\n${e.text.trim()}\n`;
}

export function parseMemory(src: string, where: { scope: MemoryScope; template?: string; name: string }): MemoryEntry {
  const { data, body } = frontMatter(src);
  return {
    ...where,
    kind: asKind(data.kind),
    appliesTo: normalizeMemoryTags(data.applies_to),
    evidence: strList(data.evidence),
    text: body,
    ...(typeof data.updated === 'string' ? { updated: data.updated } : {}),
  };
}

/** `user/<name>`, `template:<t>/<name>`, `project/<name>`. */
export const memoryKey = (e: { scope: MemoryScope; template?: string; name: string }) => `${storeKey(e)}/${e.name}`;

function storeKey(s: { scope: MemoryScope; template?: string }): string {
  return s.scope === 'template' ? `template:${s.template}` : s.scope;
}

async function writeAtomic(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

export class MemoryService {
  private lock = new Mutex();
  /** `qwriteDir` is the per-user folder (`~/.qwrite`). */
  constructor(
    private readonly qwriteDir: string,
    private readonly docContext: () => Promise<MemoryDocContext | null>,
    private readonly onChange: () => void = () => {},
  ) {}

  get userDir(): string {
    return path.join(this.qwriteDir, 'memory');
  }

  get samplesFile(): string {
    return path.join(this.qwriteDir, 'samples.yaml');
  }

  /** The stores open to the current document (always the user's), and the document's tags. */
  async stores(): Promise<{ stores: MemoryStoreInfo[]; docTags: MemoryTags | null }> {
    const stores: MemoryStoreInfo[] = [{ scope: 'user', dir: this.userDir }];
    const ctx = await this.docContext();
    if (!ctx) return { stores, docTags: null };
    const tags: MemoryTags[] = [];
    const seen = new Set<string>();
    for (const k of formatKeys(ctx.meta)) {
      const x = splitExtensionFormat(k);
      if (!x || seen.has(x.template)) continue;
      seen.add(x.template);
      const hit = findExtensionDir(ctx.dir, x.template);
      if (!hit?.hasSpec) continue;
      // A document's own styles hold a copy of their template's memory: it keeps the template's name.
      stores.push({ scope: 'template', template: parentTemplate(ctx.dir, x.template)?.name ?? x.template, dir: path.join(hit.dir, 'memory') });
      try {
        const spec = YAML.parse(await fs.readFile(path.join(hit.dir, SPEC_FILE), 'utf8'));
        tags.push(normalizeMemoryTags(spec?.memory));
      } catch {
        /* unreadable spec: no tags from it */
      }
    }
    stores.push({ scope: 'project', dir: path.join(ctx.dir, '.qwrite', 'memory') });
    const q = ctx.meta.qwrite;
    tags.push(normalizeMemoryTags(q && typeof q === 'object' ? q : null));
    return { stores, docTags: mergeMemoryTags(...tags) };
  }

  private async readStore(s: MemoryStoreInfo): Promise<MemoryEntry[]> {
    let names: string[];
    try {
      names = await fs.readdir(s.dir);
    } catch {
      return [];
    }
    const out: MemoryEntry[] = [];
    for (const f of names) {
      const name = f.replace(/\.md$/, '');
      if (name === f || !isMemoryName(name)) continue;
      try {
        out.push(parseMemory(await fs.readFile(path.join(s.dir, f), 'utf8'), { scope: s.scope, template: s.template, name }));
      } catch {
        /* vanished or unreadable */
      }
    }
    return out;
  }

  private async readProposals(s: MemoryStoreInfo, current: MemoryEntry[]): Promise<MemoryProposal[]> {
    const dir = path.join(s.dir, 'proposed');
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      return [];
    }
    const out: MemoryProposal[] = [];
    for (const f of names) {
      if (!/^[a-z0-9-]+\.md$/.test(f)) continue;
      try {
        const src = await fs.readFile(path.join(dir, f), 'utf8');
        const { data } = frontMatter(src);
        const name = String(data.name ?? '');
        if (!isMemoryName(name)) continue;
        const entry = parseMemory(src, { scope: s.scope, template: s.template, name });
        delete entry.updated;
        out.push({
          id: `${storeKey(s)}/${f.slice(0, -3)}`,
          action: data.action === 'delete' ? 'delete' : 'set',
          entry,
          current: current.find((e) => e.name === name) ?? null,
          rationale: typeof data.rationale === 'string' ? data.rationale : '',
          proposedBy: typeof data.proposed_by === 'string' ? data.proposed_by : '',
          proposedAt: typeof data.proposed_at === 'string' ? data.proposed_at : '',
        });
      } catch {
        /* vanished or unreadable */
      }
    }
    return out.sort((a, b) => a.proposedAt.localeCompare(b.proposedAt));
  }

  /** Everything in the open stores; with `docTags`, each entry says whether it applies to the document. */
  async list(): Promise<MemoryResponse> {
    const { stores, docTags } = await this.stores();
    const entries: MemoryEntry[] = [];
    const proposals: MemoryProposal[] = [];
    for (const s of stores) {
      const e = await this.readStore(s);
      entries.push(...e);
      proposals.push(...(await this.readProposals(s, e)));
    }
    const applies: Record<string, boolean> = {};
    for (const e of entries) applies[memoryKey(e)] = e.scope !== 'user' || !docTags || memoryApplies(e, docTags);
    return { docTags, stores, entries: sortMemories(entries), proposals, applies };
  }

  private async storeFor(scope: MemoryScope, template?: string): Promise<MemoryStoreInfo> {
    const { stores } = await this.stores();
    const all = stores.filter((s) => s.scope === scope);
    if (scope === 'project' && !all.length) throw new HttpError(409, 'project memory needs an open document');
    if (scope === 'template') {
      if (!all.length) throw new HttpError(409, "template memory needs an open document whose formats use a QWrite template (format: <template>-docx etc.)");
      const hit = template ? all.find((s) => s.template === template) : all.length === 1 ? all[0] : undefined;
      if (!hit) throw new HttpError(400, `name the template: one of ${all.map((s) => s.template).join(', ')}`);
      return hit;
    }
    return all[0];
  }

  propose(req: ProposeMemoryRequest, proposedBy: string): Promise<MemoryProposal> {
    return this.lock.run(async () => {
    if (!['user', 'template', 'project'].includes(req.scope)) throw new HttpError(400, 'scope must be user, template or project');
    const name = String(req.name ?? '');
    if (!isMemoryName(name)) throw new HttpError(400, `name must be a lower-case slug (letters, digits, "-"; up to 64): ${JSON.stringify(name)}`);
    const action = req.action === 'delete' ? 'delete' : 'set';
    const store = await this.storeFor(req.scope, req.template);
    const current = (await this.readStore(store)).find((e) => e.name === name) ?? null;
    if (action === 'delete' && !current) throw new HttpError(404, `no ${req.scope} memory named ${name}`);
    const text = String(req.text ?? '').trim();
    if (action === 'set' && !text) throw new HttpError(400, '`text` is required');
    if (req.kind !== undefined && !(MEMORY_KINDS as readonly string[]).includes(req.kind)) throw new HttpError(400, `kind must be one of ${MEMORY_KINDS.join(', ')}`);
    const entry: MemoryEntry =
      action === 'delete'
        ? { ...current!, updated: undefined }
        : {
            scope: store.scope,
            template: store.template,
            name,
            kind: asKind(req.kind ?? current?.kind ?? 'other'),
            appliesTo: req.appliesTo === undefined ? (current?.appliesTo ?? emptyMemoryTags()) : normalizeMemoryTags(req.appliesTo),
            evidence: Array.isArray(req.evidence) ? req.evidence.map(String) : (current?.evidence ?? []),
            text,
          };
    // One pending proposal per memory: a newer one replaces it.
    const dir = path.join(store.dir, 'proposed');
    for (const p of await this.readProposals(store, [])) if (p.entry.name === name) await fs.rm(path.join(dir, `${p.id.split('/').pop()}.md`), { force: true });
    const file = `${name}-${randomBytes(3).toString('hex')}`;
    const proposedAt = now();
    const rationale = String(req.rationale ?? '').trim();
    await this.ensureReadme(store);
    await writeAtomic(path.join(dir, `${file}.md`), serializeMemory(entry, { name, action, ...(rationale ? { rationale } : {}), proposed_by: proposedBy, proposed_at: proposedAt }));
    this.onChange();
    return { id: `${storeKey(store)}/${file}`, action, entry, current, rationale, proposedBy, proposedAt };
    });
  }

  private async findProposal(id: string): Promise<{ store: MemoryStoreInfo; proposal: MemoryProposal; file: string }> {
    const { stores } = await this.stores();
    for (const s of stores) {
      if (!id.startsWith(`${storeKey(s)}/`)) continue;
      const p = (await this.readProposals(s, await this.readStore(s))).find((x) => x.id === id);
      if (p) return { store: s, proposal: p, file: path.join(s.dir, 'proposed', `${id.split('/').pop()}.md`) };
    }
    throw new HttpError(404, `no memory proposal ${id} (already decided, or its document is not open)`);
  }

  /** Remove a decided proposal's file, and the proposed/ folder once it is empty. */
  private async dropProposal(file: string): Promise<void> {
    await fs.rm(file, { force: true });
    await fs.rmdir(path.dirname(file)).catch(() => {});
  }

  private async log(store: MemoryStoreInfo, rec: Record<string, unknown>): Promise<void> {
    await fs.mkdir(store.dir, { recursive: true });
    await fs.appendFile(path.join(store.dir, 'memory-log.jsonl'), JSON.stringify({ timestamp: now(), ...rec }) + '\n', 'utf8');
  }

  private async ensureReadme(store: MemoryStoreInfo): Promise<void> {
    if (store.scope !== 'user') return;
    const f = path.join(store.dir, 'README.md');
    if (!fsSync.existsSync(f)) await writeAtomic(f, README);
  }

  /** Accept a proposal; `text` replaces the proposed text (the author's edit). */
  accept(id: string, opts: { text?: string; reviewer?: string } = {}): Promise<MemoryEntry | null> {
    return this.lock.run(async () => {
    const { store, proposal, file } = await this.findProposal(id);
    const target = path.join(store.dir, `${proposal.entry.name}.md`);
    let saved: MemoryEntry | null = null;
    if (proposal.action === 'delete') await fs.rm(target, { force: true });
    else {
      const edited = typeof opts.text === 'string' && opts.text.trim() && opts.text.trim() !== proposal.entry.text;
      saved = { ...proposal.entry, text: edited ? opts.text!.trim() : proposal.entry.text, updated: now() };
      await writeAtomic(target, serializeMemory(saved));
    }
    await this.dropProposal(file);
    await this.log(store, {
      action: 'accept',
      proposal: proposal.action,
      name: proposal.entry.name,
      proposedBy: proposal.proposedBy,
      reviewer: opts.reviewer,
      rationale: proposal.rationale,
      previous: proposal.current?.text ?? null,
      proposed: proposal.action === 'set' ? proposal.entry.text : null,
      ...(saved && saved.text !== proposal.entry.text ? { edited: saved.text } : {}),
    });
    this.onChange();
    return saved;
    });
  }

  reject(id: string, opts: { reason?: string; reviewer?: string } = {}): Promise<void> {
    return this.lock.run(async () => {
    const { store, proposal, file } = await this.findProposal(id);
    await this.dropProposal(file);
    await this.log(store, {
      action: 'reject',
      proposal: proposal.action,
      name: proposal.entry.name,
      proposedBy: proposal.proposedBy,
      reviewer: opts.reviewer,
      rationale: proposal.rationale,
      proposed: proposal.action === 'set' ? proposal.entry.text : null,
      ...(opts.reason ? { reason: opts.reason } : {}),
    });
    this.onChange();
    });
  }

  /** The author deletes a memory directly. */
  remove(scope: MemoryScope, name: string, template?: string, reviewer?: string): Promise<void> {
    return this.lock.run(async () => {
    if (!isMemoryName(name)) throw new HttpError(400, 'bad memory name');
    const store = await this.storeFor(scope, template);
    const f = path.join(store.dir, `${name}.md`);
    if (!fsSync.existsSync(f)) throw new HttpError(404, `no ${scope} memory named ${name}`);
    const prev = await fs.readFile(f, 'utf8');
    await fs.rm(f);
    await this.log(store, { action: 'delete', name, reviewer, previous: frontMatter(prev).body });
    this.onChange();
    });
  }

  // ---------------------------------------------------------------- writing samples (seeding)

  async samples(): Promise<WritingSample[]> {
    try {
      const v = YAML.parse(await fs.readFile(this.samplesFile, 'utf8'));
      return Array.isArray(v?.samples) ? v.samples : [];
    } catch {
      return [];
    }
  }

  /** Add or replace samples by id in `~/.qwrite/samples.yaml`. */
  recordSamples(add: WritingSample[]): Promise<WritingSample[]> {
    return this.lock.run(async () => {
    const list = await this.samples();
    for (const s of add) {
      const id = String(s?.id ?? '').trim();
      if (!isMemoryName(id)) throw new HttpError(400, `sample id must be a lower-case slug: ${JSON.stringify(s?.id)}`);
      const clean: WritingSample = { id };
      for (const k of ['title', 'path', 'authorship', 'stage', 'pair', 'notes'] as const) if (typeof s[k] === 'string' && s[k]) clean[k] = s[k];
      const t = normalizeMemoryTags(s);
      for (const k of ['genre', 'venue', 'audience'] as const) if (t[k].length) clean[k] = t[k];
      const i = list.findIndex((x) => x.id === id);
      if (i >= 0) list[i] = clean;
      else list.push(clean);
    }
    await writeAtomic(this.samplesFile, `# Writing samples: past work QWrite's memory was seeded from (docs/WRITING_MEMORY.md).\n${YAML.stringify({ samples: list })}`);
    return list;
    });
  }
}
