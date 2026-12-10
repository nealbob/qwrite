import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getSchema } from '@tiptap/core';
import type { PandocBlock } from '@qwrite/core/types';
import { schemaExtensions } from '../editor/schema';

export const schema = getSchema(schemaExtensions);

/** Locate Quarto's bundled pandoc directly (10-20x faster than spawning `quarto pandoc` through Deno). */
function quartoBundledPandoc(): string | null {
  const exe = process.platform === 'win32' ? 'pandoc.exe' : 'pandoc';
  const dirs = new Set<string>();
  if (process.env.QWRITE_QUARTO) dirs.add(path.dirname(process.env.QWRITE_QUARTO));
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    if (fs.existsSync(path.join(dir, process.platform === 'win32' ? 'quarto.exe' : 'quarto')) || fs.existsSync(path.join(dir, 'quarto.cmd'))) dirs.add(dir);
  }
  if (process.platform === 'win32') {
    for (const root of [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
      if (root) dirs.add(path.join(root, 'Quarto', 'bin'));
    }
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

let pandocBin: [string, string[]] | null = null;
function detectPandoc(): [string, string[]] {
  if (pandocBin) return pandocBin;
  const cands: Array<[string, string[]]> = [['pandoc', []]];
  const bundled = quartoBundledPandoc();
  if (bundled) cands.push([bundled, []]);
  cands.push(['quarto', ['pandoc']]);
  for (const cand of cands) {
    try {
      execFileSync(cand[0], [...cand[1], '--version'], { stdio: 'ignore' });
      return (pandocBin = cand);
    } catch {
      /* try next */
    }
  }
  return ['pandoc', []];
}

/** Parse markdown with the real pandoc (falling back to Quarto's bundled pandoc), as the server does. */
export function pandoc(md: string): PandocBlock[] {
  const [cmd, prefix] = detectPandoc();
  const out = execFileSync(cmd, [...prefix, '-f', 'markdown-smart', '-t', 'json'], { input: md, encoding: 'utf8' });
  return JSON.parse(out).blocks;
}

/** SoftBreak becomes a space in the editor by design; normalise for comparison. */
export function normalize<T>(x: T): T {
  return JSON.parse(JSON.stringify(x).replace(/\{"t":"SoftBreak"\}/g, '{"t":"Space"}'));
}
