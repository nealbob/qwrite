/**
 * Filesystem helpers behind the in-app file dialog (`/api/fs/*`).
 *
 * This is a local, single-user app, so these take absolute paths by design.
 * Hard limits: only directories are listed, and only `.qmd` / `.md` files are
 * ever opened or created.
 */
import fs from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { FsEntry, FsListResponse, FsPlace, RecentDoc } from '@qwrite/core/types';
import { HttpError } from './util.js';

const DOC_EXT = /\.(qmd|md)$/i;
const IMAGE_EXT = /\.(png|jpe?g|jfif|gif|svg|webp|pdf)$/i;
const MAX_RECENT = 40;

export const isDocPath = (p: string): boolean => DOC_EXT.test(p);

function needAbsolute(p: unknown, what = 'path'): string {
  if (typeof p !== 'string' || !p || p.includes('\0')) throw new HttpError(400, `\`${what}\` is required`);
  if (!path.isAbsolute(p)) throw new HttpError(400, `\`${what}\` must be an absolute path`);
  return path.resolve(p);
}

/** Validate a path to open: absolute, .qmd/.md, exists, is a file. */
export async function checkOpenable(p: unknown): Promise<string> {
  const abs = needAbsolute(p);
  if (!isDocPath(abs)) throw new HttpError(400, 'Only .qmd and .md files can be opened');
  let st;
  try {
    st = await fs.stat(abs);
  } catch {
    throw new HttpError(404, `File not found: ${abs}`);
  }
  if (!st.isFile()) throw new HttpError(400, `Not a file: ${abs}`);
  return abs;
}

/**
 * Write a document statistics report (a self-contained HTML page made by the web app) to `p`:
 * absolute, `.html`, in an existing folder; 409 when the file exists unless `overwrite`.
 */
