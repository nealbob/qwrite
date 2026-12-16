import { describe, expect, it } from 'vitest';
import type { DocBlock, PandocInline } from '@qwrite/core/types';
import { blockToPM, pmToBlocks } from './blocks';
import { buildBookkeeping, docToAst, fromPM, toPM } from './doc';
import { editableMetaValue, lookupMeta, matchShortcode, metaKeyOf, metaKeys, parseShortcode, setMetaField } from './shortcode';
import { normalize, pandoc, schema } from './testutil';

/** Pandoc may split `Str` differently once an atom sits between two of them: compare with adjacent Str merged. */
function mergeStr<T>(x: T): T {
  if (Array.isArray(x)) {
    const out: unknown[] = [];
    for (const v of x.map(mergeStr)) {
      const last = out[out.length - 1] as { t?: string; c?: string } | undefined;
      if (last && last.t === 'Str' && (v as { t?: string }).t === 'Str') out[out.length - 1] = { t: 'Str', c: last.c! + (v as { c: string }).c };
      else out.push(v);
    }
    return out as T;
  }
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, mergeStr(v)])) as T;
  return x;
}

const SAMPLE = `Title: {{< meta title >}} by {{< meta author.name >}}, on {{< meta date >}}.

{{< pagebreak >}}

{{< include _chapter.qmd >}}

Glued(see {{< meta title >}}) and **bold {{< var version >}}** and {{< meta "my key" >}}x{{< meta b >}}.

Escaped {{{< meta title >}}} stays text, and \`{{< meta code >}}\` stays code.
`;

describe('shortcode matching', () => {
  it('finds a shortcode in Str runs with trailing punctuation', () => {
    const inl: PandocInline[] = pandoc('see {{< meta author.name >}}, ok\n')[0].c;
    const i = inl.findIndex((x) => x.t === 'Str' && x.c === '{{<');
    const m = matchShortcode(inl, i)!;
    expect(m.text).toBe('{{< meta author.name >}}');
    expect(m.suffix).toBe(',');
    expect(m.prefix).toBe('');
    expect(m.consumed).toBe(7);
  });

  it('parses names, arguments and quoted keys', () => {
    expect(parseShortcode('{{< meta title >}}')).toEqual({ name: 'meta', args: ['title'] });
    expect(parseShortcode('{{< meta "my key" >}}')).toEqual({ name: 'meta', args: ['my key'] });
    expect(parseShortcode('{{< pagebreak >}}')).toEqual({ name: 'pagebreak', args: [] });
    expect(metaKeyOf('{{< meta a.b >}}')).toBe('a.b');
    expect(metaKeyOf('{{< var a >}}')).toBeNull();
  });
});

describe('metadata lookup', () => {
  const meta = {
    title: 'My title',
    n: 3,
    author: [{ name: 'Ada' }, { name: { given: 'Alan', family: 'Turing' } }],
    nested: { a: { b: 'deep' }, flag: true },
    tags: ['x', 'y'],
    empty: '',
  };
  it('resolves dotted keys, lists and missing values', () => {
    expect(lookupMeta(meta, 'title')).toBe('My title');
    expect(lookupMeta(meta, 'n')).toBe('3');
    expect(lookupMeta(meta, 'author.name')).toBe('Ada, Alan Turing');
    expect(lookupMeta(meta, 'author.2.name')).toBe('Alan Turing');
    expect(lookupMeta(meta, 'nested.a.b')).toBe('deep');
    expect(lookupMeta(meta, 'tags')).toBe('x, y');
    expect(lookupMeta(meta, 'nope')).toBeNull();
    expect(lookupMeta(meta, 'empty')).toBeNull();
    expect(lookupMeta(undefined, 'title')).toBeNull();
  });
  it('lists keys for the Insert menu', () => {
    const keys = metaKeys({ ...meta, format: { html: { toc: true } } });
    expect(keys).toContain('title');
    expect(keys).toContain('author.name');
    expect(keys).toContain('nested.flag');
    expect(keys).not.toContain('format');
    expect(keys).not.toContain('empty');
  });
});

