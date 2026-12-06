/**
 * File > Save as template: the open document becomes a new template in My templates (`~/.qwrite/templates/<name>/`).
 * A snapshot, as Word's "Save as template": no existing document changes. See docs/TEMPLATES_PLAN.md, "How
 * templates are made and changed".
 *
 * - The look: the spec of the qwrite template the document uses (or the Styles tab's unsaved changes to
 *   it), with the document's own front-matter page and font settings and its cover block's settings folded in.
 * - The starting document: the document's text without comments, its `format:` renamed to the new
 *   template's formats, the settings folded into the spec taken out of it; optionally only its headings
 *   (and cover, imprint, contents, references) with a placeholder line under each heading.
 * - The pictures, bibliographies and citation style it refers to, copied into `assets/` with the links
 *   rewritten.
 */
import { MD_IMAGE } from './assets.js';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { COVER_ATTRS, coverSpecKey, coverWithAttrs, deepMerge, defaultCover, normalizeTemplateSpec, settingsFromMeta, splitBlocks, splitExtensionFormat, stripComments, unifyTitleSizes } from '@qwrite/core';
import { patchYamlText, yamlParts } from './doc.js';
import { coverDivAttrs } from './cover.js';
import { BUNDLED_DIR, findExtensionDir, formatKeys, formatWithTemplate, libraryDir, SPEC_FILE, STARTER_FILE, STYLES_NAME, updateSpecText } from './template.js';
import { HttpError } from './util.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export interface SaveAsTemplateRequest {
  name: string;
  title: string;
  description?: string;
  /** Keep the document's text as the starter (else only its headings and structure). */
  keepText: boolean;
  /** The Styles tab's unsaved changes to the document's template (the raw spec), to include. */
  spec?: Obj | null;
  /** Replace a template of that name in My templates. */
  replace?: boolean;
}

export { settingsFromMeta };

/** The markdown with the cover block's fence keeping only its id and classes (its settings moved into the spec). */
export function stripCoverAttrs(md: string): string {
  return md.replace(/^([ \t]*:{3,}[ \t]*)\{([^}\n]*)\}([ \t]*)$/m, (line, a: string, inner: string, z: string) => {
    if (!/(^|\s)\.cover(\s|$)/.test(inner)) return line;
    const kept = inner.replace(/\s*([A-Za-z][\w-]*)=(?:"(?:[^"\\]|\\.)*"|'[^']*'|\S+)/g, (m, k: string) => ((COVER_ATTRS as readonly string[]).includes(k) ? '' : m)).trim();
    return `${a}{${kept}}${z}`;
  });
}

