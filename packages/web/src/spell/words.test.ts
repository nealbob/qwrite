import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import nspell from 'nspell';
import { rankSuggestions, words } from './words';

const ws = (t: string) => words(t).map((w) => w.word);

describe('spelling words', () => {
  it('finds prose words with offsets', () => {
    const t = 'The colour’s fine, isn’t it?';
    expect(words(t).map((w) => t.slice(w.from, w.to))).toEqual(['The', 'colour’s', 'fine', 'isn’t', 'it']);
    expect(ws(t)).toContain("colour's");
  });

  it('skips acronyms, names, paths, numbers and markup words', () => {
    expect(ws('NASA and QWrite use iPhone x2 3rd report.qmd example.com e.g. \\textbf &amp; @smith #tag a_b')).toEqual(['and', 'use']);
  });

  it('splits hyphenated words', () => {
    expect(ws('well-known')).toEqual(['well', 'known']);
  });

  it('ranks closest suggestions first, in the word’s case', () => {
    expect(rankSuggestions('teh', ['ten', 'eh', 'the', 'tech'])[0]).toBe('the');
    expect(rankSuggestions('Teh', ['ten', 'the'])).toEqual(['The', 'Ten']);
  });
});

describe('en-AU dictionary', () => {
  const dir = dirname(createRequire(import.meta.url).resolve('dictionary-en-au'));
  const s = nspell(fs.readFileSync(`${dir}/index.aff`, 'utf8'), fs.readFileSync(`${dir}/index.dic`, 'utf8'));
  it('knows Australian spelling and flags errors', () => {
    for (const w of ['colour', 'organise', 'centre', "don't", 'The']) expect(s.correct(w), w).toBe(true);
    for (const w of ['recieve', 'wrdz', 'teh']) expect(s.correct(w), w).toBe(false);
  });
});
