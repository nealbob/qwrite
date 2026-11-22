/**
 * Zotero as a reference library: qwrite keeps a small search index of the user's
 * Zotero libraries and exports items as BibTeX into the document's .bib on demand.
 * The .bib stays what Pandoc / Quarto render with; Zotero is where references are found.
 *
 * Two sources, one API (Zotero Web API v3):
 * - web:   https://api.zotero.org with a personal API key (zotero.org/settings/keys);
 *          the user's library and every group the key can read. Synced incrementally
 *          (library versions, `since`, `/deleted`).
 * - local: the Zotero 7 desktop app's local API (http://127.0.0.1:23119/api, enabled in
 *          Zotero's settings), user library only, no key; re-read in full on each sync.
 *
 * Machine-level state lives in the qwrite home folder (never in a project):
 * `zotero.json` (connection, API key) and `zotero-cache/<library>.json` (the index).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ZoteroHit, ZoteroLibrary, ZoteroStatus } from '@qwrite/core';
import { HttpError, Mutex } from './util.js';

export const ZOTERO_WEB = 'https://api.zotero.org';
export const ZOTERO_LOCAL = 'http://127.0.0.1:23119/api';

/** Item types that are not references. */
const SKIP_TYPES = new Set(['attachment', 'note', 'annotation']);
/** A sync older than this is redone (in the background) when the library is searched. */
const STALE_MS = 10 * 60_000;

interface Config {
  source: 'web' | 'local';
  apiKey?: string;
  userId?: number;
  account?: string;
  /** Libraries to index, e.g. 'users/123', 'groups/456'. */
  libraries: Array<{ id: string; name: string }>;
  /** The API key may write to the user's library. */
  canWrite?: boolean;
  /** Also save references added from Crossref / a DOI / BibTeX to the user's Zotero library. */
  saveNew?: boolean;
  /** The collection new references go into (else the library root). */
  saveCollection?: { key: string; name: string };
}

/** Tag on items qwrite saves to Zotero, so the user can find (and check) them. */
export const SAVED_TAG = 'added-by-qwrite';

/** What the index keeps of an item. */
export interface IndexedItem {
  key: string;
  title: string;
  /** Family (or single-field) names of the authors, else the editors. */
  names: string[];
  year: string;
  container: string;
  doi: string;
  citationKey?: string;
}

interface LibraryCache {
  version: number;
  items: Record<string, IndexedItem>;
}

type Fetch = typeof fetch;

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** The index entry for a Zotero item (`{ key, data, meta }` as the API returns it), or null for non-references. */
export function indexItem(it: any): IndexedItem | null {
  const d = it?.data ?? {};
  if (!it?.key || SKIP_TYPES.has(d.itemType) || d.deleted) return null;
  const creators: any[] = Array.isArray(d.creators) ? d.creators : [];
  const pick = (type: string) => creators.filter((c) => c.creatorType === type).map((c) => String(c.lastName ?? c.name ?? '').trim()).filter(Boolean);
  const authors = pick('author');
  const names = authors.length ? authors : pick('editor').length ? pick('editor') : creators.map((c) => String(c.lastName ?? c.name ?? '')).filter(Boolean);
  const extra = String(d.extra ?? '');
  const year = /\d{4}/.exec(String(it.meta?.parsedDate ?? d.date ?? ''))?.[0] ?? '';
  const citationKey = String(d.citationKey ?? '').trim() || /^\s*Citation Key:\s*(\S+)/im.exec(extra)?.[1];
  return {
    key: it.key,
    title: String(d.title ?? '').trim(),
    names,
    year,
    container: String(d.publicationTitle || d.bookTitle || d.proceedingsTitle || d.websiteTitle || d.university || d.institution || d.publisher || '').trim(),
    doi: String(d.DOI || /^\s*DOI:\s*(\S+)/im.exec(extra)?.[1] || '').trim(),
    ...(citationKey ? { citationKey } : {}),
  };
}

export function authorsLabel(names: string[]): string {
  if (names.length > 2) return `${names[0]} et al.`;
  return names.join(' & ');
}

