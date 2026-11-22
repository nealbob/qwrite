import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BibService, fieldValue, keyBase, rekey, tagEntry } from '../src/bib.js';
import { PandocService } from '../src/pandoc.js';
import { ZoteroService, cslToZotero, importZoteroItems, indexItem, itemToBibtex, refreshZoteroEntries, saveAddedToZotero, searchIndex } from '../src/zotero.js';
import { BIB, makeRepo, rmDir, tmpDir } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmDir(dirs.pop()!);
});

const WEB = 'https://zotero.test';

const item = (key: string, data: Record<string, unknown>, version = 1) => ({ key, version, data: { key, version, ...data }, meta: {} });
const ITEMS = [
  item('AAAA1111', { itemType: 'journalArticle', title: 'Rainfall and Wheat', creators: [{ creatorType: 'author', lastName: 'Nguyen', firstName: 'An' }], date: '2019-03', publicationTitle: 'Field Crops', DOI: '10.1/rain' }),
  item('BBBB2222', { itemType: 'book', title: 'Drought Economics', creators: [{ creatorType: 'editor', lastName: 'Baxter', firstName: 'B' }], date: '2021', extra: 'Citation Key: baxter2021drought' }),
  item('CCCC3333', { itemType: 'attachment', title: 'PDF' }),
  item('DDDD4444', { itemType: 'note', note: 'x' }),
];

/** A fake Zotero Web API: one user library (users/7) and one group (groups/9). */
function fakeZotero(opts: { write?: boolean } = {}) {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  let version = 5;
  let items = ITEMS.slice();
  const created: any[] = [];
  const respond = (body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: init.status ?? 200, headers: { 'Last-Modified-Version': String(version), ...(init.headers ?? {}) } });
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    calls.push({ method, url: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const p = url.pathname;
    const q = url.searchParams;
    if (p === '/keys/current') return respond({ userID: 7, username: 'tester', access: { user: { library: true, write: !!opts.write }, groups: { all: { library: true } } } });
    if (p === '/users/7/groups') return respond([{ id: 9, data: { name: 'Lab Group' } }]);
    if (p === '/users/7/collections') return respond([{ key: 'COLL0001', data: { name: 'Thesis', parentCollection: false } }, { key: 'COLL0002', data: { name: 'Ch 2', parentCollection: 'COLL0001' } }], { headers: { 'Total-Results': '2' } });
    if (p === '/users/7/items' && method === 'POST') {
      const key = `NEW${String(created.length).padStart(5, '0')}`;
      created.push({ key, ...(JSON.parse(String(init!.body))[0] as object) });
      return respond({ successful: { '0': { key, version: ++version } }, failed: {} });
    }
    if (p === '/groups/9/items') return respond([], { headers: { 'Total-Results': '0' } });
    if (p === '/users/7/items') {
      const since = Number(q.get('since') ?? 0);
      if (since && Number(init?.headers && (init.headers as Record<string, string>)['If-Modified-Since-Version']) === version) return new Response(null, { status: 304 });
      const list = items.filter((i) => i.version > since);
      const start = Number(q.get('start') ?? 0);
      const limit = Number(q.get('limit') ?? 100);
      return respond(list.slice(start, start + limit), { headers: { 'Total-Results': String(list.length) } });
    }
    if (p.endsWith('/deleted')) return respond({ items: [] });
    const m = /^\/users\/7\/items\/([A-Z0-9]+)$/.exec(p);
    if (m) {
      const it = items.find((i) => i.key === m[1]);
      if (!it) return respond({}, { status: 404 });
      if (q.get('format') === 'bibtex') return respond(itemToBibtex(it.data, `zot_${m[1].toLowerCase()}`));
      return respond(it);
    }
    return respond({ error: 'unexpected ' + p }, { status: 500 });
  }) as typeof fetch;
  return {
    fetch: f,
    calls,
    created,
    bump(next: typeof ITEMS) {
      version++;
      items = next.map((i) => ({ ...i, version }));
    },
  };
}

