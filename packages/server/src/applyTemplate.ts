/**
 * File > Apply template: give the open document another template's styles, and if asked its cover, title block,
 * imprint and contents, or its whole text. See docs/DOCUMENT_FORMAT_PLAN.md, "Templates". The front matter is
 * never replaced: fields the template's text prints and the document does not have are added.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { frontPartOf, splitBlocks, splitExtensionFormat, stripComments } from '@qwrite/core';
import type { ApplyTemplateMode } from '@qwrite/core/types';
import { patchYamlText, yamlParts } from './doc.js';
import { hasOwnFolder, isDocumentFolder } from './docfolder.js';
import { stripCoverAttrs } from './saveTemplate.js';
import {
  BUNDLED_DIR,
  copyStarterAssets,
  formatKeys,
  formatWithTemplate,
  installStyles,
  installTemplate,
  isSafeTemplateName,
  libraryDir,
  readSpec,
  STARTER_FILE,
  starterDir,
  STYLES_NAME,
  templateSourceDir,
} from './template.js';
import { HttpError } from './util.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

const isPageBreak = (s: string) => /^(\{\{<\s*pagebreak\s*>\}\}|\\newpage|\\pagebreak)$/.test(s.trim());

/** A starter's leading blocks: cover, title block, imprint and contents, with the page breaks between them. */
export function takeFront(md: string): string {
  const out: string[] = [];
  for (const b of splitBlocks(md)) {
    if (b.kind === 'yaml') continue;
    if (!frontPartOf(b.source) && !isPageBreak(b.source)) break;
    out.push(b.source.trimEnd());
  }
  return out.some((s) => frontPartOf(s)) ? out.join('\n\n') : '';
}

/** A document's text without its cover, title block, imprint and contents (and the page breaks before its text). */
export function dropFront(body: string): string {
  let out = '';
  let started = false;
  for (const b of splitBlocks(body)) {
    if (frontPartOf(b.source) || (!started && isPageBreak(b.source))) continue;
    if (b.source.trim()) started = true;
    out += b.source;
  }
  return out.replace(/^\s+/, '');
}

const FIELD = /\{\{<\s*meta\s+([^\s>]+)\s*>\}\}/g;

function metaAt(meta: Obj, key: string): unknown {
  let v: unknown = meta;
  for (const k of key.split('.')) v = Array.isArray(v) ? v[Number(k) - 1] : isObj(v) ? v[k] : undefined;
  return v;
}

/**
 * The template's fields fitted to the document's front matter: `author.1.name` becomes `author.1` or `author`
 * where the authors are plain names (and the other way round), and a line for something the document's own
 * field does not have (a second author) is left out.
 */
export function fitFields(md: string, meta: Obj): string {
  const fit = (key: string): string | null => {
    const top = key.split('.')[0];
    if (!(top in meta) || meta[top] == null) return key; // added from the template
    if (top === 'author') {
      const m = /^author(?:\.(\d+))?(?:\.name)?$/.exec(key);
      if (m) {
        const list = Array.isArray(meta.author) ? meta.author : [meta.author];
        const one = list[Number(m[1] ?? 1) - 1];
        if (one == null) return null;
        const at = Array.isArray(meta.author) ? `author.${m[1] ?? 1}` : 'author';
        return isObj(one) ? `${at}.name` : at;
      }
    }
    const v = metaAt(meta, key);
    return v == null || v === '' ? (key.includes('.') ? null : key) : key;
  };
  return md
    .split(/(\n[ \t]*\n)/)
    .filter((para, i, all) => {
      if (i % 2) return !(all[i - 1] && [...all[i - 1].matchAll(FIELD)].some((m) => fit(m[1]) === null));
      return ![...para.matchAll(FIELD)].some((m) => fit(m[1]) === null);
    })
    .join('')
    .replace(FIELD, (_m, k: string) => `{{< meta ${fit(k) ?? k} >}}`);
}

/** Front-matter fields of the starter that `text` prints and the document does not have. */
export function missingFields(text: string, meta: Obj, starter: Obj): Obj {
  const out: Obj = {};
  for (const m of text.matchAll(FIELD)) {
    const k = m[1].split('.')[0];
    if (!(k in meta) && k in starter) out[k] = starter[k];
  }
  if ('date' in out && 'date-format' in starter && !('date-format' in meta)) out['date-format'] = starter['date-format'];
  return out;
}

