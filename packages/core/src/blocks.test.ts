import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { hashText, splitBlocks } from './blocks.js';
import type { SourceBlock } from './types.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../fixtures');

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function checkTiling(text: string, blocks: SourceBlock[]) {
  expect(blocks.map((b) => b.source).join('')).toBe(text);
  let pos = 0;
  blocks.forEach((b, i) => {
    expect(b.index).toBe(i);
    expect(b.start).toBe(pos);
    expect(b.end).toBe(pos + b.source.length);
    expect(b.source.length).toBeGreaterThan(0);
    expect(text.slice(b.start, b.end)).toBe(b.source);
    expect(b.id).toBe(`b${i}-${hashText(b.source)}`);
    pos = b.end;
  });
  expect(pos).toBe(text.length);
}

/** First line of each block, for readable assertions. */
function heads(blocks: SourceBlock[]): string[] {
  return blocks.map((b) => b.source.replace(/^\s*\n/, '').split(/\r?\n/)[0]);
}

function blockContaining(blocks: SourceBlock[], needle: string): SourceBlock {
  const b = blocks.find((x) => x.source.includes(needle));
  if (!b) throw new Error('no block contains ' + needle);
  return b;
}

describe('hashText', () => {
  it('is stable, hex, and discriminates', () => {
    expect(hashText('hello')).toBe(hashText('hello'));
    expect(hashText('hello')).toMatch(/^[0-9a-f]{16}$/);
    expect(hashText('hello')).not.toBe(hashText('hellp'));
    expect(hashText('')).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('splitBlocks tiling property', () => {
  const pieces = [
    '---\n', '---', '...\n', 'title: x\n', '```\n', '```{r}\n', '````\n', '~~~\n', '~~~~ {.py}\n', ':::\n',
    '::: {.callout-note}\n', ':::: col\n', '::::\n', '$$\n', '$$ {#eq-x}\n', '$$x$$', '<!--', '-->', '<div>\n',
    '</div>\n', '<table>', '\n', '\r\n', '\n\n', '\r\n\r\n', '\r', '  ', '\t', '    ', '- item\n', '* star\n',
    '1. one\n', '# Heading\n', '## H2', '| a | b |\n', '|---|---|\n', ': cap {#tbl-x}\n', 'Table: t\n',
    'text ', 'word', '[^1]: note\n', '[x]: http://e.org\n', '> quote\n', '`code`', '``', '€', '😀', '﻿',
    '{==a==}{>>@n #c1: b<<}', '-----\n', '------ ----\n', '+--+--+\n', 'Term\n', ':   def\n',
  ];
  it('tiles random messy inputs exactly', () => {
    const r = rng(42);
    for (let iter = 0; iter < 3000; iter++) {
      const n = Math.floor(r() * 40);
      let s = '';
      for (let k = 0; k < n; k++) s += pieces[Math.floor(r() * pieces.length)];
      const blocks = splitBlocks(s);
      checkTiling(s, blocks);
    }
  });
  it('tiles random character soup', () => {
    const r = rng(7);
    const chars = 'ab \n\r\t-*:`~$<>!|#[]^{}=+.1é😀';
    for (let iter = 0; iter < 2000; iter++) {
      let s = '';
      const n = Math.floor(r() * 80);
      for (let k = 0; k < n; k++) s += chars[Math.floor(r() * chars.length)];
      checkTiling(s, splitBlocks(s));
    }
  });
  it('handles empty and blank-only input', () => {
    expect(splitBlocks('')).toEqual([]);
    const b = splitBlocks('\n\n  \n');
    checkTiling('\n\n  \n', b);
    expect(b).toHaveLength(1);
  });
  it('ids are deterministic', () => {
    const t = '# A\n\nPara one.\n\nPara two.\n';
    expect(splitBlocks(t).map((b) => b.id)).toEqual(splitBlocks(t).map((b) => b.id));
  });
});

describe('splitBlocks on fixtures', () => {
  const files = readdirSync(FIXTURES).filter((f) => f.endsWith('.qmd'));
  for (const f of files) {
    it(`tiles ${f}`, () => {
      const text = readFileSync(join(FIXTURES, f), 'utf8');
      checkTiling(text, splitBlocks(text));
    });
  }

  it('report-code: chunks with ::: $$ and blank lines stay whole', () => {
    const text = readFileSync(join(FIXTURES, 'report-code.qmd'), 'utf8');
    const blocks = splitBlocks(text);
    const tricky = blockContaining(blocks, 'label: tricky-chars');
    expect(tricky.kind).toBe('code');
    expect(tricky.source).toContain('not_math <- TRUE');
    expect(tricky.source).toContain('y <- 1\n```');
    const longFence = blockContaining(blocks, '````markdown');
    expect(longFence.source).toContain('The outer fence uses four backticks.\n````');
    const tilde = blockContaining(blocks, '~~~python');
    expect(tilde.source).toContain('return x * (1 - k)');
    const tip = blockContaining(blocks, '::::: {.callout-tip}');
    expect(tip.kind).toBe('div');
    expect(tip.source).toContain('Back in the outer callout.\n:::::');
    const grid = blockContaining(blocks, ':::: {#nested-outer .grid}');
    expect(grid.source).toContain('Right half of the grid.');
    const tabset = blockContaining(blocks, '::: {.panel-tabset}');
    expect(tabset.source).toContain('print(model.summary())');
    const comment = blockContaining(blocks, '<!-- Draft note');
    expect(comment.kind).toBe('html');
    expect(comment.source).toContain('TODO: remove this comment');
    const htmlDiv = blockContaining(blocks, '<div class="callout-box"');
    expect(htmlDiv.kind).toBe('html');
    expect(blocks[0].kind).toBe('yaml');
    expect(blockContaining(blocks, '# Overview').kind).toBe('heading');
    expect(blockContaining(blocks, '$ git log --oneline').kind).toBe('code');
  });

  it('report-tables: captions travel with their tables', () => {
    const text = readFileSync(join(FIXTURES, 'report-tables.qmd'), 'utf8');
    const blocks = splitBlocks(text);
    const crops = blockContaining(blocks, '| Crop ');
    expect(crops.kind).toBe('table');
    expect(crops.source).toContain(': Area and yield by crop, 2023-24 {#tbl-crops}');
    const simple = blockContaining(blocks, 'State               Wheat');
    expect(simple.kind).toBe('table');
    expect(simple.source).toContain('Table: Production by state');
    expect(simple.source).not.toContain('@tbl-state-prod is a simple table');
    const multi = blockContaining(blocks, 'Variable          Definition');
    expect(multi.kind).toBe('table');
    expect(multi.source).toContain('Yield        Production divided by area');
    expect(multi.source).toContain('Table: Variable definitions');
    const gridT = blockContaining(blocks, '| Commodity      |');
    expect(gridT.kind).toBe('table');
    expect(gridT.source).toContain(': Marketing years and drivers');
    const deflist = blockContaining(blocks, 'Pool return');
    expect(deflist.source).toContain('A narrowing basis usually signals');
    expect(deflist.source).toContain('Also called ending stocks.');
    const fn = blockContaining(blocks, '[^unit]:');
    expect(fn.kind).toBe('footnote-def');
  });

  it('report-crlf: preserves CRLF bytes and splits normally', () => {
    const text = readFileSync(join(FIXTURES, 'report-crlf.qmd'), 'utf8');
    expect(text).toContain('\r\n');
    const blocks = splitBlocks(text);
    expect(blocks.length).toBeGreaterThan(10);
    expect(blocks[0].kind).toBe('yaml');
    expect(blocks.every((b) => !/[^\r]\n/.test(b.source))).toBe(true);
    expect(blockContaining(blocks, '::: {.callout-note}').kind).toBe('div');
  });

  it('report-hardwrapped: setext headings, loose lists, link defs', () => {
    const text = readFileSync(join(FIXTURES, 'report-hardwrapped.qmd'), 'utf8');
    const blocks = splitBlocks(text);
    expect(blockContaining(blocks, '=====').kind).toBe('heading');
    expect(blockContaining(blocks, '[ito]: https').kind).toBe('link-def');
  });
});

describe('splitBlocks constructs', () => {
  it('splits simple paragraphs and keeps trailing blank lines with the block', () => {
    const t = 'Para one\nline two.\n\n\nPara two.\n';
    const b = splitBlocks(t);
    expect(b.map((x) => x.source)).toEqual(['Para one\nline two.\n\n\n', 'Para two.\n']);
    expect(b.map((x) => x.kind)).toEqual(['paragraph', 'paragraph']);
  });

  it('leading blank lines go with the first block', () => {
    const b = splitBlocks('\n\nHello\n\nWorld');
    expect(b.map((x) => x.source)).toEqual(['\n\nHello\n\n', 'World']);
  });

  it('front matter is one block even with blank lines inside', () => {
    const t = '---\ntitle: "A"\nabstract: |\n  one\n\n  two\n---\n\n# H\n';
    const b = splitBlocks(t);
    expect(b[0].kind).toBe('yaml');
    expect(b[0].source).toBe('---\ntitle: "A"\nabstract: |\n  one\n\n  two\n---\n\n');
    expect(b[1].kind).toBe('heading');
  });

  it('--- not at the very top is not front matter', () => {
    const b = splitBlocks('Text\n\n---\n\nMore\n');
    expect(b.map((x) => x.kind)).toEqual(['paragraph', 'hr', 'paragraph']);
  });

  it('heading splits from a following line', () => {
    const b = splitBlocks('# Title\nSome text\nmore\n\nNext\n');
    expect(heads(b)).toEqual(['# Title', 'Some text', 'Next']);
    expect(b[0].kind).toBe('heading');
  });

  it('fenced code with blank lines and info strings', () => {
    const t = 'Intro\n\n```{python}\n#| echo: false\n\nx = 1\n\n\ny = 2\n```\n\nAfter\n';
    const b = splitBlocks(t);
    expect(heads(b)).toEqual(['Intro', '```{python}', 'After']);
    expect(b[1].kind).toBe('code');
  });

  it('closing fence must be at least as long and of the same char', () => {
    const t = '`````\n```\n\ninner\n~~~~~\n\n`````\n\nAfter\n';
    const b = splitBlocks(t);
    expect(heads(b)).toEqual(['`````', 'After']);
  });

  it('backtick line with backticks in the info string is not a fence', () => {
    const b = splitBlocks('```inline``` code\n\nNext\n');
    expect(b).toHaveLength(2);
  });

  it('unclosed fence does not swallow the document', () => {
    const b = splitBlocks('```\ncode\n\npara\n\nmore\n');
    expect(b.length).toBe(3);
  });

  it('nested fenced divs with chunks containing ::: lines', () => {
    const t = [
      ':::: {.callout-note}',
      '## Note',
      '',
      '::: {.inner}',
      'inner text',
      '',
      '```{r}',
      ':::',
      '',
      '$$',
      '```',
      ':::',
      '',
      'outer again',
      '::::',
      '',
      'After',
      '',
    ].join('\n');
    const b = splitBlocks(t);
    expect(heads(b)).toEqual([':::: {.callout-note}', 'After']);
    expect(b[0].kind).toBe('div');
  });

  it('div closing with longer or shorter fences tracks depth', () => {
    const t = '::: a\n\n::: b\n\nx\n\n:::\n\ny\n\n:::\n\nz\n';
    const b = splitBlocks(t);
    expect(heads(b)).toEqual(['::: a', 'z']);
  });

  it('display math spanning lines, with attributes on the closing line', () => {
    const t = 'See\n\n$$\na = b\n\nc = d\n$$ {#eq-x}\n\nAfter\n';
    const b = splitBlocks(t);
    expect(heads(b)).toEqual(['See', '$$', 'After']);
    expect(b[1].kind).toBe('math');
    expect(b[1].source).toContain('$$ {#eq-x}');
    const one = splitBlocks('$$ x = 1 $$ {#eq-one}\n\nNext\n');
    expect(one.map((x) => x.kind)).toEqual(['math', 'paragraph']);
  });

  it('HTML comments and HTML blocks with blank lines', () => {
    const t = '<!-- a\n\nb -->\n\n<div class="x">\n\n*md*\n\n<div>\ninner\n</div>\n\n</div>\n\nAfter\n';
    const b = splitBlocks(t);
    expect(heads(b)).toEqual(['<!-- a', '<div class="x">', 'After']);
    expect(b.map((x) => x.kind)).toEqual(['html', 'html', 'paragraph']);
  });

  it('loose lists and continuation paragraphs stay one block', () => {
    const t = [
      '- one',
      '',
      '- two',
      '',
      '  continued paragraph',
      '',
      '    ```python',
      '    x = 1',
      '',
      '    y = 2',
      '    ```',
      '',
      '- three',
      '',
      'Paragraph',
      '',
      '1. a',
      '',
      '2. b',
      '',
      '   more b',
      '',
    ].join('\n');
    const b = splitBlocks(t);
    expect(heads(b)).toEqual(['- one', 'Paragraph', '1. a']);
    expect(b.map((x) => x.kind)).toEqual(['list', 'paragraph', 'list']);
  });

  it('block quotes separated by blank lines stay together', () => {
    const b = splitBlocks('> a\n>\n> b\n\n> c\n\nAfter\n');
    expect(heads(b)).toEqual(['> a', 'After']);
    expect(b[0].kind).toBe('blockquote');
  });

  it('pipe table with caption after, and caption before', () => {
    const after = 'Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n: Caption {#tbl-a}\n\nNext\n';
    let b = splitBlocks(after);
    expect(heads(b)).toEqual(['Intro', '| a | b |', 'Next']);
    expect(b[1].kind).toBe('table');
    expect(b[1].source).toContain(': Caption {#tbl-a}');
    const before = 'Intro\n\n: Caption {#tbl-b}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nNext\n';
    b = splitBlocks(before);
    expect(heads(b)).toEqual(['Intro', ': Caption {#tbl-b}', 'Next']);
    expect(b[1].kind).toBe('table');
    const tableColon = 'Intro\n\n| a |\n|---|\n| 1 |\n\nTable: Words\n\nNext\n';
    b = splitBlocks(tableColon);
    expect(heads(b)).toEqual(['Intro', '| a |', 'Next']);
  });

  it('grid table with caption', () => {
    const t = '+---+---+\n| a | b |\n+===+===+\n| 1 | 2 |\n+---+---+\n\n: Grid {#tbl-g}\n\nNext\n';
    const b = splitBlocks(t);
    expect(heads(b)).toEqual(['+---+---+', 'Next']);
    expect(b[0].kind).toBe('table');
  });

  it('footnote definitions with indented continuation', () => {
    const t = 'Text[^1].\n\n[^1]: First para.\n\n    Second para.\n\n        code in note\n\nAfter\n';
    const b = splitBlocks(t);
    expect(heads(b)).toEqual(['Text[^1].', '[^1]: First para.', 'After']);
    expect(b[1].kind).toBe('footnote-def');
  });

  it('CRLF: same structure as LF and bytes preserved', () => {
    const lf = '---\ntitle: x\n---\n\n# H\n\nPara\n\n```{r}\n\nx\n```\n\n- a\n\n- b\n';
    const crlf = lf.replace(/\n/g, '\r\n');
    const a = splitBlocks(lf);
    const c = splitBlocks(crlf);
    checkTiling(crlf, c);
    expect(c.map((x) => x.kind)).toEqual(a.map((x) => x.kind));
    expect(c.map((x) => x.source.replace(/\r\n/g, '\n'))).toEqual(a.map((x) => x.source));
  });

  it('classifies kinds', () => {
    const t = [
      '# H',
      '',
      'Para',
      '',
      '- l',
      '',
      '> q',
      '',
      '```',
      'c',
      '```',
      '',
      '::: {.d}',
      'x',
      ':::',
      '',
      '$$',
      'm',
      '$$',
      '',
      '| a |',
      '|---|',
      '',
      '<!-- c -->',
      '',
      '[^n]: note',
      '',
      '[l]: http://x',
      '',
      '***',
      '',
    ].join('\n');
    expect(splitBlocks(t).map((b) => b.kind)).toEqual([
      'heading', 'paragraph', 'list', 'blockquote', 'code', 'div', 'math', 'table', 'html',
      'footnote-def', 'link-def', 'hr',
    ]);
  });
});
