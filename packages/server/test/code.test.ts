import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { analyzeCode, checkInterpreter, pinKernel, resolveInterpreter } from '../src/code.js';
import { scanChunks } from '../src/chunks.js';
import { DocService } from '../src/doc.js';
import { codeNote, ExportService } from '../src/export.js';
import { ReviewService } from '../src/review.js';
import { DEFAULT_CODE_SETTINGS } from '../src/settings.js';
import { makeRepo, rmDir } from './helpers.js';

const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function setup(doc: string) {
  const r = await makeRepo({ doc, bib: null });
  dirs.push(r.dir);
  const svc = await DocService.open(r.docPath, { watch: false });
  open.push(svc);
  return { ...r, svc, exp: new ExportService(svc, new ReviewService(svc)) };
}

const S = DEFAULT_CODE_SETTINGS;
const info = (text: string, meta: Record<string, unknown> = {}, settings = S) => analyzeCode(text, meta, settings);

/** A Python on the PATH with what Quarto's Jupyter engine needs. */
const HAS_JUPYTER = spawnSync('python', ['-c', 'import jupyter_client, nbclient, nbformat, yaml, ipykernel'], { encoding: 'utf8' }).status === 0;

describe('scanChunks', () => {
  it('lists {lang} fences and blanks fenced code out of the prose', () => {
    const t = 'A `r 1` here.\n\n```{python}\nx = `r 2`\n```\n\n~~~{r, echo=FALSE}\ny\n~~~\n\n```python\nz\n```\n\n```{.python}\nw\n```\n';
    const r = scanChunks(t);
    expect(r.languages).toEqual(['python', 'r']);
    expect(r.prose).toContain('A `r 1` here.');
    expect(r.prose).not.toContain('`r 2`');
    expect(r.prose.split('\n').length).toBe(t.split('\n').length);
  });
});

describe('analyzeCode', () => {
  it('finds no code in prose, plain fences and non-executed chunks', () => {
    const i = info('Text.\n\n```python\nx\n```\n\n```{ojs}\nx\n```\n\n```{mermaid}\ngraph\n```\n\n```{=html}\n<b>\n```\n');
    expect(i).toMatchObject({ engine: null, chunks: 0, inline: 0, languages: [], interpreter: null, disabledByDocument: null });
  });

  it('Python chunks and inline expressions run with Jupyter on the Python setting', () => {
    const i = info('Mean is `{python} m`.\n\n```{python}\nm = 1\n```\n\n```{python}\n#| echo: false\nprint(m)\n```\n');
    expect(i).toMatchObject({ engine: 'jupyter', chunks: 2, inline: 1, languages: ['python'], interpreter: 'python' });
  });

  it('any R makes it knitr (other chunks run through knitr too)', () => {
    const i = info('```{python}\nx\n```\n\nN is `r nrow(d)`.\n\n```{bash}\nls\n```\n');
    expect(i).toMatchObject({ engine: 'knitr', languages: ['python', 'bash', 'r'], interpreter: 'r', inline: 1 });
  });

  it('follows engine: and jupyter: in the front matter', () => {
    expect(info('```{r}\nx\n```\n', { engine: 'jupyter' }).engine).toBe('jupyter');
    expect(info('```{r}\nx\n```\n', { jupyter: 'ir' }).engine).toBe('jupyter');
    expect(info('```{julia}\nx\n```\n', { engine: 'julia' })).toMatchObject({ engine: 'julia', interpreter: null });
  });

  it('notes when the document turns running code off', () => {
    const code = '```{python}\nx\n```\n';
    expect(info(code, { engine: 'markdown' }).disabledByDocument).toBe('engine: markdown');
    expect(info(code, { execute: { eval: false } }).disabledByDocument).toBe('execute: eval: false');
    expect(info(code, { execute: { enabled: false } }).disabledByDocument).toBe('execute: enabled: false');
    expect(info(code, { execute: { echo: false } }).disabledByDocument).toBeNull();
  });

  it('does not count inline code that is not an expression', () => {
    expect(info('Use `df["x"].mean()` and `r` and ``{python} x``.\n').inline).toBe(0);
  });
});

describe('pinKernel', () => {
  const doc = '---\ntitle: x\n---\n\n```{python}\nx\n```\n';
  const withPy = { ...S, python: 'C:\\envs\\paper\\python.exe' };
  it('names the python3 kernel only with a chosen Python and no kernel of the document', () => {
    const r = pinKernel(doc, { title: 'x' }, info(doc, {}, withPy));
    expect(YAML.parse(r.source.split('---\n')[1])).toEqual({ title: 'x', jupyter: 'python3' });
    expect(r.note).toContain('jupyter: python3');
    expect(pinKernel(doc, {}, info(doc)).source).toBe(doc);
    expect(pinKernel(doc, { jupyter: 'paper' }, info(doc, { jupyter: 'paper' }, withPy)).source).toBe(doc);
    const r2 = '```{r}\nx\n```\n';
    expect(pinKernel(r2, {}, info(r2, {}, withPy)).source).toBe(r2);
  });
});