/** Does the document have its folder's styles to itself (so a template may replace them)? */
function ownsStyles(docPath: string, meta: Obj): boolean {
  return formatKeys(meta).some((k) => splitExtensionFormat(k)?.template === STYLES_NAME) || isDocumentFolder(path.dirname(docPath)) || hasOwnFolder(docPath);
}

export interface Applied {
  text: string;
  /** The old text, saved beside the document (options 2 and 3). */
  backup: string | null;
  title: string;
  /** Pictures and other files that came with it. */
  files: string[];
}

/** Install the template for the document and return the document's new text (the caller writes it). */
export async function applyTemplate(o: {
  docPath: string;
  text: string;
  meta: Obj;
  name: string;
  mode: ApplyTemplateMode;
  bundledDir?: string;
  libDir?: string;
  base?: Buffer;
}): Promise<Applied> {
  const bundledDir = o.bundledDir ?? BUNDLED_DIR;
  const libDir = o.libDir ?? libraryDir();
  const docDir = path.dirname(o.docPath);
  if (!isSafeTemplateName(o.name)) throw new HttpError(400, `"${o.name}" is not a valid template name`);
  const src = templateSourceDir(docDir, o.name, bundledDir, libDir);
  if (!src || o.name === STYLES_NAME) throw new HttpError(404, `no template "${o.name}"`);
  const from = o.mode === 'styles' ? null : starterDir(docDir, o.name, bundledDir, libDir);
  let starter = from ? (await fs.readFile(path.join(from, STARTER_FILE), 'utf8')).replace(/\r\n/g, '\n') : '';
  if (o.mode !== 'styles' && !from) throw new HttpError(400, `template "${o.name}" has styles only, no text`);
  if (o.mode === 'front' && !takeFront(starter)) throw new HttpError(400, `template "${o.name}" has no cover, title block, imprint or contents`);

  // The old text first: whatever fails later, it is safe.
  let backup: string | null = null;
  if (o.mode !== 'styles') {
    const stem = path.basename(o.docPath).replace(/\.[^.]+$/, '');
    for (let i = 1; !backup; i++) {
      const f = path.join(docDir, `${stem} (before template${i > 1 ? ` ${i}` : ''}).qmd`);
      if (!fsSync.existsSync(f)) backup = f;
    }
    await fs.writeFile(backup, o.text, { encoding: 'utf8', flag: 'wx' });
  }

  let styleName = STYLES_NAME;
  let title: string;
  if (ownsStyles(o.docPath, o.meta)) title = (await installStyles(docDir, src, { base: o.base })).title;
  else {
    // Other documents share the folder: the template goes beside theirs, under its own name.
    styleName = o.name;
    await installTemplate(docDir, o.name, bundledDir, o.base, libDir);
    title = (await readSpec(src)).parsed.spec.title;
  }

  let files: string[] = [];
  const p = yamlParts(o.text);
  let body = p ? p.rest : o.text;
  const set: Obj = { format: formatWithTemplate(o.meta.format, styleName) };
  if (from) {
    const sp = yamlParts(starter);
    const smeta = ((sp && YAML.parse(sp.inner)) ?? {}) as Obj;
    const text = stripComments(o.mode === 'front' ? takeFront(starter) : (sp ? sp.rest : starter).trimStart());
    const extra: Obj = missingFields(text, o.meta, smeta);
    if (o.mode === 'all' && !('bibliography' in o.meta)) for (const k of ['bibliography', 'csl', 'citeproc', 'citation-location']) if (k in smeta && !(k in o.meta)) extra[k] = smeta[k];
    // Copied as one text, so a renamed picture or bibliography is renamed in both.
    const joined = `${YAML.stringify(extra, { lineWidth: 0 })}\u0000${fitFields(text, o.meta)}`;
    const copied = await copyStarterAssets(from, docDir, joined, (rel) => joined.includes(rel));
    files = copied.copied;
    const [extraText, newText] = copied.text.split('\u0000');
    Object.assign(set, YAML.parse(extraText) ?? {});
    starter = newText.trimEnd();
    body = o.mode === 'all' ? `\n${starter}\n` : `\n${starter}\n\n${dropFront(body)}`;
  } else body = stripCoverAttrs(body);

  const text = p ? p.open + patchYamlText(p.inner, set, []) + p.close + body : `---\n${YAML.stringify(set, { lineWidth: 0 })}---\n\n${body.trimStart()}`;
  return { text, backup, title, files };
}