async function setup(opts: { write?: boolean } = {}) {
  const home = await tmpDir();
  dirs.push(home);
  const fake = fakeZotero(opts);
  const z = new ZoteroService(home, { fetch: fake.fetch, webBase: WEB });
  const { dir } = await makeRepo({ bib: BIB, init: false });
  dirs.push(dir);
  const meta: Record<string, unknown> = { bibliography: 'refs.bib' };
  const bib = new BibService({ docDir: dir, getMeta: async () => meta, setFrontMatter: async (s) => void Object.assign(meta, s), onBibChanged: () => {} }, new PandocService());
  return { home, fake, z, bib, dir };
}

describe('the index', () => {
  it('keeps references only, with names, year, container, DOI and citation key', () => {
    expect(indexItem(ITEMS[2])).toBeNull();
    expect(indexItem(ITEMS[3])).toBeNull();
    expect(indexItem(ITEMS[0])).toEqual({ key: 'AAAA1111', title: 'Rainfall and Wheat', names: ['Nguyen'], year: '2019', container: 'Field Crops', doi: '10.1/rain' });
    expect(indexItem(ITEMS[1])).toMatchObject({ names: ['Baxter'], citationKey: 'baxter2021drought' });
  });
  it('matches every word, author and year first', () => {
    const idx = ITEMS.map(indexItem).filter((x) => x !== null);
    expect(searchIndex(idx, 'nguyen 2019', 5).map((i) => i.key)).toEqual(['AAAA1111']);
    expect(searchIndex(idx, 'drought', 5).map((i) => i.key)).toEqual(['BBBB2222']);
    expect(searchIndex(idx, 'zzz', 5)).toEqual([]);
  });
});

describe('ZoteroService', () => {
  it('connects with an API key, finds the libraries and syncs', async () => {
    const { z, home } = await setup();
    const st = await z.connectWeb('abcdefghijklmnopqrstuvwx');
    expect(st).toMatchObject({ connected: true, source: 'web', account: 'tester', canWrite: false, saveNew: false });
    expect(st.libraries).toEqual([
      { id: 'users/7', name: 'My Library', items: 2 },
      { id: 'groups/9', name: 'Lab Group', items: 0 },
    ]);
    // The key is stored outside any project, in the qwrite home folder.
    expect(JSON.parse(await fs.readFile(path.join(home, 'zotero.json'), 'utf8')).apiKey).toBe('abcdefghijklmnopqrstuvwx');
  });

  it('rejects something that is not an API key', async () => {
    const { z } = await setup();
    await expect(z.connectWeb('not a key!')).rejects.toThrow(/API key/);
  });

  it('syncs incrementally and searches', async () => {
    const { z, fake } = await setup();
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    expect((await z.search('rainfall')).map((h) => h.id)).toEqual(['users/7/items/AAAA1111']);
    // Nothing changed: a 304, the index stays.
    fake.calls.length = 0;
    await z.sync();
    expect(fake.calls.some((c) => c.url.includes('since=5'))).toBe(true);
    // One item edited, one gone (trashed items come back with deleted: 1).
    fake.bump([item('AAAA1111', { itemType: 'journalArticle', title: 'Rainfall and Barley', creators: [], date: '2019' }), item('BBBB2222', { itemType: 'book', title: 'x', deleted: 1 })]);
    await z.sync();
    expect((await z.search('barley')).map((h) => h.title)).toEqual(['Rainfall and Barley']);
    expect(await z.search('drought')).toEqual([]);
  });

  it('survives a restart from its cache', async () => {
    const { z, home, fake } = await setup();
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    const again = new ZoteroService(home, { fetch: fake.fetch, webBase: WEB });
    expect((await again.status()).libraries[0].items).toBe(2);
    expect((await again.search('baxter')).map((h) => h.citationKey)).toEqual(['baxter2021drought']);
  });

  it('disconnects and forgets the key and index', async () => {
    const { z, home } = await setup();
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    expect(await z.disconnect()).toMatchObject({ connected: false });
    await expect(fs.access(path.join(home, 'zotero.json'))).rejects.toThrow();
    expect(await z.search('rainfall')).toEqual([]);
  });
});

