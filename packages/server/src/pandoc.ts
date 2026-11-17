import type { PandocBlock } from '@qwrite/core';
import { protectChunks, restoreChunks } from './chunks.js';
import { HttpError, Queue, normalizeEol, run } from './util.js';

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
      for (const [cmd, prefix] of [
        ['pandoc', []],
        ['quarto', ['pandoc']],
      ] as Array<[string, string[]]>) {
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
    const doc = { 'pandoc-api-version': this.apiVersion, meta: {}, blocks: all };
    const wrap = opts.columns ? ['--wrap=auto', `--columns=${opts.columns}`] : ['--wrap=preserve'];
    let md = await this.exec(['-f', 'json', '-t', 'markdown-smart', ...wrap], JSON.stringify(doc));
    if (guard) md = md.replace(new RegExp(`\\n*${END_MARK}\\n*$`), '\n');
    return braceTableNote(restoreShortcodes(restoreChunks(md)));
  }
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