const KEEP_DIV = /^[ \t]*:{3,}[ \t]*\{[^}\n]*(\.cover\b(?!-)|\.imprint\b|\.toc-here\b|#refs\b)/;
const PLACEHOLDER = 'Write this section here.';

/** Only the document's structure: headings (each with a placeholder line), cover, imprint, contents, references, page breaks. */
export function headingsOnly(body: string): string {
  const out: string[] = [];
  for (const b of splitBlocks(body)) {
    const src = b.source.replace(/\s+$/, '');
    if (b.kind === 'yaml') out.push(src);
    else if (b.kind === 'heading') out.push(src, PLACEHOLDER);
    else if (b.kind === 'div' && KEEP_DIV.test(src)) out.push(src);
    else if (b.kind === 'paragraph' && /^\{\{<\s*pagebreak\s*>\}\}$/.test(src.trim())) out.push(src);
  }
  return out.join('\n\n') + '\n';
}

/** Local files a document refers to: pictures in the text, `bibliography:` and `csl:` in the front matter. */
export function referencedFiles(md: string, meta: Obj): string[] {
  const out = new Set<string>();
  // Pandoc writes a space in a file name as %20.
  for (const m of md.matchAll(MD_IMAGE)) out.add(m[1].replace(/^<|>$/g, '').replace(/%20/g, ' '));
  const add = (v: unknown) => {
    if (typeof v === 'string') out.add(v);
    else if (Array.isArray(v)) v.forEach(add);
  };
  add(meta.bibliography);
  add(meta.csl);
  return [...out].filter((p) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(p) && !p.startsWith('data:'));
}

export async function saveDocumentAsTemplate(o: {
  docPath: string;
  text: string;
  meta: Obj;
  req: SaveAsTemplateRequest;
  libDir?: string;
  bundledDir?: string;
}): Promise<{ dir: string; name: string; assets: string[]; warnings: string[] }> {
  const { req } = o;
  const name = (req.name ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) throw new HttpError(400, `"${name}" cannot be a template name: use letters, digits, - and _ (it becomes the folder name and the formats ${name}-docx etc.)`);
  if (name === STYLES_NAME) throw new HttpError(400, `"${name}" is the name of every document's own styles: choose another name`);
  const title = (req.title ?? '').trim() || name;
  const libDir = o.libDir ?? libraryDir();
  const bundledDir = o.bundledDir ?? BUNDLED_DIR;
  const target = path.join(libDir, name);
  if (fsSync.existsSync(path.join(bundledDir, name, SPEC_FILE))) throw new HttpError(409, `a template bundled with QWrite is called "${name}": choose another name`);
  if (fsSync.existsSync(target) && !req.replace) throw new HttpError(409, `My templates already has "${name}"`);
  const docDir = path.dirname(o.docPath);
  const warnings: string[] = [];

  // --- the look --------------------------------------------------------------------------------------
  const used = formatKeys(o.meta)
    .map((k) => splitExtensionFormat(k)?.template)
    .find((t): t is string => !!t && !!findExtensionDir(docDir, t)?.hasSpec);
  const fromDir = used ? findExtensionDir(docDir, used)!.dir : null;
  const baseText = fromDir ? await fs.readFile(path.join(fromDir, SPEC_FILE), 'utf8') : '';
  let raw: Obj = req.spec && isObj(req.spec) ? { ...req.spec } : ((baseText ? YAML.parse(baseText) : null) ?? {});
  if (!isObj(raw)) raw = {};
  const settings = settingsFromMeta(o.meta, used ?? null);
  raw = deepMerge(raw, settings.patch);
  const attrs = coverDivAttrs(o.text);
  if (attrs) {
    const own = Object.fromEntries(Object.entries(attrs).filter(([k]) => (COVER_ATTRS as readonly string[]).includes(k)));
    const base = normalizeTemplateSpec(raw, name).spec;
    const check = coverWithAttrs(base.cover ?? defaultCover(base), own, (base.page.heightMm / 25.4) * 72);
    warnings.push(...check.errors);
    const good = Object.entries(own).filter(([k, v]) => !coverWithAttrs(base.cover ?? defaultCover(base), { [k]: v }).errors.length);
    if (good.length) raw.cover = { ...(isObj(raw.cover) ? raw.cover : {}), ...Object.fromEntries(good.map(([k, v]) => [coverSpecKey(k), /-size$/.test(k) ? Number(v.replace(/pt$/, '')) : v])) };
  }
  raw = unifyTitleSizes(raw);
  raw.name = name;
  raw.title = title;
  if (req.description != null) raw.description = req.description.trim();
  const parsed = normalizeTemplateSpec(raw, name);
  if (parsed.errors.length) throw new HttpError(400, `the template would have errors:\n- ${parsed.errors.join('\n- ')}`);
  let specText = baseText ? updateSpecText(baseText, raw) : YAML.stringify(raw, { lineWidth: 0 });
  const sdoc = YAML.parseDocument(specText);
  // A comment beside a value that changed described the old value: drop it.
  const before = (baseText ? YAML.parse(baseText) : null) ?? {};
  const walk = (now: unknown, was: unknown, at: string[]) => {
    if (isObj(now)) for (const [k, v] of Object.entries(now)) walk(v, isObj(was) ? was[k] : undefined, [...at, k]);
    else if (JSON.stringify(now) !== JSON.stringify(was)) {
      const n = sdoc.getIn(at, true);
      if (YAML.isNode(n)) n.comment = undefined;
    }
  };
  walk(raw, before, []);
  sdoc.commentBefore = ` qwrite template "${name}", saved from ${path.basename(o.docPath)}${used && used !== STYLES_NAME ? ` (template "${used}")` : ''} on ${new Date().toISOString().slice(0, 10)}.\n Edit it in qwrite (the Styles tab) or here; qwrite generates the rest of the template from it.`;
  specText = sdoc.toString({ lineWidth: 0 });

  // --- the starting document -----------------------------------------------------------------------------
  let text = stripCoverAttrs(stripComments(o.text).replace(/\r\n/g, '\n'));
  const fm = yamlParts(text);
  const format = formatWithTemplate(o.meta.format, name);
  if (isObj(format))
    for (const [k, v] of Object.entries(format)) {
      if (!isObj(v)) continue;
      const left = Object.fromEntries(Object.entries(v).filter(([kk]) => !settings.keys.includes(kk)));
      format[k] = Object.keys(left).length ? left : 'default';
    }
  if (fm) text = fm.open + patchYamlText(fm.inner, { format }, settings.keys.filter((k) => k in o.meta)) + fm.close + fm.rest;
  else text = `---\n${YAML.stringify({ format }, { lineWidth: 0 })}---\n\n${text}`;
  if (!req.keepText) {
    const p = yamlParts(text);
    text = p ? p.open + p.inner + p.close + '\n' + headingsOnly(p.rest) : headingsOnly(text);
  }

  // --- its files -----------------------------------------------------------------------------------------
  const copies: Array<[string, string]> = [];
  const taken = new Set<string>();
  for (const ref of referencedFiles(text, o.meta)) {
    const abs = path.resolve(docDir, ref);
    if (!fsSync.existsSync(abs) || !fsSync.statSync(abs).isFile()) {
      warnings.push(`${ref} was not found, so it is not in the template`);
      continue;
    }
    const ext = path.extname(abs);
    const stem = path.basename(abs, ext);
    let rel = `assets/${stem}${ext}`;
    for (let i = 2; taken.has(rel.toLowerCase()); i++) rel = `assets/${stem}-${i}${ext}`;
    taken.add(rel.toLowerCase());
    copies.push([abs, rel]);
    if (rel !== ref) {
      const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      text = text.replace(new RegExp(`(\\]\\(\\s*<?)${esc}(?=[>)\\s])`, 'g'), `$1${rel}`);
      const p = yamlParts(text);
      if (p) text = p.open + p.inner.replace(new RegExp(`(^|[\\s:\\-\\["'])${esc}(?=["'\\],\\s]|$)`, 'gm'), `$1${rel}`) + p.close + p.rest;
    }
  }

  // --- write ---------------------------------------------------------------------------------------------
  // Writing memory that came with the styles goes into the template. (Read first: the document may be from this one.)
  const memory = fromDir ? path.join(fromDir, 'memory') : '';
  if (fsSync.existsSync(target)) await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(path.join(target, 'assets'), { recursive: true });
  await fs.writeFile(path.join(target, SPEC_FILE), specText, 'utf8');
  await fs.writeFile(path.join(target, STARTER_FILE), text, 'utf8');
  if (memory && fsSync.existsSync(memory)) await fs.cp(memory, path.join(target, 'memory'), { recursive: true });
  for (const [abs, rel] of copies) await fs.copyFile(abs, path.join(target, rel));
  if (!copies.length) await fs.rmdir(path.join(target, 'assets')).catch(() => {});
  return { dir: target, name, assets: copies.map(([, r]) => r), warnings };
}
