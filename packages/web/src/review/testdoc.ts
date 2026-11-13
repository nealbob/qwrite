/**
 * Test helper: build a DocPayload-like block list the way the server does
 * (splitBlocks, comments -> spans, one Pandoc parse per block) and load it
 * into a PM doc. Node only (uses child_process via ../pandoc/testutil).
 */
import { commentsToSpans, splitBlocks } from '@qwrite/core';
import type { DocBlock } from '@qwrite/core/types';
import { toPM } from '../pandoc/doc';
import { pandoc, schema } from '../pandoc/testutil';

const cache = new Map<string, DocBlock['ast']>();

function parse(source: string): DocBlock['ast'] {
  let ast = cache.get(source);
  if (!ast) cache.set(source, (ast = pandoc(commentsToSpans(source).text)));
  return JSON.parse(JSON.stringify(ast));
}

export function docBlocks(text: string): DocBlock[] {
  return splitBlocks(text).map((b) => {
    let ast: DocBlock['ast'];
    if (b.kind === 'yaml' || b.kind === 'footnote-def' || b.kind === 'link-def') ast = [];
    else ast = parse(b.source);
    return { ...b, ast };
  });
}

export function loadDoc(text: string) {
  const blocks = docBlocks(text);
  const doc = toPM(blocks, schema);
  return { blocks, doc };
}