/** Items matching every word of the query (in key, names, year, title, container or DOI), best first. */
export function searchIndex(items: IndexedItem[], q: string, limit: number): IndexedItem[] {
  const terms = fold(q).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const scored: Array<{ it: IndexedItem; score: number }> = [];
  for (const it of items) {
    const names = fold(it.names.join(' '));
    const hay = `${fold(it.citationKey ?? '')} ${names} ${it.year} ${fold(it.title)} ${fold(it.container)} ${fold(it.doi)}`;
    if (!terms.every((t) => hay.includes(t))) continue;
    // Prefer author / year / key matches over words found only in a title.
    let score = 0;
    for (const t of terms) {
      if (names.split(/\s+/).some((n) => n.startsWith(t))) score += 3;
      else if (it.year === t || (it.citationKey && fold(it.citationKey).startsWith(t))) score += 3;
      else if (fold(it.title).split(/\W+/).some((w) => w.startsWith(t))) score += 1;
    }
    scored.push({ it, score });
  }
  scored.sort((a, b) => b.score - a.score || Number(b.it.year || 0) - Number(a.it.year || 0));
  return scored.slice(0, limit).map((x) => x.it);
}

export class ZoteroService {
  private config: Config | null = null;
  private caches = new Map<string, LibraryCache>();
  private loaded: Promise<void>;
  private lock = new Mutex();
  private syncing: Promise<void> | null = null;
  private lastSync?: Date;
  private lastError?: string;

  constructor(
    /** The qwrite home folder (`~/.qwrite`). */
    private home: string,
    private opts: { fetch?: Fetch; webBase?: string; localBase?: string } = {},
  ) {
    this.loaded = this.load();
  }

  private get configFile() {
    return path.join(this.home, 'zotero.json');
  }
  private cacheFile(lib: string) {
    return path.join(this.home, 'zotero-cache', `${lib.replace(/\//g, '-')}.json`);
  }
  private get base() {
    return this.config?.source === 'local' ? (this.opts.localBase ?? process.env.QWRITE_ZOTERO_LOCAL ?? ZOTERO_LOCAL) : (this.opts.webBase ?? process.env.QWRITE_ZOTERO_WEB ?? ZOTERO_WEB);
  }

  private async load(): Promise<void> {
    try {
      const c = JSON.parse(await fs.readFile(this.configFile, 'utf8'));
      if (c && (c.source === 'web' || c.source === 'local') && Array.isArray(c.libraries)) this.config = c;
    } catch {
      return;
    }
    for (const lib of this.config?.libraries ?? []) {
      try {
        const c = JSON.parse(await fs.readFile(this.cacheFile(lib.id), 'utf8'));
        if (c && typeof c.version === 'number' && c.items) {
          this.caches.set(lib.id, c);
          // The index's age is when it was last written (a sync).
          const t = (await fs.stat(this.cacheFile(lib.id))).mtime;
          if (!this.lastSync || t > this.lastSync) this.lastSync = t;
        }
      } catch {
        /* not synced yet */
      }
    }
  }

