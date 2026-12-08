/**
 * Documents as folders (docs/DOCUMENT_FORMAT_PLAN.md): `Crop report/` holds `Crop report.qmd`, its pictures and
 * references (`assets/`), its styles (`_extensions/qwrite/`), its settings (`.qwrite/`) and its history. This
 * module decides where a new document goes, makes the folder, and copies a whole document to another one.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { splitExtensionFormat } from '@qwrite/core';
import type { RecentDoc } from '@qwrite/core/types';
import { referencedImages } from './assets.js';
import { yamlParts } from './doc.js';
import { isDocPath } from './fs.js';
import { findExtensionDir, formatKeys, installStyles, isBackup, originalOf, quartoProjectDir, SPEC_FILE, STYLES_NAME, withStyleFormats } from './template.js';
import { HttpError, run } from './util.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** A folder QWrite made for one document: it has styles of its own and is not part of a Quarto project. */
export function isDocumentFolder(dir: string): boolean {
  return fsSync.existsSync(path.join(dir, '_extensions', STYLES_NAME, SPEC_FILE)) && !quartoProjectDir(dir);
}

/** Nothing in the folder but hidden and system files. */
function isEmptyDir(dir: string): boolean {
  try {
    return fsSync.readdirSync(dir).every((n) => n.startsWith('.') || /^(desktop\.ini|thumbs\.db)$/i.test(n));
  } catch {
    return false;
  }
}

/** The folder is this one document's: named after it, or a document folder, with no other document in it. */
export function hasOwnFolder(docPath: string): boolean {
  const dir = path.dirname(docPath);
  if (quartoProjectDir(dir)) return false;
  const named = path.basename(dir).toLowerCase() === path.basename(docPath).replace(/\.[^.]+$/, '').toLowerCase();
  if (isDocumentFolder(dir) && named) return true;
  const others = fsSync.readdirSync(dir).filter((f) => isDocPath(f) && !f.startsWith('.') && !/^readme\./i.test(f) && !isBackup(f) && !same(f, path.basename(docPath)));
  return !others.length && (isDocumentFolder(dir) || named);
}

/**
 * The document a folder holds, for File > Open (which chooses the document's folder): the file named after the
 * folder, else its only .qmd (else its only .md). A folder with none, or with several and none named after it,
 * is an error that says so (`several` is in the message of the second, for the desktop app's fallback).
 */
export function documentIn(dir: string): string {
  const abs = path.resolve(dir);
  const name = path.basename(abs);
  let files: string[];
  try {
    files = fsSync.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  } catch {
    throw new HttpError(404, `Folder not found: ${abs}`);
  }
  const docs = files.filter((f) => isDocPath(f) && !f.startsWith('.') && !/^readme\./i.test(f) && !isBackup(f));
  const named = docs.find((f) => same(f.replace(/\.[^.]+$/, ''), name) && /\.qmd$/i.test(f)) ?? docs.find((f) => same(f.replace(/\.[^.]+$/, ''), name));
  if (named) return path.join(abs, named);
  const qmd = docs.filter((f) => /\.qmd$/i.test(f));
  if (qmd.length === 1) return path.join(abs, qmd[0]);
  if (!qmd.length && docs.length === 1) return path.join(abs, docs[0]);
  if (!docs.length) throw new HttpError(404, `"${name}" is not a document folder: there is no .qmd file in it`);
  const list = (qmd.length ? qmd : docs).sort((a, b) => a.localeCompare(b));
  throw new HttpError(409, `"${name}" has several documents in it (${list.slice(0, 5).join(', ')}${list.length > 5 ? ', …' : ''}): open one of them`);
}

/** A path given to File > Open: a document's folder gives the document in it; anything else is returned as it is. */
export function openTarget(p: unknown): unknown {
  if (typeof p !== 'string' || !p || p.includes('\0') || !path.isAbsolute(p)) return p;
  try {
    if (fsSync.statSync(p).isDirectory()) return documentIn(p);
  } catch (e) {
    if (e instanceof HttpError) throw e;
  }
  return p;
}

/** A recent document as the File menu lists it: its own folder's name (else its file's), and the folder that is in. */
export function recentLabel(r: RecentDoc): RecentDoc {
  let own = false;
  try {
    own = hasOwnFolder(r.path);
  } catch {
    /* unreadable: list the file */
  }
  const shown = own ? path.dirname(r.path) : r.path;
  return { ...r, label: path.basename(shown), where: path.dirname(shown) };
}

