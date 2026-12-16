import fs from 'node:fs';
import path from 'node:path';
import type { PandocBlock } from '@qwrite/core';
import { protectChunks, restoreChunks } from './chunks.js';
import { HttpError, Queue, normalizeEol, programFor, run } from './util.js';

/** Locate Quarto's bundled pandoc executable directly to skip Quarto's Deno wrapper on every parse/write. */
function quartoBundledPandoc(): string | null {
  const exe = process.platform === 'win32' ? 'pandoc.exe' : 'pandoc';
  const dirs = new Set<string>();
  const resolvedQuarto = programFor('quarto');
  if (resolvedQuarto && resolvedQuarto !== 'quarto' && path.isAbsolute(resolvedQuarto)) dirs.add(path.dirname(resolvedQuarto));
  if (process.env.QWRITE_QUARTO) dirs.add(path.dirname(process.env.QWRITE_QUARTO));
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    if (fs.existsSync(path.join(dir, process.platform === 'win32' ? 'quarto.exe' : 'quarto')) || fs.existsSync(path.join(dir, 'quarto.cmd'))) dirs.add(dir);
  }
  if (process.platform === 'win32') {
    for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
      if (root) {
        dirs.add(path.join(root, 'Quarto', 'bin'));
        dirs.add(path.join(root, 'RStudio', 'resources', 'app', 'bin', 'quarto', 'bin'));
        dirs.add(path.join(root, 'Positron', 'resources', 'app', 'quarto', 'bin'));
      }
    }
  } else if (process.platform === 'darwin') {
    dirs.add('/Applications/quarto/bin');
    dirs.add('/Applications/RStudio.app/Contents/Resources/app/bin/quarto/bin');
    dirs.add('/Applications/Positron.app/Contents/Resources/app/quarto/bin');
  }
  for (const bin of dirs) {
    for (const rel of [
      ['tools', exe],
      ['tools', 'x86_64', exe],
      ['tools', 'aarch64', exe],
    ]) {
      const p = path.join(bin, ...rel);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

export interface PandocDoc {
  'pandoc-api-version': number[];
  meta: Record<string, unknown>;
  blocks: PandocBlock[];
}

/** Wraps the pandoc executable: stdin/stdout, UTF-8, serialised through a small queue. */
const END_MARK = 'QWRITEENDMARKQWRITE';

export class PandocService {
  private cmd: string | null = null;
  private prefix: string[] = [];
  private apiVersion: number[] = [1, 23, 1];
  private queue = new Queue(4);
  private detecting?: Promise<void>;

  private async detect(): Promise<void> {
    if (this.cmd) return;
    this.detecting ??= (async () => {
      const cands: Array<[string, string[]]> = [['pandoc', []]];
      const bundled = !process.env.QWRITE_PANDOC ? quartoBundledPandoc() : null;
      if (bundled) cands.push([bundled, []]);
      cands.push(['quarto', ['pandoc']]);
      for (const [cmd, prefix] of cands) {
        try {
          const r = await run(cmd, [...prefix, '--version']);
          if (r.code === 0) {
            this.cmd = cmd;
            this.prefix = prefix;
            return;
          }
        } catch {
          /* try next */
        }
      }
      this.detecting = undefined;
      throw new HttpError(500, 'pandoc not found (tried `pandoc` and `quarto pandoc`)');
    })();
    await this.detecting;
  }

  /** Run pandoc with arguments; returns stdout as text. Throws HttpError(500) on failure. */
  async exec(args: string[], input = '', cwd?: string): Promise<string> {
    await this.detect();
    return this.queue.run(async () => {
      const r = await run(this.cmd!, [...this.prefix, ...args], { input: Buffer.from(input, 'utf8'), cwd });
      if (r.code !== 0) throw new HttpError(500, `pandoc failed (${r.code}): ${r.stderr.trim().slice(0, 500)}`);
      return normalizeEol(r.stdout.toString('utf8'));
    });
  }

  async parseDoc(markdown: string): Promise<PandocDoc> {
    const out = await this.exec(['-f', 'markdown-smart', '-t', 'json'], protectChunks(markdown));
    const doc = JSON.parse(out) as PandocDoc;
    this.apiVersion = doc['pandoc-api-version'];
    return doc;
  }

  async parse(markdown: string): Promise<PandocBlock[]> {
    return (await this.parseDoc(markdown)).blocks;
  }

  /** Markdown for `blocks`; `columns` wraps paragraphs at that width instead of preserving breaks. */
  async write(blocks: PandocBlock[], opts: { columns?: number } = {}): Promise<string> {
    if (blocks.length === 0) return '';
    await this.detect();
    // Pandoc's markdown writer drops a `Div ("refs", ...)` that is the last block of the document
    // (it takes it for citeproc's own reference list), so an end marker keeps it.
    const last = blocks[blocks.length - 1];
    const guard = last.t === 'Div' && (last.c as [[string]])[0][0] === 'refs';
    const all = guard ? [...blocks, { t: 'Para', c: [{ t: 'Str', c: END_MARK }] }] : blocks;
    const doc = { 'pandoc-api-version': this.apiVersion, meta: {}, blocks: fencePlainCode(all) };
    const wrap = opts.columns ? ['--wrap=auto', `--columns=${opts.columns}`] : ['--wrap=preserve'];
    let md = await this.exec(['-f', 'json', '-t', 'markdown-smart', ...wrap], JSON.stringify(doc));
    if (guard) md = md.replace(new RegExp(`\\n*${END_MARK}\\n*$`), '\n');
    return restoreBlankLines(braceTableNote(restoreShortcodes(restoreChunks(restorePlainFences(md)))));
  }
}

/** Marker classes (see fencePlainCode): a code block with no attributes, and one to fence with tildes. */
const PLAIN_FENCE = 'qw-fence';
const TILDE_FENCE = 'qw-tilde';

type CodeAttr = [string, string[], [string, string][]];

/**
 * Pandoc's markdown writer writes a code block with no attributes as indented code. qwrite writes every
 * code block fenced: attribute-less ones get a marker class, removed again by restorePlainFences.
 * A code block that opens a list item is marked for a ~~~ fence instead: Pandoc reads both "-   ```"
 * and indented code there back as a paragraph.
 */
export function fencePlainCode<T>(node: T): T {
  if (Array.isArray(node)) return node.map(fencePlainCode) as T;
  if (!node || typeof node !== 'object') return node;
  const n = node as { t?: string; c?: unknown };
  const item = (blocks: unknown[]) => blocks.map((b, i) => (i === 0 ? tildeCode(b) : fencePlainCode(b)));
  if (n.t === 'BulletList') return { ...n, c: (n.c as unknown[][]).map(item) } as T;
  if (n.t === 'OrderedList') {
    const [attrs, items] = n.c as [unknown, unknown[][]];
    return { ...n, c: [attrs, items.map(item)] } as T;
  }
  if (n.t === 'CodeBlock') {
    const [[id, classes, kvs], text] = n.c as [CodeAttr, string];
    if (!id && !classes.length && !kvs.length) return { ...n, c: [['', [PLAIN_FENCE], []], text] } as T;
    return node;
  }
  if (n.c === undefined) return node;
  return { ...n, c: fencePlainCode(n.c) } as T;
}

function tildeCode(b: unknown): unknown {
  const n = b as { t?: string; c?: unknown };
  if (n?.t !== 'CodeBlock') return fencePlainCode(b);
  const [[id, classes, kvs], text] = n.c as [CodeAttr, string];
  return { ...n, c: [[id, [...classes, TILDE_FENCE], kvs], text] };
}

/** Inverse of fencePlainCode on Pandoc's output. */
export function restorePlainFences(md: string): string {
  if (!md.includes(PLAIN_FENCE) && !md.includes(TILDE_FENCE)) return md;
  const lines = md.split('\n');
  let close: { re: RegExp; tilde: boolean } | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (close) {
      const m = close.re.exec(lines[i]);
      if (m) {
        if (close.tilde) lines[i] = m[1] + '~'.repeat(m[2].length);
        close = null;
      }
      continue;
    }
    const m = /^([^`~\n]*?)(`{3,}|~{3,})[ \t]*(.*?)[ \t]*$/.exec(lines[i]);
    if (!m || m[1].trim().startsWith('`')) continue;
    const [, prefix, fence, info] = m;
    if (fence[0] === '`' && info.includes('`')) continue;
    const ch = fence[0] === '`' ? '`' : '~';
    close = { re: new RegExp(`^([ \t>]*)(${ch}{${fence.length},})[ \t]*$`), tilde: false };
    const classes = info.startsWith('{') ? info : info ? `{.${info}}` : '';
    const tilde = /[{\s]\.qw-tilde(?=[\s}])/.test(classes);
    if (!tilde && !/^\{\.qw-fence\}$/.test(classes)) continue;
    let rest = classes.replace(/\s*\.qw-(?:tilde|fence)(?=[\s}])/g, '').replace(/^\{\s*/, '{');
    if (rest === '{}') rest = '';
    else if (/^\{\.[^\s.#{}="']+\}$/.test(rest)) rest = rest.slice(2, -1);
    close.tilde = tilde;
    lines[i] = prefix + (tilde ? '~'.repeat(fence.length) : fence) + (rest ? ' ' + rest : '');
  }
  return lines.join('\n');
}

/** Pandoc writes a one-class div as `::: table-note`; qwrite writes table notes as `::: {.table-note}`. */
export function braceTableNote(md: string): string {
  return md.replace(/^([ \t]*:{3,}) table-note[ \t]*$/gm, '$1 {.table-note}');
}

/**
 * Pandoc escapes the text of Quarto shortcodes (`{{\< meta title \>}}`, `\_x`), which Quarto
 * would no longer recognise. Undo the escaping inside `{{\< ... \>}}`.
 */
export function restoreShortcodes(md: string): string {
  return md.replace(/\{\{\\<([\s\S]*?)\\>\}\}/g, (_all, inner: string) => '{{<' + inner.replace(/\\([_*[\]#~^$&@"'`|\\])/g, '$1') + '>}}');
}

/**
 * Pandoc writes a non-breaking-space blank-line paragraph (`Para [Str "\u00a0"]`) as a literal
 * Unicode NBSP, which is invisible in plain-text editors. Write it as `&nbsp;` outside fenced code
 * blocks so blank lines are readable in Source mode and round-trip to the same Pandoc AST.
 */
export function restoreBlankLines(md: string): string {
  if (!md.includes('\u00a0')) return md;
  const lines = md.split('\n');
  let close: RegExp | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (close) {
      if (close.test(lines[i])) close = null;
      continue;
    }
    const fm = /^([ \t>]*)(`{3,}|~{3,})/.exec(lines[i]);
    if (fm) {
      const ch = fm[2][0];
      const rest = lines[i].slice(fm[0].length);
      if (!(ch === '`' && rest.includes('`'))) {
        close = new RegExp(`^[ \\t>]*${ch}{${fm[2].length},}[ \\t]*$`);
        continue;
      }
    }
    const m = /^([ \t>]*)\u00a0[ \t]*$/.exec(lines[i]);
    if (m) lines[i] = `${m[1]}&nbsp;`;
  }
  return lines.join('\n');
}