  private async save(): Promise<void> {
    await fs.mkdir(this.home, { recursive: true });
    if (!this.config) {
      await fs.rm(this.configFile, { force: true });
      return;
    }
    // The API key is a credential: the file is for this user only (where the OS honours modes).
    await fs.writeFile(this.configFile, JSON.stringify(this.config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  }

  private async saveCache(lib: string, c: LibraryCache): Promise<void> {
    const f = this.cacheFile(lib);
    await fs.mkdir(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(c), 'utf8');
    await fs.rename(tmp, f);
  }

  // ------------------------------------------------------------------ HTTP

  private async get(url: string, extra: Record<string, string> = {}): Promise<Response> {
    const headers: Record<string, string> = { 'Zotero-API-Version': '3', ...extra };
    if (this.config?.source === 'web' && this.config.apiKey) headers['Zotero-API-Key'] = this.config.apiKey;
    const f = this.opts.fetch ?? fetch;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await f(url, { headers, signal: AbortSignal.timeout(20_000) });
      } catch (e) {
        const local = this.config?.source === 'local';
        throw new HttpError(502, local ? 'Cannot reach the Zotero desktop app. Is Zotero running, with "Allow other applications on this computer to communicate with Zotero" ticked (Settings > Advanced)?' : `Cannot reach Zotero (offline?): ${(e as Error).message}`);
      }
      // Rate limited: wait as asked (once), then give up.
      if ((res.status === 429 || res.status === 503) && attempt === 0) {
        const wait = Math.min(30, Number(res.headers.get('Retry-After') ?? res.headers.get('Backoff') ?? 5)) * 1000;
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      if (res.status === 403) throw new HttpError(403, 'Zotero refused the request: check that the API key can read this library.');
      if (!res.ok && res.status !== 304) throw new HttpError(502, `Zotero returned ${res.status} for ${url.replace(/key=[^&]+/, 'key=…')}`);
      return res;
    }
  }

  // ------------------------------------------------------------------ connection

  async status(): Promise<ZoteroStatus> {
    await this.loaded;
    if (!this.config) return { connected: false, libraries: [], syncing: false };
    const libraries: ZoteroLibrary[] = this.config.libraries.map((l) => ({ ...l, items: Object.keys(this.caches.get(l.id)?.items ?? {}).length }));
    return {
      connected: true,
      source: this.config.source,
      ...(this.config.account ? { account: this.config.account } : {}),
      libraries,
      ...(this.lastSync ? { lastSync: this.lastSync.toISOString() } : {}),
      syncing: !!this.syncing,
      ...(this.lastError ? { error: this.lastError } : {}),
      canWrite: !!(this.config.canWrite && this.config.source === 'web'),
      saveNew: this.savesNew(),
      ...(this.config.saveCollection ? { saveCollection: this.config.saveCollection } : {}),
    };
  }

  /** Change the "save new references to Zotero" settings. */
  async setOptions(o: { saveNew?: boolean; saveCollection?: { key: string; name: string } | null }): Promise<ZoteroStatus> {
    await this.loaded;
    await this.lock.run(async () => {
      if (!this.config) throw new HttpError(409, 'Zotero is not connected.');
      if (o.saveNew !== undefined) {
        if (o.saveNew && !(this.config.canWrite && this.config.source === 'web'))
          throw new HttpError(400, 'This connection cannot write to Zotero: connect with a zotero.org API key that has "Allow write access" ticked.');
        this.config.saveNew = !!o.saveNew;
      }
      if (o.saveCollection !== undefined) {
        if (o.saveCollection === null) delete this.config.saveCollection;
        else if (/^[A-Z0-9]{8}$/.test(o.saveCollection.key)) this.config.saveCollection = { key: o.saveCollection.key, name: String(o.saveCollection.name ?? '') };
        else throw new HttpError(400, 'not a Zotero collection key');
      }
      await this.save();
    });
    return this.status();
  }

  /** Should references added from elsewhere also be saved to Zotero? */
  savesNew(): boolean {
    return !!(this.config?.saveNew && this.config.canWrite && this.config.source === 'web');
  }

  /** Collections of the user's library (for choosing where new references go), named "Parent / Child". */
  async collections(): Promise<Array<{ key: string; name: string }>> {
    await this.loaded;
    if (!this.config?.userId) return [];
    const all: any[] = [];
    for (let start = 0; ; ) {
      const res = await this.get(`${this.base}/users/${this.config.userId}/collections?limit=100&start=${start}`);
      const page = (await res.json()) as any[];
      all.push(...page);
      start += page.length;
      if (!page.length || start >= Number(res.headers.get('Total-Results') ?? start)) break;
    }
    const byKey = new Map(all.map((c) => [c.key, c]));
    const full = (c: any, depth = 0): string => {
      const parent = depth < 20 && c.data?.parentCollection && byKey.get(c.data.parentCollection);
      return (parent ? full(parent, depth + 1) + ' / ' : '') + String(c.data?.name ?? c.key);
    };
    return all.map((c) => ({ key: c.key, name: full(c) })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Save a reference (CSL-JSON, as read from the .bib) to the user's Zotero library, tagged
   * SAVED_TAG, in the chosen collection. An item with the same DOI already in the index is reused.
   * Returns the item id (`users/1/items/KEY`) and whether it was created.
   */
  async saveReference(csl: Record<string, any>): Promise<{ id: string; created: boolean }> {
    await this.loaded;
    if (!this.savesNew() || !this.config?.userId) throw new HttpError(409, 'Saving to Zotero is not switched on.');
    const lib = `users/${this.config.userId}`;
    const doi = String(csl.DOI ?? '').trim().toLowerCase();
    if (doi) {
      const same = Object.values(this.caches.get(lib)?.items ?? {}).find((it) => it.doi.toLowerCase() === doi);
      if (same) return { id: `${lib}/items/${same.key}`, created: false };
    }
    const item = cslToZotero(csl, [SAVED_TAG], this.config.saveCollection ? [this.config.saveCollection.key] : []);
    const f = this.opts.fetch ?? fetch;
    let res: Response;
    try {
      res = await f(`${this.base}/${lib}/items`, {
        method: 'POST',
        headers: {
          'Zotero-API-Version': '3',
          'Zotero-API-Key': this.config.apiKey ?? '',
          'Content-Type': 'application/json',
          'Zotero-Write-Token': Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(''),
        },
        body: JSON.stringify([item]),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new HttpError(502, `Cannot reach Zotero (offline?): ${(e as Error).message}`);
    }
    if (res.status === 403) throw new HttpError(403, 'Zotero refused the new item: the API key cannot write to your library.');
    if (!res.ok) throw new HttpError(502, `Zotero returned ${res.status} when saving the reference`);
    const out: any = await res.json();
    const ok = out?.successful?.['0'] ?? out?.success?.['0'];
    const key = typeof ok === 'string' ? ok : ok?.key;
    if (!key) throw new HttpError(502, `Zotero did not save the reference: ${JSON.stringify(out?.failed?.['0']?.message ?? out?.failed ?? out)}`);
    // Into the index right away (the next sync confirms it).
    const indexed = indexItem({ key, data: item });
    const cache = this.caches.get(lib);
    if (cache && indexed) cache.items[key] = indexed;
    return { id: `${lib}/items/${key}`, created: true };
  }

  isConnected(): boolean {
    return !!this.config;
  }

  /** Connect to zotero.org with an API key: finds the user and the groups the key can read, then syncs. */
  async connectWeb(apiKey: string): Promise<ZoteroStatus> {
    await this.loaded;
    const key = apiKey.trim();
    if (!/^[A-Za-z0-9]{10,64}$/.test(key)) throw new HttpError(400, 'That does not look like a Zotero API key (letters and digits, from zotero.org/settings/keys).');
    return this.lock.run(async () => {
      const prev = this.config;
      this.config = { source: 'web', apiKey: key, libraries: [] };
      try {
        const res = await this.get(`${this.base}/keys/current`);
        const info: any = await res.json();
        const userId = Number(info.userID);
        if (!userId) throw new HttpError(400, 'Zotero did not accept that API key.');
        const libraries: Config['libraries'] = [];
        if (info.access?.user?.library) libraries.push({ id: `users/${userId}`, name: 'My Library' });
        const groupAccess = info.access?.groups ?? {};
        if (Object.keys(groupAccess).some((g) => groupAccess[g]?.library)) {
          const gr = await this.get(`${this.base}/users/${userId}/groups?limit=100`);
          for (const g of (await gr.json()) as any[]) {
            const ok = groupAccess.all?.library || groupAccess[String(g.id)]?.library;
            if (ok) libraries.push({ id: `groups/${g.id}`, name: String(g.data?.name ?? `Group ${g.id}`) });
          }
        }
        if (!libraries.length) throw new HttpError(400, 'That API key cannot read any library. Create one with "Allow library access" ticked.');
        this.config = { source: 'web', apiKey: key, userId, account: String(info.username ?? ''), libraries, canWrite: !!info.access?.user?.write, saveNew: false };
        await this.resetCaches();
        await this.save();
      } catch (e) {
        this.config = prev;
        throw e;
      }
    }).then(async () => {
      await this.sync().catch(() => {});
      return this.status();
    });
  }

  /** Connect to the Zotero desktop app on this computer (its local API). */
  async connectLocal(): Promise<ZoteroStatus> {
    await this.loaded;
    await this.lock.run(async () => {
      const prev = this.config;
      this.config = { source: 'local', libraries: [{ id: 'users/0', name: 'My Library (Zotero desktop)' }] };
      try {
        await this.get(`${this.base}/users/0/items/top?limit=1&format=json`);
        await this.resetCaches();
        await this.save();
      } catch (e) {
        this.config = prev;
        throw e;
      }
    });
    await this.sync().catch(() => {});
    return this.status();
  }

  async disconnect(): Promise<ZoteroStatus> {
    await this.loaded;
    await this.lock.run(async () => {
      await this.resetCaches();
      this.config = null;
      this.lastSync = undefined;
      this.lastError = undefined;
      await this.save();
    });
    return this.status();
  }

  private async resetCaches(): Promise<void> {
    this.caches.clear();
    await fs.rm(path.join(this.home, 'zotero-cache'), { recursive: true, force: true });
  }

  // ------------------------------------------------------------------ sync

  /** Bring the index up to date (one sync at a time; callers share a running one). */
  sync(): Promise<void> {
    if (this.syncing) return this.syncing;
    this.syncing = this.lock
      .run(async () => {
        await this.loaded;
        if (!this.config) return;
        try {
          for (const lib of this.config.libraries) await this.syncLibrary(lib.id);
          this.lastSync = new Date();
          this.lastError = undefined;
        } catch (e) {
          this.lastError = (e as Error).message;
          throw e;
        }
      })
      .finally(() => {
        this.syncing = null;
      });
    return this.syncing;
  }

  private async syncLibrary(lib: string): Promise<void> {
    const local = this.config?.source === 'local';
    const prev = this.caches.get(lib);
    const since = local || !prev ? 0 : prev.version;
    const items: Record<string, IndexedItem> = since ? { ...prev!.items } : {};
    let version = since;
    let start = 0;
    for (;;) {
      const url = `${this.base}/${lib}/items?format=json&includeTrashed=1&limit=100&start=${start}${since ? `&since=${since}` : ''}`;
      const res = await this.get(url, since && start === 0 ? { 'If-Modified-Since-Version': String(since) } : {});
      if (res.status === 304) return;
      version = Math.max(version, Number(res.headers.get('Last-Modified-Version') ?? 0));
      const page = (await res.json()) as any[];
      for (const it of page) {
        const x = indexItem(it);
        if (x) items[x.key] = x;
        else if (it?.key) delete items[it.key];
      }
      start += page.length;
      const total = Number(res.headers.get('Total-Results') ?? start);
      if (!page.length || start >= total) break;
    }
    if (since) {
      const res = await this.get(`${this.base}/${lib}/deleted?since=${since}`);
      const del: any = await res.json();
      for (const k of del?.items ?? []) delete items[k];
    }
    const cache = { version, items };
    this.caches.set(lib, cache);
    await this.saveCache(lib, cache);
  }

  /** Sync in the background when the index is missing or old. */
  private freshen(): void {
    if (!this.config || this.syncing) return;
    if (this.lastSync && Date.now() - this.lastSync.getTime() < STALE_MS) return;
    void this.sync().catch(() => {});
  }

  // ------------------------------------------------------------------ search, export

  /** Search the index. The first search after start-up (or a while) also syncs, in the background. */
  async search(q: string, limit = 20): Promise<ZoteroHit[]> {
    await this.loaded;
    if (!this.config) return [];
    if (!this.caches.size) await this.sync().catch(() => {});
    else this.freshen();
    const all: Array<IndexedItem & { lib: string }> = [];
    for (const [lib, c] of this.caches) for (const it of Object.values(c.items)) all.push({ ...it, lib });
    const names = new Map(this.config.libraries.map((l) => [l.id, l.name]));
    return (searchIndex(all, q, limit) as Array<IndexedItem & { lib: string }>).map((it) => ({
      id: `${it.lib}/items/${it.key}`,
      library: names.get(it.lib) ?? it.lib,
      title: it.title,
      authors: authorsLabel(it.names),
      year: it.year,
      container: it.container,
      doi: it.doi,
      ...(it.citationKey ? { citationKey: it.citationKey } : {}),
    }));
  }

  /** The indexed item for an id (`users/1/items/KEY`), if known. */
  async item(id: string): Promise<IndexedItem | null> {
    await this.loaded;
    const m = /^((?:users|groups)\/\d+)\/items\/([A-Z0-9]+)$/.exec(id);
    if (!m) return null;
    return this.caches.get(m[1])?.items[m[2]] ?? null;
  }

  /**
   * The item as BibTeX, one entry: Zotero's own export, or (if that is unavailable, e.g. an older
   * desktop app) one built here from the item's fields. `citationKey` is the item's own key, if any.
   */
  async exportBibtex(id: string): Promise<{ bibtex: string; citationKey?: string }> {
    await this.loaded;
    if (!this.config) throw new HttpError(409, 'Zotero is not connected.');
    const m = /^((?:users|groups)\/\d+)\/items\/([A-Z0-9]+)$/.exec(id);
    if (!m || !this.config.libraries.some((l) => l.id === m[1])) throw new HttpError(400, `not an item of a connected Zotero library: ${id}`);
    const res = await this.get(`${this.base}/${m[1]}/items/${m[2]}?format=json`);
    const item: any = await res.json();
    const citationKey = indexItem(item)?.citationKey;
    try {
      const r = await this.get(`${this.base}/${m[1]}/items/${m[2]}?format=bibtex`);
      const text = (await r.text()).trim();
      if (text.startsWith('@')) return { bibtex: text, ...(citationKey ? { citationKey } : {}) };
    } catch {
      /* fall back below */
    }
    return { bibtex: itemToBibtex(item.data ?? {}, m[2]), ...(citationKey ? { citationKey } : {}) };
  }
}

const BIBTEX_TYPES: Record<string, [string, string]> = {
  journalArticle: ['article', 'journal'],
  magazineArticle: ['article', 'journal'],
  newspaperArticle: ['article', 'journal'],
  book: ['book', 'series'],
  bookSection: ['incollection', 'booktitle'],
  conferencePaper: ['inproceedings', 'booktitle'],
  thesis: ['phdthesis', 'school'],
  report: ['techreport', 'institution'],
  webpage: ['misc', 'howpublished'],
};

const bibValue = (v: unknown) => String(v ?? '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();

/** BibTeX for a Zotero item's `data` (the common fields of the common types). */
export function itemToBibtex(d: any, key: string): string {
  const [type, containerField] = BIBTEX_TYPES[d.itemType] ?? ['misc', 'howpublished'];
  const people = (role: string) =>
    (Array.isArray(d.creators) ? d.creators : [])
      .filter((c: any) => c.creatorType === role)
      .map((c: any) => (c.lastName ? `${bibValue(c.lastName)}, ${bibValue(c.firstName)}`.replace(/, $/, '') : `{${bibValue(c.name)}}`))
      .join(' and ');
  const container = d.publicationTitle || d.bookTitle || d.proceedingsTitle || d.websiteTitle || (type === 'phdthesis' ? d.university : '') || (type === 'techreport' ? d.institution : '');
  const fields: Array<[string, unknown]> = [
    ['title', d.title],
    ['author', people('author')],
    ['editor', people('editor')],
    ['year', /\d{4}/.exec(String(d.date ?? ''))?.[0]],
    [containerField, container],
    ['volume', d.volume],
    ['number', d.issue || d.reportNumber],
    ['pages', String(d.pages ?? '').replace(/[-–]+/g, '--')],
    ['publisher', type === 'phdthesis' || type === 'techreport' ? '' : d.publisher],
    ['address', d.place],
    ['edition', d.edition],
    ['isbn', d.ISBN],
    ['doi', d.DOI],
    ['url', d.url],
  ];
  const body = fields
    .map(([k, v]) => [k, k === 'author' || k === 'editor' ? String(v ?? '') : bibValue(v)] as const)
    .filter(([, v]) => v)
    .map(([k, v]) => `  ${k} = {${v}}`)
    .join(',\n');
  return `@${type}{${key},\n${body}\n}`;
}

/** What import / refresh need of the document's bibliography (BibService). */
export interface BibTarget {
  sourcedKeys(field?: string): Promise<Map<string, string>>;
  importEntry(bibtex: string, opts: { source: string; citationKey?: string; doi?: string }): Promise<{ key: string; added: boolean }>;
  refreshEntry(key: string, bibtex: string, source: string): Promise<boolean>;
}

/** Import Zotero items into the bibliography; returns their citation keys in order. */
export async function importZoteroItems(z: ZoteroService, bib: BibTarget, ids: string[]): Promise<Array<{ id: string; key: string; added: boolean }>> {
  const out: Array<{ id: string; key: string; added: boolean }> = [];
  for (const id of ids) {
    const known = (await bib.sourcedKeys()).get(id);
    if (known) {
      out.push({ id, key: known, added: false });
      continue;
    }
    const { bibtex, citationKey } = await z.exportBibtex(id);
    const doi = (await z.item(id))?.doi;
    const r = await bib.importEntry(bibtex, { source: id, ...(citationKey ? { citationKey } : {}), ...(doi ? { doi } : {}) });
    out.push({ id, ...r });
  }
  return out;
}

/** Update every imported entry from Zotero (keys stay). Returns the keys that changed and any failures. */
export async function refreshZoteroEntries(z: ZoteroService, bib: BibTarget): Promise<{ updated: string[]; failed: Array<{ key: string; error: string }> }> {
  const updated: string[] = [];
  const failed: Array<{ key: string; error: string }> = [];
  for (const [id, key] of await bib.sourcedKeys()) {
    try {
      const { bibtex } = await z.exportBibtex(id);
      if (await bib.refreshEntry(key, bibtex, id)) updated.push(key);
    } catch (e) {
      failed.push({ key, error: (e as Error).message });
    }
  }
  return { updated, failed };
}

/** Zotero item type and the field the container title goes in, by CSL type. */
const ZOTERO_TYPES: Record<string, [string, string]> = {
  'article-journal': ['journalArticle', 'publicationTitle'],
  article: ['journalArticle', 'publicationTitle'],
  'article-magazine': ['magazineArticle', 'publicationTitle'],
  'article-newspaper': ['newspaperArticle', 'publicationTitle'],
  book: ['book', ''],
  chapter: ['bookSection', 'bookTitle'],
  'paper-conference': ['conferencePaper', 'proceedingsTitle'],
  report: ['report', ''],
  thesis: ['thesis', ''],
  webpage: ['webpage', 'websiteTitle'],
};

/** Fields each item type takes besides title, creators, date and url (others go into Extra, which every type has). */
const ZOTERO_FIELDS: Record<string, string[]> = {
  journalArticle: ['publicationTitle', 'volume', 'issue', 'pages', 'DOI', 'ISSN'],
  magazineArticle: ['publicationTitle', 'volume', 'issue', 'pages', 'ISSN'],
  newspaperArticle: ['publicationTitle', 'pages', 'place', 'ISSN'],
  book: ['publisher', 'place', 'edition', 'volume', 'ISBN'],
  bookSection: ['bookTitle', 'publisher', 'place', 'edition', 'volume', 'pages', 'ISBN'],
  conferencePaper: ['proceedingsTitle', 'publisher', 'place', 'volume', 'pages', 'DOI', 'ISBN'],
  report: ['institution', 'place', 'reportNumber', 'pages'],
  thesis: ['university', 'place'],
  webpage: ['websiteTitle'],
  document: ['publisher'],
};

/** A new Zotero item (API JSON) for a CSL-JSON reference. */
export function cslToZotero(csl: Record<string, any>, tags: string[], collections: string[]): Record<string, any> {
  const [itemType, containerField] = ZOTERO_TYPES[String(csl.type)] ?? ['document', ''];
  const creators: any[] = [];
  for (const [role, list] of [
    ['author', csl.author],
    ['editor', csl.editor],
  ] as const) {
    for (const n of Array.isArray(list) ? list : []) {
      if (n.family) creators.push({ creatorType: role, lastName: String(n.family), firstName: String(n.given ?? '') });
      else if (n.literal) creators.push({ creatorType: role, name: String(n.literal) });
    }
  }
  const parts: unknown[] = csl.issued?.['date-parts']?.[0] ?? [];
  const date =
    parts
      .filter((x) => x != null && x !== '')
      .map((x, i) => (i ? String(x).padStart(2, '0') : String(x)))
      .join('-') || String(csl.issued?.literal ?? '');
  const publisher = String(csl.publisher ?? '');
  const wanted: Array<[string, string]> = [
    [containerField || 'Container', String(csl['container-title'] ?? '')],
    [itemType === 'report' ? 'institution' : itemType === 'thesis' ? 'university' : 'publisher', publisher],
    ['place', String(csl['publisher-place'] ?? '')],
    ['volume', String(csl.volume ?? '')],
    ['issue', String(csl.issue ?? '')],
    ['pages', String(csl.page ?? '')],
    ['edition', String(csl.edition ?? '')],
    ['reportNumber', itemType === 'report' ? String(csl.number ?? '') : ''],
    ['DOI', String(csl.DOI ?? '')],
    ['ISBN', String(csl.ISBN ?? '')],
    ['ISSN', String(csl.ISSN ?? '')],
  ];
  const allowed = new Set(ZOTERO_FIELDS[itemType] ?? []);
  const item: Record<string, any> = {
    itemType,
    title: String(csl.title ?? ''),
    creators,
    date,
    url: String(csl.URL ?? ''),
    tags: tags.map((tag) => ({ tag })),
    collections,
  };
  const extra: string[] = [];
  for (const [k, v] of wanted) {
    if (!v) continue;
    if (allowed.has(k)) item[k] = v;
    else if (k === 'DOI' || k === 'Container' || k === 'publisher' || k === 'ISBN') extra.push(`${k === 'publisher' ? 'Publisher' : k}: ${v}`);
  }
  if (extra.length) item.extra = extra.join('\n');
  return item;
}

/**
 * After references were added from Crossref / a DOI / BibTeX: when the user has switched it on,
 * save each to their Zotero library (or find it there by DOI) and tag the .bib entry with the item.
 * Never throws: the references are in the .bib either way.
 */
export async function saveAddedToZotero(
  z: ZoteroService,
  bib: BibTarget & {
    entries(): Promise<Array<{ id: string; [k: string]: unknown }>>;
    tagSource(key: string, source: string): Promise<void>;
    rawField(key: string, field: string): Promise<string>;
  },
  keys: string[],
): Promise<{ saved: Array<{ key: string; id: string; created: boolean }>; error?: string } | undefined> {
  if (!z.savesNew() || !keys.length) return undefined;
  const saved: Array<{ key: string; id: string; created: boolean }> = [];
  try {
    const tagged = new Set((await bib.sourcedKeys()).values());
    const entries = await bib.entries();
    for (const key of keys) {
      const csl = entries.find((e) => e.id === key);
      if (!csl || tagged.has(key)) continue;
      // Titles as written in the .bib: Pandoc's reading lower-cases English titles (sentence case).
      const title = await bib.rawField(key, 'title');
      const container = (await bib.rawField(key, 'journal')) || (await bib.rawField(key, 'journaltitle')) || (await bib.rawField(key, 'booktitle'));
      const r = await z.saveReference({ ...csl, ...(title ? { title } : {}), ...(container ? { 'container-title': container } : {}) });
      await bib.tagSource(key, r.id);
      saved.push({ key, ...r });
    }
    return { saved };
  } catch (e) {
    return { saved, error: (e as Error).message };
  }
}
