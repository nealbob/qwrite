import fs from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { DocService, patchYamlText, RAW_YAML, splitRawYaml, yamlKeyText } from '../src/doc.js';
import { makeRepo, rmDir } from './helpers.js';

const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

const INNER = 'title: T   # keep\nformat:\n  html:  # fmt\n    toc: true   # inner\nauthor: Me\n';

describe('raw YAML front matter values', () => {
  it('formats a key with its snippet kept verbatim', () => {
    expect(yamlKeyText('k', 'html:  # c\n  toc: true')).toBe('k:\n  html:  # c\n    toc: true\n');
    expect(yamlKeyText('k', '- a # one\n- b')).toBe('k:\n  - a # one\n  - b\n');
    expect(yamlKeyText('k', '[a, b]  # flow')).toBe('k: [a, b]  # flow\n');
    expect(yamlKeyText('k', '|\nline 1\nline 2')).toBe('k: |\n  line 1\n  line 2\n');
    expect(yamlKeyText('k', '')).toBe('k:\n');
  });

  it('rejects snippets that do not parse or hold a fence line', () => {
    expect(() => yamlKeyText('k', 'a: [1')).toThrow(/not valid YAML/);
    expect(() => yamlKeyText('k', 'a: 1\n---\nb: 2')).toThrow(/---/);
  });

  it('splices a snippet into an existing key, leaving other keys byte-for-byte', () => {
    const out = patchYamlText(INNER, {}, [], { format: 'pdf:  # new\n  toc: false\nhtml: default' });
    expect(out).toBe('title: T   # keep\nformat:\n  pdf:  # new\n    toc: false\n  html: default\nauthor: Me\n');
  });

  it('replaces a same-line comment of a scalar value along with it, and appends new keys', () => {
    const out = patchYamlText(INNER, {}, [], { title: '|\nTwo\nlines', extra: '- x\n- y # why' });
    expect(out).toBe('title: |\n  Two\n  lines\nformat:\n  html:  # fmt\n    toc: true   # inner\nauthor: Me\nextra:\n  - x\n  - y # why\n');
  });

  it('works with plain set and unset in the same patch', () => {
    const out = patchYamlText(INNER, { title: 'New' }, ['author'], { format: 'docx' });
    expect(out).toBe('title: New   # keep\nformat: docx\n');
  });

  it('splits RAW_YAML markers out of set', () => {
    const r = splitRawYaml({ a: 1, b: { [RAW_YAML]: 'x: 1' }, c: { [RAW_YAML]: 'y', other: 1 } }, { d: 'z' });
    expect(r.set).toEqual({ a: 1, c: { [RAW_YAML]: 'y', other: 1 } });
    expect(r.raw).toEqual({ b: 'x: 1', d: 'z' });
  });

  it('patches the file through the service, keeping comments in the snippet', async () => {
    const r = await makeRepo({ doc: `---\n${INNER}---\n\nText.\n` });
    dirs.push(r.dir);
    const svc = await DocService.open(r.docPath, { watch: false });
    open.push(svc);
    const doc = await svc.load();
    const res = await svc.patchFrontMatter({
      baseVersion: doc.version,
      set: { params: { [RAW_YAML]: 'n: 3 # three\nlist: [1, 2]' } },
    });
    expect(await fs.readFile(r.docPath, 'utf8')).toBe(`---\n${INNER}params:\n  n: 3 # three\n  list: [1, 2]\n---\n\nText.\n`);
    expect(res.doc.meta.params).toEqual({ n: 3, list: [1, 2] });
    await expect(svc.patchFrontMatter({ raw: { params: 'n: [' } })).rejects.toThrow(/not valid YAML/);
  });

  it('creates front matter from a raw value', async () => {
    const r = await makeRepo({ doc: 'Just text.\n' });
    dirs.push(r.dir);
    const svc = await DocService.open(r.docPath, { watch: false });
    open.push(svc);
    await svc.patchFrontMatter({ raw: { format: 'html:\n  toc: true # c' } });
    expect(await fs.readFile(r.docPath, 'utf8')).toBe('---\nformat:\n  html:\n    toc: true # c\n---\n\nJust text.\n');
  });
});