export interface NewPlace {
  /** The document's file. */
  path: string;
  /** The folder to make (or the empty one to use) for the document; null when it joins a folder that is there. */
  folder: string | null;
}

/**
 * Where a new document called `p` (an absolute path, with or without `.qmd`) goes: into a folder of its own
 * (`Documents\Crop report` gives `Documents\Crop report\Crop report.qmd`), except inside a Quarto project or
 * another document's folder, where only the file is added.
 */
export function placeNewDocument(p: string): NewPlace {
  const abs = path.resolve(p);
  const ext = isDocPath(abs) ? path.extname(abs) : '.qmd';
  const name = isDocPath(abs) ? path.basename(abs, path.extname(abs)) : path.basename(abs);
  // ("Report v1.2" is a name; "report.docx" asks for another kind of file.)
  if (/^\.(txt|docx?|pdf|html?|tex|rtf|odt|png|jpe?g|ya?ml|json)$/i.test(path.extname(abs)))
    throw new HttpError(400, 'Only .qmd and .md files can be created');
  const parent = path.dirname(abs);
  if (!fsSync.existsSync(parent)) throw new HttpError(400, `Folder does not exist: ${parent}`);
  if (!fsSync.statSync(parent).isDirectory()) throw new HttpError(400, `Not a folder: ${parent}`);
  const beside = path.join(parent, name + ext);
  const taken = (f: string) => new HttpError(409, `A file already exists at ${f}; choose another name`);
  if (fsSync.existsSync(beside) && fsSync.statSync(beside).isFile()) throw taken(beside);
  if (quartoProjectDir(parent) || isDocumentFolder(parent)) return { path: beside, folder: null };
  if (isEmptyDir(parent) && path.dirname(parent) !== parent) return { path: beside, folder: parent };
  const folder = path.join(parent, name);
  if (fsSync.existsSync(folder) && !isEmptyDir(folder)) {
    if (fsSync.existsSync(path.join(folder, name + ext))) throw taken(path.join(folder, name + ext));
    throw new HttpError(409, `A folder called "${name}" already exists in ${parent}, with files in it; choose another name`);
  }
  return { path: path.join(folder, name + ext), folder };
}

/**
 * Where a new document goes when the folder itself was chosen (the desktop app's folder picker): `p` is the
 * document's folder, new or empty, and the file takes its name. A Quarto project or document folder gets the file.
 */
export function placeInFolder(p: string): NewPlace {
  const dir = path.resolve(p);
  const name = path.basename(dir);
  if (!name) throw new HttpError(400, 'Choose a folder for the document, not a whole drive');
  const file = path.join(dir, `${name}.qmd`);
  if (!fsSync.existsSync(dir)) {
    if (!fsSync.existsSync(path.dirname(dir))) throw new HttpError(400, `Folder does not exist: ${path.dirname(dir)}`);
    return { path: file, folder: dir };
  }
  if (!fsSync.statSync(dir).isDirectory()) throw new HttpError(400, `Not a folder: ${dir}`);
  if (fsSync.existsSync(file)) throw new HttpError(409, `A file already exists at ${file}; choose another folder`);
  if (quartoProjectDir(dir) || isDocumentFolder(dir)) return { path: file, folder: null };
  if (!isEmptyDir(dir)) throw new HttpError(409, `"${name}" already has files in it. Make a new folder for the document, or choose an empty one`);
  return { path: file, folder: dir };
}

/**
 * A new document folder keeps its history with it: it gets a repository of its own, unless it is inside one in
 * real use (with commits or a remote), whose history it then joins.
 */