describe('importing into the .bib', () => {
  it('adds an item under authorYEAR (or its own citation key), tagged, once', async () => {
    const { z, bib, dir } = await setup();
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    const r = await importZoteroItems(z, bib, ['users/7/items/AAAA1111', 'users/7/items/BBBB2222']);
    expect(r).toEqual([
      { id: 'users/7/items/AAAA1111', key: 'nguyen2019', added: true },
      { id: 'users/7/items/BBBB2222', key: 'baxter2021drought', added: true },
    ]);
    const text = await fs.readFile(path.join(dir, 'refs.bib'), 'utf8');
    expect(text).toContain('@article{nguyen2019,');
    expect(text).toContain('zotero = {users/7/items/AAAA1111}');
    expect((await bib.entries()).map((e) => e.id)).toEqual(['smith2020', 'doe2019', 'nguyen2019', 'baxter2021drought']);
    // Again: the same key, nothing added.
    expect(await importZoteroItems(z, bib, ['users/7/items/AAAA1111'])).toEqual([{ id: 'users/7/items/AAAA1111', key: 'nguyen2019', added: false }]);
    expect((await fs.readFile(path.join(dir, 'refs.bib'), 'utf8')).match(/nguyen2019/g)).toHaveLength(1);
  });

  it('reuses an entry with the same DOI', async () => {
    const { z, bib } = await setup();
    await bib.add('@article{rainold,\n  title = {Rain},\n  doi = {10.1/RAIN},\n  year = {2019}\n}\n');
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    expect(await importZoteroItems(z, bib, ['users/7/items/AAAA1111'])).toEqual([{ id: 'users/7/items/AAAA1111', key: 'rainold', added: false }]);
  });

  it('refreshes imported entries, keeping their keys', async () => {
    const { z, bib, fake } = await setup();
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    await importZoteroItems(z, bib, ['users/7/items/AAAA1111']);
    expect(await refreshZoteroEntries(z, bib)).toEqual({ updated: [], failed: [] });
    fake.bump([item('AAAA1111', { ...ITEMS[0].data, title: 'Rainfall and Wheat Yields' })]);
    expect(await refreshZoteroEntries(z, bib)).toEqual({ updated: ['nguyen2019'], failed: [] });
    // (Pandoc reads BibTeX titles in sentence case.)
    expect(String((await bib.entries()).find((e) => e.id === 'nguyen2019')?.title)).toMatch(/wheat yields/i);
  });
});

describe('saving new references to Zotero', () => {
  it('needs a key with write access', async () => {
    const { z } = await setup();
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    await expect(z.setOptions({ saveNew: true })).rejects.toThrow(/write access/);
  });

  it('creates a tagged item in the chosen collection and links the .bib entry', async () => {
    const { z, bib, fake, dir } = await setup({ write: true });
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    expect(await z.collections()).toEqual([
      { key: 'COLL0001', name: 'Thesis' },
      { key: 'COLL0002', name: 'Thesis / Ch 2' },
    ]);
    expect(await z.setOptions({ saveNew: true, saveCollection: { key: 'COLL0002', name: 'Thesis / Ch 2' } })).toMatchObject({ saveNew: true, saveCollection: { key: 'COLL0002' } });
    await bib.add('@article{lee2022,\n  author = {Lee, Kim},\n  title = {Soil Moisture},\n  journal = {Agron J},\n  year = {2022},\n  doi = {10.2/soil}\n}\n');
    const r = await saveAddedToZotero(z, bib, ['lee2022']);
    expect(r).toEqual({ saved: [{ key: 'lee2022', id: 'users/7/items/NEW00000', created: true }] });
    expect(fake.created[0]).toMatchObject({
      itemType: 'journalArticle',
      title: 'Soil Moisture',
      creators: [{ creatorType: 'author', lastName: 'Lee', firstName: 'Kim' }],
      publicationTitle: 'Agron J',
      DOI: '10.2/soil',
      tags: [{ tag: 'added-by-qwrite' }],
      collections: ['COLL0002'],
    });
    expect(await fs.readFile(path.join(dir, 'refs.bib'), 'utf8')).toContain('zotero = {users/7/items/NEW00000}');
    // Searchable at once, and not imported twice.
    expect((await z.search('soil moisture')).map((h) => h.id)).toEqual(['users/7/items/NEW00000']);
    expect(await importZoteroItems(z, bib, ['users/7/items/NEW00000'])).toEqual([{ id: 'users/7/items/NEW00000', key: 'lee2022', added: false }]);
  });

  it('finds an item with the same DOI instead of creating one', async () => {
    const { z, bib, fake } = await setup({ write: true });
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    await z.setOptions({ saveNew: true });
    await bib.add('@article{ng,\n  title = {Rain},\n  year = {2019},\n  doi = {10.1/rain}\n}\n');
    expect(await saveAddedToZotero(z, bib, ['ng'])).toEqual({ saved: [{ key: 'ng', id: 'users/7/items/AAAA1111', created: false }] });
    expect(fake.created).toEqual([]);
  });

  it('does nothing when switched off', async () => {
    const { z, bib } = await setup({ write: true });
    await z.connectWeb('abcdefghijklmnopqrstuvwx');
    expect(await saveAddedToZotero(z, bib, ['smith2020'])).toBeUndefined();
  });
});