export async function saveReport(p: unknown, html: unknown, overwrite: unknown): Promise<{ path: string }> {
  let abs = needAbsolute(p);
  if (!/\.html?$/i.test(abs)) abs += '.html';
  if (typeof html !== 'string' || !/^<!DOCTYPE html>/i.test(html)) throw new HttpError(400, '`html` must be an HTML document');
  try {
    if (!(await fs.stat(path.dirname(abs))).isDirectory()) throw new Error();
  } catch {
    throw new HttpError(400, `Folder does not exist: ${path.dirname(abs)}`);
  }
  try {
    await fs.writeFile(abs, html, { encoding: 'utf8', flag: overwrite === true ? 'w' : 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new HttpError(409, `A file already exists at ${abs}`);
    throw e;
  }
  return { path: abs };
}

/** `name`: a document's name, whose extension is optional and which may contain dots (docfolder.ts adds `.qmd`). */
export async function checkCreatable(p: unknown, name = false): Promise<string> {
  let abs = needAbsolute(p);
  if (name) return abs;
  if (!isDocPath(abs)) {
    if (path.extname(abs)) throw new HttpError(400, 'Only .qmd and .md files can be created');
    abs += '.qmd';
  }
  let st;
  try {
    st = await fs.stat(path.dirname(abs));
  } catch {
    throw new HttpError(400, `Folder does not exist: ${path.dirname(abs)}`);
  }
  if (!st.isDirectory()) throw new HttpError(400, `Not a folder: ${path.dirname(abs)}`);
  return abs;
}

export function newDocText(abs: string, title?: string): string {
  const t = (title ?? '').trim() || path.basename(abs).replace(/\.[^.]+$/, '');
  return `---\ntitle: ${JSON.stringify(t)}\n---\n\n`;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function roots(): Promise<FsEntry[]> {
  if (process.platform !== 'win32') return [{ name: '/', path: '/', kind: 'dir' }];
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const found = await Promise.all(letters.map(async (l) => ((await exists(`${l}:\\`)) ? l : null)));
  return found.filter((l): l is string => !!l).map((l) => ({ name: `${l}:`, path: `${l}:\\`, kind: 'dir' as const }));
}

export async function places(currentDir?: string): Promise<FsPlace[]> {
  const home = os.homedir();
  const out: FsPlace[] = [];
  const add = async (name: string, p: string) => {
    if (p && !out.some((o) => o.path === p) && (await exists(p))) out.push({ name, path: p });
  };
  if (currentDir) await add('Current document folder', currentDir);
  await add('Documents', path.join(home, 'Documents'));
  await add('Desktop', path.join(home, 'Desktop'));
  await add('Home', home);
  return out;
}

/** List a directory: sub-folders plus .qmd/.md files. Empty `dir` lists the drives / root. */
export async function listDir(dir: unknown, currentDir?: string, filter?: unknown): Promise<FsListResponse> {
  const fileOk = filter === 'all' ? () => true : filter === 'images' ? (n: string) => IMAGE_EXT.test(n) : filter === 'html' ? (n: string) => /\.html?$/i.test(n) : isDocPath;
  const pl = await places(currentDir);
  if (dir === undefined || dir === null || dir === '') {
    return { dir: '', parent: null, entries: await roots(), places: pl };
  }
  const abs = needAbsolute(dir, 'dir');
  let names: Dirent[];
  try {
    const st = await fs.stat(abs);
    if (!st.isDirectory()) throw new HttpError(400, `Not a folder: ${abs}`);
    names = await fs.readdir(abs, { withFileTypes: true });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new HttpError(404, `Folder not found: ${abs}`);
    throw new HttpError(403, `Cannot read folder: ${abs}`);
  }
  const entries: FsEntry[] = [];
  for (const d of names) {
    if (d.name.startsWith('.')) continue;
    let isDir = d.isDirectory();
    let isFile = d.isFile();
    if (d.isSymbolicLink()) {
      try {
        const st = await fs.stat(path.join(abs, d.name));
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) entries.push({ name: d.name, path: path.join(abs, d.name), kind: 'dir' });
    else if (isFile && fileOk(d.name)) entries.push({ name: d.name, path: path.join(abs, d.name), kind: 'file' });
  }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.kind === 'dir' ? -1 : 1));
  const parent = path.dirname(abs);
  // At a root (C:\ or /) "up" goes to the drive list on Windows, nowhere elsewhere.
  return { dir: abs, parent: parent === abs ? (process.platform === 'win32' ? '' : null) : parent, entries, places: pl };
}

// ------------------------------------------------------------------ recent documents

export class RecentStore {
  readonly file: string;
  constructor(home = process.env.QWRITE_HOME || os.homedir()) {
    this.file = path.join(home, '.qwrite', 'recent.json');
  }

  async list(): Promise<RecentDoc[]> {
    let raw: Array<{ path: string; openedAt?: string }> = [];
    try {
      const j = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (Array.isArray(j)) raw = j.filter((x) => x && typeof x.path === 'string');
    } catch {
      /* none yet */
    }
    const out: RecentDoc[] = [];
    for (const r of raw) if (await exists(r.path)) out.push({ path: r.path, name: path.basename(r.path), openedAt: String(r.openedAt ?? '') });
    return out;
  }

  private queue: Promise<unknown> = Promise.resolve();

  /** Adds are serialised so concurrent opens never lose an entry. */
  add(p: string): Promise<void> {
    const run = () => this.doAdd(p);
    const r = this.queue.then(run, run);
    this.queue = r.catch(() => {});
    return r;
  }

  private async doAdd(p: string): Promise<void> {
    try {
      const key = (x: string) => path.resolve(x).toLowerCase();
      const cur = (await this.list()).filter((r) => key(r.path) !== key(p));
      const next = [{ path: p, openedAt: new Date().toISOString() }, ...cur.map((c) => ({ path: c.path, openedAt: c.openedAt }))].slice(0, MAX_RECENT);
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(this.file, JSON.stringify(next, null, 2), 'utf8');
    } catch (e) {
      console.error('[qwrite] could not update the recent documents list:', (e as Error).message);
    }
  }
}

/** Show a file in the OS file manager. */
export function revealInFolder(file: string): void {
  let cmd: string;
  let args: string[];
  if (process.platform === 'win32') {
    cmd = 'explorer.exe';
    args = [`/select,${file}`];
  } else if (process.platform === 'darwin') {
    cmd = 'open';
    args = ['-R', file];
  } else {
    cmd = 'xdg-open';
    args = [path.dirname(file)];
  }
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}
