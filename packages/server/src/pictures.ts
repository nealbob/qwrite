/**
 * Pictures put into the document: copied into `assets/` beside it (a file already in its folder is used where it
 * is). With "Keep updated from the original file" the copy follows the original: the link is in
 * `.qwrite/links.json` when the original is in the same repository, else only on this computer (in the git
 * folder), so private paths are not committed.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type { PictureConflict } from '@qwrite/core/types';
import type { DocService } from './doc.js';
import { copyInto } from './docfolder.js';
import { quartoProjectDir } from './template.js';
import { HttpError, Mutex } from './util.js';

const PICTURE = /\.(png|jpe?g|jfif|gif|svg|webp|pdf)$/i;
/** `.jfif` (what Windows often calls a saved JPEG) is copied as `.jpg`: Typst and Word go by the extension. */
const asJpg = (name: string) => name.replace(/\.jfif$/i, '.jpg');

interface Link {
  /** The original: relative to the document when shared, absolute in the local file. */
  from: string;
  /** The original's content when it was last looked at, and the copy's when QWrite wrote it. */
  original: string;
  copy: string;
}
type Links = Record<string, Link>;

const hash = (b: Buffer) => createHash('sha1').update(b).digest('hex');
const within = (dir: string, abs: string) => {
  const r = path.relative(dir, abs);
  return !!r && !r.startsWith('..') && !path.isAbsolute(r);
};
const slashes = (p: string) => p.split(path.sep).join('/');

async function read(file: string): Promise<Links> {
  try {
    const v = JSON.parse(await fs.readFile(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Links) : {};
  } catch {
    return {};
  }
}

async function write(file: string, v: Links): Promise<void> {
  if (!Object.keys(v).length) return fs.rm(file, { force: true });
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(v, null, 2) + '\n', 'utf8');
}

export class PictureService {
  private watcher?: FSWatcher;
  private timer?: NodeJS.Timeout;
  private lock = new Mutex();

  constructor(private doc: DocService) {}

  private get sharedFile(): string {
    return path.join(this.doc.dir, '.qwrite', 'links.json');
  }

  private get localFile(): string {
    return path.join(this.doc.git.gitDir, 'qwrite', `${this.doc.git.slug}.links.json`);
  }

  /** Put a picture (a file, or pasted data) into the document's folder; `src` is what the document refers to. */
  async add(o: { path?: string; name?: string; data?: Buffer; keep?: boolean }): Promise<{ src: string }> {
    if (o.data) {
      const name = path.basename((o.name ?? '').replace(/\\/g, '/')).replace(/[^\p{L}\p{N} ._-]+/gu, '-');
      if (!PICTURE.test(name)) throw new HttpError(400, 'Only pictures (png, jpg, gif, svg, webp) and PDFs can be inserted');
      return { src: (await copyInto(this.doc.dir, o.data, `assets/${asJpg(name)}`)).rel };
    }
    const given = (o.path ?? '').trim();
    if (!given) throw new HttpError(400, '`path` is required');
    const abs = path.resolve(this.doc.dir, given);
    if (!/\.jfif$/i.test(abs) && within(quartoProjectDir(this.doc.dir) ?? this.doc.dir, abs)) return { src: slashes(path.relative(this.doc.dir, abs)) };
    if (!PICTURE.test(abs)) throw new HttpError(400, 'Only pictures (png, jpg, gif, svg, webp) and PDFs can be inserted');
    if (!fsSync.existsSync(abs)) throw new HttpError(404, `File not found: ${abs}`);
    const { rel } = await copyInto(this.doc.dir, abs, `assets/${asJpg(path.basename(abs))}`);
    if (o.keep) await this.link({ [rel]: abs });
    return { src: rel };
  }

  /** Make copies follow originals (copy, relative to the document → absolute original). */
  async link(pairs: Record<string, string>): Promise<void> {
    await this.lock.run(async () => {
      const shared = await read(this.sharedFile);
      const local = await read(this.localFile);
      for (const [rel, abs] of Object.entries(pairs)) {
        const copy = await fs.readFile(path.join(this.doc.dir, rel)).catch(() => null);
        if (!copy) continue;
        const h = hash(copy);
        delete shared[rel];
        delete local[rel];
        if (within(this.doc.git.repoRoot, abs)) shared[rel] = { from: slashes(path.relative(this.doc.dir, abs)), original: h, copy: h };
        else local[rel] = { from: abs, original: h, copy: h };
      }
      await write(this.sharedFile, shared);
      await write(this.localFile, local);
    });
    if (this.watcher) await this.watch();
  }

  /** The linked pictures: copy → absolute original. */
  async originals(): Promise<Record<string, string>> {
    const all = { ...(await read(this.sharedFile)), ...(await read(this.localFile)) };
    return Object.fromEntries(Object.entries(all).map(([rel, l]) => [rel, path.resolve(this.doc.dir, l.from)]));
  }

  /**
   * Refresh copies whose original changed. A copy that was edited by hand is kept and returned, for the user to
   * choose (`use`). A missing original changes nothing; a deleted copy ends its link.
   */
  refresh(use: Record<string, 'original' | 'copy'> = {}): Promise<PictureConflict[]> {
    return this.lock.run(async () => {
      const conflicts: PictureConflict[] = [];
      for (const file of [this.sharedFile, this.localFile]) {
        const links = await read(file);
        const before = JSON.stringify(links);
        for (const [rel, l] of Object.entries(links)) {
          const at = path.resolve(this.doc.dir, rel);
          // links.json may come from someone else: it only ever writes pictures in this folder.
          if (!within(this.doc.dir, at) || !PICTURE.test(at) || typeof l?.from !== 'string') continue;
          const from = path.resolve(this.doc.dir, l.from);
          if (!PICTURE.test(from)) continue;
          const copy = await fs.readFile(at).catch(() => null);
          if (!copy) {
            delete links[rel];
            continue;
          }
          const orig = await fs.readFile(from).catch(() => null);
          if (!orig?.length) continue;
          const ho = hash(orig);
          if (ho === l.original) continue;
          if (use[rel] === 'copy') l.original = ho;
          else if (hash(copy) === l.copy || hash(copy) === ho || use[rel] === 'original') {
            if (hash(copy) !== ho) await fs.writeFile(at, orig);
            l.original = l.copy = ho;
          } else conflicts.push({ path: rel, original: from });
        }
        if (JSON.stringify(links) !== before) await write(file, links);
      }
      return conflicts;
    });
  }

  async start(): Promise<void> {
    await this.refresh();
    await this.watch();
  }

  private async watch(): Promise<void> {
    await this.watcher?.close();
    const files = Object.values(await this.originals());
    this.watcher = chokidar.watch(files, { ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 } });
    const changed = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(
        () =>
          void this.refresh().then(
            (c) => c.length && this.doc.emit({ type: 'picture-conflict' }),
            (e) => console.error('[qwrite] could not update a picture:', e),
          ),
        200,
      );
    };
    this.watcher.on('change', changed).on('add', changed);
  }

  async close(): Promise<void> {
    clearTimeout(this.timer);
    await this.watcher?.close();
    this.watcher = undefined;
  }
}