export async function ensureRepository(dir: string): Promise<void> {
  const git = (...a: string[]) => run('git', a, { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if ((await git('rev-parse', '--show-toplevel')).code === 0) {
    if ((await git('rev-parse', '--verify', '-q', 'HEAD')).code === 0) return;
    if ((await git('remote')).stdout.toString().trim()) return;
    const top = path.resolve((await git('rev-parse', '--show-toplevel')).stdout.toString().trim());
    if (same(fsSync.realpathSync(top), fsSync.realpathSync(dir))) return;
  }
  const r = await git('init');
  if (r.code !== 0) throw new HttpError(500, `git init failed: ${r.stderr.trim()}`);
}

// ---------------------------------------------------------------------------
// Copying a whole document

/** `.qwrite/` files that belong to the history (keyed by its versions), so a copy does not take them. */
const HISTORY_FILES = new Set(['attribution.json', 'review-log.jsonl', 'resolved-comments.jsonl']);
const SKIP_DIRS = new Set(['.git', '.quarto', 'node_modules', '__pycache__', '.venv', 'renv']);

/** The document's settings file, with its entry under the new file name. */
async function copySettings(fromDir: string, toDir: string, file: string, newFile: string): Promise<void> {
  const src = path.join(fromDir, '.qwrite', 'settings.json');
  let j: Obj;
  try {
    j = JSON.parse(await fs.readFile(src, 'utf8')) as Obj;
  } catch {
    return;
  }
  const own = isObj(j.documents) ? j.documents[file] : undefined;
  if (!own) return;
  const to = path.join(toDir, '.qwrite', 'settings.json');
  const there = await fs.readFile(to, 'utf8').then((t) => JSON.parse(t) as Obj, () => ({}) as Obj);
  there.documents = { ...(isObj(there.documents) ? there.documents : {}), [newFile]: own };
  await fs.mkdir(path.join(toDir, '.qwrite'), { recursive: true });
  await fs.writeFile(to, JSON.stringify(there, null, 2) + '\n', 'utf8');
}

/**
 * Copy the document folder of `docPath` to `target` (a new or empty folder), with the document renamed to
 * `newFile`. The history and QWrite's earlier exports of the document stay behind.
 */
export async function copyDocumentFolder(docPath: string, target: string, newFile: string): Promise<void> {
  const from = path.dirname(docPath);
  const file = path.basename(docPath);
  const stem = file.replace(/\.[^.]+$/, '');
  if (same(path.resolve(target), from) || path.resolve(target).toLowerCase().startsWith((from + path.sep).toLowerCase()))
    throw new HttpError(400, "A copy cannot go inside the document's own folder");
  const walk = async (a: string, b: string, top: boolean): Promise<void> => {
    await fs.mkdir(b, { recursive: true });
    for (const e of await fs.readdir(a, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        await walk(path.join(a, e.name), path.join(b, e.name), false);
      } else if (e.isFile()) {
        if (top && (e.name === file || [`${stem}.pdf`, `${stem}.docx`, `${stem}.html`].includes(e.name) || e.name.startsWith(`.${stem}.qwrite-`))) continue;
        if (path.basename(a) === '.qwrite' && (HISTORY_FILES.has(e.name) || e.name === 'settings.json')) continue;
        await fs.copyFile(path.join(a, e.name), path.join(b, e.name));
      }
    }
  };
  await walk(from, target, true);
  await copySettings(from, target, file, newFile);
  await fs.copyFile(docPath, path.join(target, newFile));
}

const isLocalPath = (s: string) => !!s.trim() && !/^([a-z][a-z0-9+.-]+:|\/\/|#|data:)/i.test(s) && s.length < 400 && !/[\n<>"|?*]/.test(s);

/** Files a document's text and front matter name: pictures, links to local files, includes, references, citation style, logos, CSS. */
export function filesNamedBy(text: string, meta: Obj): string[] {
  const out = new Set(referencedImages(text));
  for (const m of text.matchAll(/(?<!!)\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))/g)) {
    const p = (m[1] ?? m[2]).split('#')[0];
    if (/\.[a-z0-9]{1,5}$/i.test(p)) out.add(p);
  }
  for (const m of text.matchAll(/\{\{<\s*(?:include|embed|video)\s+["']?([^\s"'>#]+)/g)) out.add(m[1]);
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      if (/\.[A-Za-z][A-Za-z0-9]{0,4}$/.test(v)) out.add(v);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) Object.values(v).forEach(walk);
  };
  walk(meta);
  return [...out].filter(isLocalPath);
}

export interface Gathered {
  text: string;
  /** The same changes (links, formats) for another version of the text. */
  rewrite: (text: string) => string;
  /** What was copied (paths in the new folder). */
  files: string[];
  warnings: string[];
}

/**
 * Put a document that shares its folder with others into a folder of its own: its styles become
 * `_extensions/qwrite/`, the files it names are copied (those in its folder at the same relative path, others
 * into `assets/`), and its settings. Returns the document's text with formats and links changed; the caller
 * writes it.
 */
export async function gatherDocument(docPath: string, text: string, meta: Obj, target: string, newFile: string): Promise<Gathered> {
  const from = path.dirname(docPath);
  const files: string[] = [];
  const warnings: string[] = [];
  const inside = (abs: string) => {
    const r = path.relative(from, abs);
    return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : null;
  };
  await fs.mkdir(target, { recursive: true });

  const links: Array<[string, string]> = [];
  const copy = async (ref: string, abs: string, wanted: string) => {
    const { rel, copied } = await copyInto(target, abs, wanted);
    if (copied) files.push(rel);
    if (rel !== ref.replace(/\\/g, '/').replace(/^\.\//, '')) links.push([ref, rel]);
  };
  const named = filesNamedBy(text, meta)
    .map((ref) => ({ ref, abs: path.resolve(from, ref) }))
    .filter(({ abs }) => !same(abs, docPath) && !abs.split(path.sep).includes('_extensions') && fsSync.existsSync(abs) && fsSync.statSync(abs).isFile());
  for (const { ref, abs } of named) if (inside(abs)) await copy(ref, abs, inside(abs)!);
  for (const { ref, abs } of named) if (!inside(abs)) await copy(ref, abs, `assets/${path.basename(abs)}`);

  // Styles: the template it uses becomes its own. Other Quarto extensions beside it come along.
  const template = formatKeys(meta)
    .map((k) => splitExtensionFormat(k)?.template)
    .find((t): t is string => !!t && !!findExtensionDir(from, t)?.hasSpec);
  if (template) {
    const src = findExtensionDir(from, template)!.dir;
    if (!findExtensionDir(target, STYLES_NAME)?.hasSpec) await installStyles(target, src, { original: originalOf(src, template) });
  }
  const rewrite = (t: string) => {
    for (const [a, b] of links) t = replaceLink(t, a, b);
    try {
      return template ? withStyleFormats(t) : t;
    } catch {
      return t; // an old version with broken YAML
    }
  };
  const exts = path.join(from, '_extensions');
  for (const e of !same(from, target) && fsSync.existsSync(exts) ? await fs.readdir(exts, { withFileTypes: true }) : []) {
    if (!e.isDirectory() || fsSync.existsSync(path.join(exts, e.name, SPEC_FILE))) continue;
    await fs.cp(path.join(exts, e.name), path.join(target, '_extensions', e.name), { recursive: true, force: false });
  }
  if (!same(from, target)) await copySettings(from, target, path.basename(docPath), newFile);
  if (!same(from, target) && /^\s*(`{3,}|~{3,})\s*\{(r|python|julia|bash|ojs)\b/im.test(text)) warnings.push('Files that the document’s code reads were not copied: check that its code still finds them.');
  return { text: rewrite(text), rewrite, files, warnings };
}

/**
 * Copy `abs` (a file, or its content) into `dir` as `wanted` (a relative path). The same file already there is used; a different one is
 * kept, and the copy gets another name. Returns the path used, with forward slashes.
 */
export async function copyInto(dir: string, abs: string | Buffer, wanted: string): Promise<{ rel: string; copied: boolean }> {
  const data = typeof abs === 'string' ? await fs.readFile(abs) : abs;
  const base = wanted.split(path.sep).join('/');
  const ext = path.posix.extname(base);
  let rel = base;
  for (let i = 2; fsSync.existsSync(path.join(dir, rel)); i++) {
    if (data.equals(await fs.readFile(path.join(dir, rel)))) return { rel, copied: false };
    rel = `${base.slice(0, base.length - ext.length)}-${i}${ext}`;
  }
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await fs.writeFile(path.join(dir, rel), data);
  return { rel, copied: true };
}

/** Replace a file reference in markdown links and pictures, includes and front-matter values. */
export function replaceLink(text: string, from: string, to: string): string {
  const forms = [...new Set([from, encodeURI(from)])].map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const dest = /[\s()]/.test(to) ? `<${to}>` : to;
  for (const f of forms) {
    text = text.replace(new RegExp(`(\\]\\(\\s*)(?:<${f}>|${f}(?=[)\\s]))`, 'g'), (_m, a: string) => a + dest);
    text = text.replace(new RegExp(`(\\bsrc\\s*=\\s*["'])${f}(?=["'])`, 'g'), (_m, a: string) => a + to);
    text = text.replace(new RegExp(`(\\{\\{<\\s*(?:include|embed|video)\\s+["']?)${f}(?=["'\\s>#])`, 'g'), (_m, a: string) => a + to);
    const p = yamlParts(text);
    if (p) text = p.open + p.inner.replace(new RegExp(`(^|[\\s:\\-\\["'])${f}(?=["'\\],\\s]|$)`, 'gm'), (_m, a: string) => a + to) + p.close + p.rest;
  }
  return text;
}