describe('shortcode round trip', () => {
  const blocks = pandoc(SAMPLE);

  it('turns shortcodes into chips (and standalone pagebreak into a pageBreak block) and leaves escapes and code alone', () => {
    const texts: string[] = [];
    const walk = (n: any) => {
      if (n?.type === 'shortcode') texts.push(n.attrs.text);
      if (n?.type === 'pageBreak') texts.push('{{< pagebreak >}}');
      for (const c of n?.content ?? []) walk(c);
    };
    blocks.forEach((b) => walk(blockToPM(b, schema).toJSON()));
    expect(texts).toEqual([
      '{{< meta title >}}',
      '{{< meta author.name >}}',
      '{{< meta date >}}',
      '{{< pagebreak >}}',
      '{{< include _chapter.qmd >}}',
      '{{< meta title >}}',
      '{{< var version >}}',
      '{{< meta "my key" >}}',
      '{{< meta b >}}',
    ]);
  });

  it('converts back to the same Pandoc AST', () => {
    for (const b of blocks) {
      const n = blockToPM(b, schema);
      n.check();
      expect(mergeStr(normalize(pmToBlocks(n)))).toEqual([mergeStr(normalize(b))]);
    }
  });

  it('is exact when no text is glued to the shortcode', () => {
    const [b] = pandoc('A {{< meta title >}} B {{< pagebreak >}}\n');
    expect(normalize(pmToBlocks(blockToPM(b, schema)))).toEqual([normalize(b)]);
  });

  it('an untouched block is saved as keep', () => {
    const docBlocks: DocBlock[] = blocks.map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
    const doc = toPM(docBlocks, schema);
    doc.check();
    const bk = buildBookkeeping(doc, docBlocks);
    expect(fromPM(doc, bk)).toEqual(docBlocks.map((b) => ({ keep: b.id })));
    // also after the editor's JSON round trip
    const doc2 = schema.nodeFromJSON(doc.toJSON());
    expect(fromPM(doc2, bk)).toEqual(docBlocks.map((b) => ({ keep: b.id })));
    expect(docToAst(doc2).length).toBe(blocks.length);
  });

  it('an inserted page break paragraph is a single raw markdown paragraph', () => {
    const para = schema.nodes.paragraph.create(null, schema.nodes.shortcode.create({ text: '{{< pagebreak >}}', orig: null }));
    para.check();
    expect(pmToBlocks(para)).toEqual([{ t: 'Para', c: [{ t: 'RawInline', c: ['markdown', '{{< pagebreak >}}'] }] }]);
  });

  it('a newly inserted chip is written as raw markdown, byte for byte', () => {
    const para = schema.nodes.paragraph.create(null, [schema.text('Hi '), schema.nodes.shortcode.create({ text: '{{< meta title >}}', orig: null })]);
    expect(pmToBlocks(para)).toEqual([{ t: 'Para', c: [{ t: 'Str', c: 'Hi' }, { t: 'Space' }, { t: 'RawInline', c: ['markdown', '{{< meta title >}}'] }] }]);
  });
});

describe('editing a field in place', () => {
  const meta = {
    title: 'T',
    year: 2026,
    author: [{ name: 'Ada', affiliations: [{ name: 'Uni A' }] }, { name: 'Ben' }],
    keywords: ['a', 'b'],
  };

  it('gives the text of a field, also through lists (1-based), or null when it is not text', () => {
    expect(editableMetaValue(meta, 'title')).toBe('T');
    expect(editableMetaValue(meta, 'year')).toBe('2026');
    expect(editableMetaValue(meta, 'subtitle')).toBe('');
    expect(editableMetaValue(meta, 'author.1.name')).toBe('Ada');
    expect(editableMetaValue(meta, 'author.1.affiliations.1.name')).toBe('Uni A');
    expect(editableMetaValue(meta, 'author.2.email')).toBe('');
    expect(editableMetaValue(meta, 'author')).toBeNull();
    expect(editableMetaValue(meta, 'keywords')).toBeNull();
    expect(editableMetaValue(meta, 'author.3.name')).toBeNull();
    expect(editableMetaValue(meta, 'author.x')).toBeNull();
  });

  it('sets a field by rewriting its top-level key, leaving the rest as it was', () => {
    expect(setMetaField(meta, 'title', 'New')).toEqual({ top: 'title', value: 'New' });
    expect(setMetaField(meta, 'title', null)).toEqual({ top: 'title', value: null });
    const r = setMetaField(meta, 'author.2.name', 'Ben Sample')!;
    expect(r.top).toBe('author');
    expect(r.value).toEqual([{ name: 'Ada', affiliations: [{ name: 'Uni A' }] }, { name: 'Ben Sample' }]);
    expect(meta.author[1].name).toBe('Ben');
    expect((setMetaField(meta, 'author.1.affiliations.1.name', 'Uni B')!.value as any)[0].affiliations[0].name).toBe('Uni B');
    expect((setMetaField(meta, 'author.2.email', 'b@x.org')!.value as any)[1].email).toBe('b@x.org');
    expect(setMetaField(meta, 'author.5.name', 'X')).toBeNull();
    expect(setMetaField(meta, 'subtitle.x', 'X')).toBeNull();
  });
});