describe('code settings', () => {
  it('are kept in the local file, never in the committed settings.json, beside the author colours', async () => {
    const { svc, dir } = await setup('---\ntitle: x\n---\n\nText.\n');
    await svc.settings.ensureColors(['Claude']);
    const py = path.join(dir, process.platform === 'win32' ? 'python.exe' : 'python3');
    await fs.writeFile(py, '');
    const s = await svc.settings.patchCode({ python: `"${py}"`, agentRunsCode: true });
    expect(s).toEqual({ python: py, r: null, exportRunsCode: false, agentRunsCode: true });
    await svc.settings.ensureColors(['Claude', 'Cursor']);
    expect(await svc.settings.getCode()).toEqual(s);
    expect((await svc.settings.get()).authorColors).toEqual({ Claude: 0, Cursor: 1 });
    const shared = await fs.readFile(path.join(dir, '.qwrite', 'settings.json'), 'utf8').catch(() => '');
    expect(shared).not.toMatch(/python|agentRunsCode/);
    expect(await svc.settings.patchCode({ python: '' })).toMatchObject({ python: null });
  });

  it('reject relative, missing, non-interpreter and malformed paths and unknown keys', async () => {
    const { svc } = await setup('x\n');
    await expect(svc.settings.patchCode({ python: 'python' })).rejects.toThrow(/full path/);
    await expect(svc.settings.patchCode({ r: path.join(process.cwd(), 'no-such-R') })).rejects.toThrow(/not found/);
    await expect(svc.settings.patchCode({ python: process.execPath })).rejects.toThrow(/python executable/i);
    await expect(svc.settings.patchCode({ r: process.execPath })).rejects.toThrow(/Rscript/i);
    await expect(svc.settings.patchCode({ exportRunsCode: 'yes' as never })).rejects.toThrow(/true or false/);
    await expect(svc.settings.patchCode({ julia: '/x' } as never)).rejects.toThrow(/unknown/);
  });
});

describe('interpreters', () => {
  it('resolve an environment folder to the executable in it', async () => {
    const { dir } = await setup('x\n');
    const env = path.join(dir, 'venv');
    const sub = process.platform === 'win32' ? 'Scripts' : 'bin';
    const exe = process.platform === 'win32' ? 'python.exe' : 'python3';
    await fs.mkdir(path.join(env, sub), { recursive: true });
    await fs.writeFile(path.join(env, sub, exe), '');
    expect(await resolveInterpreter('python', env)).toBe(path.join(env, sub, exe));
    expect(await resolveInterpreter('python', path.join(env, sub, exe))).toBe(path.join(env, sub, exe));
    expect(await resolveInterpreter('r', env)).toBeNull();
  });

  it.skipIf(!HAS_JUPYTER)('check reports the version and that Quarto can use it', async () => {
    const r = await checkInterpreter('python', null);
    expect(r.ok, r.message).toBe(true);
    expect(r.version).toMatch(/^Python 3\./);
    expect(r.executable).toMatch(/python/i);
  }, 60_000);

  it('check reports a folder without an interpreter', async () => {
    const { dir } = await setup('x\n');
    const r = await checkInterpreter('python', dir);
    expect(r).toMatchObject({ ok: false, executable: null });
  });
});

describe('export and render check', () => {
  const DOC = '---\ntitle: x\n---\n\nText.\n\n```{python}\nopen("RAN.txt", "w").write("x")\nprint("printed", 6 * 7)\n```\n';
  const ran = async (dir: string) => fs.access(path.join(dir, 'RAN.txt')).then(() => true, () => false);

  it('does not run code on export by default until the user trusts the document', async () => {
    const { exp, dir } = await setup(DOC);
    const r = await exp.export({ format: 'html' });
    expect(r.ok, r.log).toBe(true);
    expect(await ran(dir)).toBe(false);
    expect(r.log).toContain('code was not run');
    const html = await fs.readFile(r.outputPath!, 'utf8');
    expect(html).toContain('RAN.txt');
    expect(html).not.toContain('printed 42');
  }, 120_000);

  it('the render check does not run code unless agents are allowed to', async () => {
    const { exp, dir } = await setup(DOC);
    const r = await exp.checkRender();
    expect(await ran(dir)).toBe(false);
    expect(r.code).toContain('not run');
  }, 120_000);

  it.skipIf(!HAS_JUPYTER)('runs code on export once trusted, with the output in the file', async () => {
    const { exp, dir, svc } = await setup(DOC);
    await svc.settings.patchCode({ exportRunsCode: true });
    const r = await exp.export({ format: 'html' });
    expect(r.ok, r.log).toBe(true);
    expect(await ran(dir)).toBe(true);
    expect(await fs.readFile(r.outputPath!, 'utf8')).toContain('printed 42');
    expect(r.log).toContain("ran the document's Python code");
  }, 180_000);

  it.skipIf(!HAS_JUPYTER)('runs the chosen Python, and the render check runs code when agents are allowed', async () => {
    const exe = spawnSync('python', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim();
    const { exp, dir, svc } = await setup(DOC.replace('print("printed", 6 * 7)', 'import sys; print("EXE", sys.executable)'));
    await svc.settings.patchCode({ python: exe, exportRunsCode: true, agentRunsCode: true });
    const r = await exp.export({ format: 'html' });
    expect(r.ok, r.log).toBe(true);
    expect(await fs.readFile(r.outputPath!, 'utf8')).toContain(`EXE ${exe}`.replace(/\\/g, '\\'));
    expect(r.log).toContain('jupyter: python3');
    await fs.rm(path.join(dir, 'RAN.txt'));
    const c = await exp.checkRender();
    expect(c.ok, c.log).toBe(true);
    expect(await ran(dir)).toBe(true);
  }, 300_000);

  it('codeNote is silent for documents without code', () => {
    expect(codeNote(info('Text.\n'), true)).toBeNull();
    expect(codeNote(info('```{python}\nx\n```\n', { engine: 'markdown' }), false)).toBeNull();
  });
});
