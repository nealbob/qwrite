import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COVER_FILTER } from '../src/cover.js';
import { REFS_FILTER, REFS_LUA, usesReferenceList } from '../src/refsList.js';

const hasQuarto = spawnSync('quarto', ['--version'], { encoding: 'utf8' }).status === 0;
const PLACED = '::: {#refs}\n:::\n\n# Appendix\n\nMore.\n';

describe('reference list in exports', () => {
  it('is for documents with a bibliography, not decks', () => {
    expect(usesReferenceList('', { bibliography: 'r.bib' }, 'docx')).toBe(true);
    expect(usesReferenceList('::: {#refs}\n:::\n', {}, 'typst')).toBe(true);
    expect(usesReferenceList('Text.', {}, 'html')).toBe(false);
    expect(usesReferenceList('', { bibliography: 'r.bib' }, 'talk-revealjs')).toBe(false);
  });

  it('the template filter holds the same function', () => {
    expect(COVER_FILTER).toContain(REFS_LUA);
  });

  describe.skipIf(!hasQuarto)('filter', () => {
    let dir = '';
    beforeAll(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-refs-'));
      await fs.writeFile(path.join(dir, 'f.lua'), REFS_FILTER, 'utf8');
      await fs.writeFile(path.join(dir, 'r.bib'), '@book{doe2021, title={Other}, author={Doe, John}, publisher={P}, year={2021}}\n', 'utf8');
    });
    afterAll(() => fs.rm(dir, { recursive: true, force: true }));

    const run = (to: string, body: string, meta = '') => {
      const citeproc = to === 'typst' ? [] : ['--citeproc'];
      const r = spawnSync('quarto', ['pandoc', '-f', 'markdown', '-t', to, '--lua-filter', 'f.lua', ...citeproc], {
        cwd: dir,
        encoding: 'utf8',
        input: `---\nbibliography: r.bib\n${meta}---\n\n# Intro\n\nText [@doe2021].\n\n${body}`,
      });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    };
    const order = (s: string, ...parts: string[]) => {
      const at = parts.map((p) => s.indexOf(p));
      expect(at.every((x) => x >= 0), `${parts.join(' / ')} in\n${s}`).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    };

    it('prints the list with its heading where the div is, in PDF as in HTML', () => {
      const typ = run('typst', PLACED);
      order(typ, 'References', '#bibliography(("r.bib",), title: none)', 'Appendix');
      expect(typ.split('#bibliography').length).toBe(2);
      order(run('html', PLACED), '>References</h1>', 'Doe, John', '>Appendix</h1>');
    });

    it('takes the heading from reference-section-title; none when it is empty', () => {
      for (const to of ['typst', 'html']) {
        const s = run(to, PLACED, 'reference-section-title: Sources cited\n');
        order(s, 'Sources cited', 'Appendix');
        expect(s).not.toContain('References');
        expect(run(to, PLACED, 'reference-section-title: ""\n')).not.toContain('id="bibliography"');
      }
    });

    it('keeps a heading the writer put before the list, with no second one', () => {
      for (const to of ['typst', 'html']) {
        expect(run(to, `# Works\n\n${PLACED}`)).not.toContain('References');
        expect(run(to, '# Works\n')).not.toContain('References');
      }
      // qwrite-typst.lua puts a label after an unnumbered heading.
      expect(run('typst', `# Works {.unnumbered}\n\n\`\`\`{=typst}\n#metadata(none) <works>\n\`\`\`\n\n${PLACED}`)).not.toContain('References');
    });

    it('puts a list that is not placed at the end, with the heading', () => {
      order(run('typst', 'More.\n'), 'More.', 'References', '#bibliography');
      order(run('html', 'More.\n'), 'More.', '>References</h1>', 'Doe, John');
    });

    it('prints no heading when nothing is cited', () => {
      const r = spawnSync('quarto', ['pandoc', '-f', 'markdown', '-t', 'html', '--lua-filter', 'f.lua'], { cwd: dir, encoding: 'utf8', input: `---\nbibliography: r.bib\n---\n\nText.\n\n${PLACED}` });
      expect(r.stdout).not.toContain('References');
    });
  });
});
