/** The front of a document: its cover, title block, imprint and contents (File > Apply template can replace them). */
import { splitBlocks } from './blocks.js';
import type { TemplatePart } from './types.js';

const FRONT: Array<[TemplatePart, RegExp]> = [
  ['cover', /^[ \t]*:{3,}[ \t]*(\{[^}\n]*\.cover\b(?!-)|cover[ \t]*$)/],
  ['title-block', /^[ \t]*:{3,}[ \t]*\{[^}\n]*\.title-block\b/],
  ['imprint', /^[ \t]*:{3,}[ \t]*\{[^}\n]*\.imprint\b/],
  ['contents', /^[ \t]*:{3,}[ \t]*\{[^}\n]*\.toc-here\b/],
];

/** The cover, title block, imprint or contents a block is, if any. */
export function frontPartOf(source: string): TemplatePart | null {
  const first = source.replace(/^\s+/, '').split('\n')[0];
  return FRONT.find(([, re]) => re.test(first))?.[0] ?? null;
}

/** The front parts a markdown text has. */
export function frontParts(md: string): TemplatePart[] {
  return [...new Set(splitBlocks(md).map((b) => frontPartOf(b.source)))].filter((p): p is TemplatePart => !!p);
}