describe('helpers', () => {
  it('maps CSL to a Zotero item, putting fields a type lacks into Extra', () => {
    const it = cslToZotero(
      { type: 'book', title: 'B', author: [{ literal: 'World Bank' }], issued: { 'date-parts': [[2020, 5]] }, publisher: 'WB', DOI: '10.3/b', 'publisher-place': 'DC' },
      ['t'],
      [],
    );
    expect(it).toMatchObject({ itemType: 'book', creators: [{ creatorType: 'author', name: 'World Bank' }], date: '2020-05', publisher: 'WB', place: 'DC', extra: 'DOI: 10.3/b' });
    expect(it.DOI).toBeUndefined();
  });

  it('reads raw field values', () => {
    const e = String.raw`@article{k,
  title = {The {Eyre} Peninsula: Caf\'{e} \& {Wheat}},
  journal = "J. Ag",
  year = 2020
}`;
    expect(fieldValue(e, 'title')).toBe('The Eyre Peninsula: Café & Wheat');
    expect(fieldValue(e, 'journal')).toBe('J. Ag');
    expect(fieldValue(e, 'year')).toBe('2020');
    expect(fieldValue(e, 'pages')).toBe('');
  });

  it('rekeys and tags BibTeX entries', () => {
    const e = '@article{old,\n  author = {{World Bank} and Smith, J},\n  year = {2020}\n}';
    expect(keyBase(e, 'old')).toBe('worldbank2020');
    expect(rekey(e, 'old', 'new')).toMatch(/^@article\{new,/);
    expect(tagEntry(e, 'zotero', 'users/1/items/X')).toBe('@article{old,\n  author = {{World Bank} and Smith, J},\n  year = {2020},\n  zotero = {users/1/items/X}\n}');
    expect(tagEntry(tagEntry(e, 'zotero', 'a'), 'zotero', 'b').match(/zotero/g)).toHaveLength(1);
    // Indented like the entry (Zotero exports use tabs).
    expect(tagEntry('@book{k,\n\ttitle = {T},\n\tyear = {2009}\n}', 'zotero', 'x')).toBe('@book{k,\n\ttitle = {T},\n\tyear = {2009},\n\tzotero = {x}\n}');
    expect(keyBase('@techreport{k,\n\tauthor = {{Productivity Commission}},\n\tyear = {2009}\n}', 'k')).toBe('productivitycommission2009');
    expect(keyBase(String.raw`@article{k,
  author = {M\"{u}ller, J and Sj\"{o}berg, A},
  date = {2017-03}
}`, 'k')).toBe('muller2017');
  });
});
