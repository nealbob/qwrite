import { execFileSync } from 'node:child_process';
import { getSchema } from '@tiptap/core';
import type { PandocBlock } from '@qwrite/core/types';
import { schemaExtensions } from '../editor/schema';

export const schema = getSchema(schemaExtensions);

/** Parse markdown with the real pandoc, as the server does. */
export function pandoc(md: string): PandocBlock[] {
  const out = execFileSync('pandoc', ['-f', 'markdown-smart', '-t', 'json'], { input: md, encoding: 'utf8' });
  return JSON.parse(out).blocks;
}

/** SoftBreak becomes a space in the editor by design; normalise for comparison. */
export function normalize<T>(x: T): T {
  return JSON.parse(JSON.stringify(x).replace(/\{"t":"SoftBreak"\}/g, '{"t":"Space"}'));
}
