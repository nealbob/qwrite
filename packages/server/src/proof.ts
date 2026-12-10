/**
 * The proof pane (docs/TEMPLATES_PLAN.md, phase 5): the real output, read-only, beside the editor. The page
 * view is a close approximation that is fast to edit in; the proof is exact because it is the export.
 *
 * - PDF: QWrite's own PDF export (Typst), as File > Export renders it.
 * - Word: the Word export, converted to PDF by Microsoft Word itself when it is installed (Windows; exact:
 *   it is what anyone opening the file in Word sees), else by LibreOffice (close, not identical). The
 *   conversion fills in the table of contents (Word) so the proof shows real page numbers.
 * - HTML: the HTML export.
 *
 * Renders go to a cache folder outside the document's folder, so they never replace the user's own exports,
 * and run one at a time with the exports (ExportService's lock). The client refreshes on demand and after
 * edits settle (web/src/proof/).
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DocService } from './doc.js';
import { isDeckMeta, type ExportService } from './export.js';
import { HttpError, Mutex, run } from './util.js';
import { findPptxConverter, powerPointToPdf } from './deckPdf.js';

export type ProofFormat = 'pdf' | 'docx' | 'html' | 'pptx';

export interface ProofResult {
  ok: boolean;
  format: ProofFormat;
  /** The file to show (`GET /api/proof/file?name=`): a PDF, or the HTML page. */
  name?: string;
  /** What made it: "typst", "word", "libreoffice", "html". */
  engine?: string;
  /** What the pane says about it ("Word proof (Microsoft Word)"). */
  label?: string;
  log: string;
  error?: string;
  /** Milliseconds the render (and conversion) took. */
  ms: number;
}

export interface DocxConverter {
  kind: 'word' | 'libreoffice';
  /** The program: powershell for Word (automation), soffice for LibreOffice. */
  program: string;
}

let converterCache: Promise<DocxConverter | null> | null = null;

/** LibreOffice's soffice: on PATH or in its usual folders. */
function sofficeCandidates(): string[] {
  const out = ['soffice'];
  if (process.platform === 'win32') {
    for (const pf of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'])
      if (pf) out.unshift(path.join(pf, 'LibreOffice', 'program', 'soffice.exe'));
  } else if (process.platform === 'darwin') out.unshift('/Applications/LibreOffice.app/Contents/MacOS/soffice');
  else out.push('libreoffice');
  return [...new Set(out)];
}

/** How a Word proof is made here: Word (Windows, registered for automation), else LibreOffice, else none. Cached. */
export function findDocxConverter(fresh = false): Promise<DocxConverter | null> {
  if (fresh) {
    converterCache = null;
    sofficeCache = null;
  }
  converterCache ??= (async () => {
    if (process.env.QWRITE_DOCX_CONVERTER !== 'libreoffice' && process.platform === 'win32') {
      const r = await run('reg', ['query', 'HKCR\\Word.Application\\CurVer'], { timeoutMs: 10_000 }).catch(() => null);
      if (r && r.code === 0) return { kind: 'word', program: 'powershell' };
    }
    const lo = await findSoffice();
    return lo ? { kind: 'libreoffice', program: lo } : null;
  })();
  return converterCache;
}

let sofficeCache: Promise<string | null> | null = null;

/** LibreOffice's soffice, when it runs here. Cached. */
function findSoffice(): Promise<string | null> {
  sofficeCache ??= (async () => {
    for (const c of sofficeCandidates()) {
      if (path.isAbsolute(c) && !fsSync.existsSync(c)) continue;
      const r = await run(c, ['--version'], { timeoutMs: 30_000 }).catch(() => null);
      if (r && r.code === 0) return c;
    }
    return null;
  })();
  return sofficeCache;
}

/**
 * Word automation: open the file read-only in an invisible Word, update the table of contents and other
 * fields, save as PDF. A Word the user already has open is reused and left as it was (not hidden, not
 * quit); only the proof's document is closed.
 */
export const WORD_TO_PDF_PS1 = String.raw`param([string]$In, [string]$Out)
$ErrorActionPreference = 'Stop'
# The Word processes before: one that appears with New-Object is ours to hide and quit; if Word hands
# over an instance the user has open, it is left as it was.
$before = @(Get-Process WINWORD -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$word = $null; $doc = $null; $alerts = $null; $ours = $false
try {
  $word = New-Object -ComObject Word.Application
  $ours = @(Get-Process WINWORD -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id }).Count -gt 0
  $running = -not $ours
  $alerts = $word.DisplayAlerts
  if ($ours) { $word.Visible = $false }
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open($In, $false, $true, $false)
  foreach ($toc in $doc.TablesOfContents) { $null = $toc.Update() }
  $null = $doc.Fields.Update()
  $doc.ExportAsFixedFormat($Out, 17)
} finally {
  # Close and Quit take by-reference arguments that PowerShell cannot pass plainly: [ref] does.
  if ($doc) { $doc.Close([ref]0) }
  if ($word) {
    if ($running) { if ($alerts -ne $null) { $word.DisplayAlerts = $alerts } } else { $word.Quit([ref]0) }
  }
}
`;

async function wordToPdf(docx: string, pdf: string, work: string): Promise<string> {
  const script = path.join(work, 'qwrite-word-to-pdf.ps1');
  await fs.writeFile(script, WORD_TO_PDF_PS1, 'utf8');
  const r = await run('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, docx, pdf], { timeoutMs: 180_000 });
  const log = `${r.stdout.toString('utf8')}\n${r.stderr}`.trim();
  if (r.code !== 0 || !fsSync.existsSync(pdf)) throw new Error(`Word could not make the PDF${log ? `: ${log.split('\n').slice(0, 6).join(' ')}` : ''}`);
  return log;
}

async function libreOfficeToPdf(program: string, /** a .docx or .pptx */ docx: string, outDir: string, work: string): Promise<string> {
  // A profile of its own, so a LibreOffice the user has open does not take the job (or block it).
  const profile = pathToFileURL(path.join(work, 'lo-profile')).href;
  const r = await run(program, [`-env:UserInstallation=${profile}`, '--headless', '--convert-to', 'pdf', '--outdir', outDir, docx], { timeoutMs: 180_000 });
  const log = `${r.stdout.toString('utf8')}\n${r.stderr}`.trim();
  const pdf = path.join(outDir, `${path.basename(docx, path.extname(docx))}.pdf`);
  if (r.code !== 0 || !fsSync.existsSync(pdf)) throw new Error(`LibreOffice could not make the PDF${log ? `: ${log.split('\n').slice(0, 6).join(' ')}` : ''}`);
  return log;
}

const LABEL: Record<string, string> = {
  typst: 'PDF proof (Typst, as exported)',
  word: 'Word proof (Microsoft Word)',
  libreoffice: 'Word proof (LibreOffice: may differ slightly from Word)',
  html: 'HTML proof (as exported)',
  slides: 'Slides (Reveal.js, as exported)',
  'slides-pdf': 'PDF proof (the slides, printed)',
  powerpoint: 'PowerPoint proof (Microsoft PowerPoint)',
  'libreoffice-pptx': 'PowerPoint proof (LibreOffice: may differ slightly from PowerPoint)',
};

/**
 * Quarto's "Other Formats" links, which in a proof point back at the HTML page itself: made into "pdf" and
 * "docx" links that export the document (GET /api/proof/export).
 */
export function formatLinks(html: string): string {
  return html.replace(/(<div class="quarto-alternate-formats">[\s\S]*?<ul>)([\s\S]*?)(<\/ul>)/g, (_m, head: string, items: string, tail: string) => {
    const links = (['pdf', 'docx'] as const)
      .filter((f) => items.includes(`bi-file-${f === 'docx' ? 'word' : 'pdf'}`))
      .map((f) => `<li><a href="/api/proof/export?format=${f}"><i class="bi bi-file-${f === 'docx' ? 'word' : 'pdf'}"></i>${f}</a></li>`);
    return head + links.join('') + tail;
  });
}

export class ProofService {
  /** Renders of this document, outside its folder: `<tmp>/qwrite-proof/<hash of path>/`. */
  readonly dir: string;
  private seq = 0;
  private lock = new Mutex();

  constructor(
    private doc: DocService,
    private exporter: ExportService,
  ) {
    this.dir = path.join(os.tmpdir(), 'qwrite-proof', crypto.createHash('sha1').update(doc.docPath).digest('hex').slice(0, 12));
  }

  /** A proof file's path, for `GET /api/proof/file` (names this service made only). */
  file(name: string): string {
    if (!/^proof-\d+\.(pdf|html)$/.test(name)) throw new HttpError(400, 'not a proof file');
    const f = path.join(this.dir, name);
    if (!fsSync.existsSync(f)) throw new HttpError(404, 'that proof has been replaced; refresh');
    return f;
  }

  render(format: ProofFormat): Promise<ProofResult> {
    return this.lock.run(() => this.renderNow(format));
  }

  private async renderNow(format: ProofFormat): Promise<ProofResult> {
    if (!['pdf', 'docx', 'html', 'pptx'].includes(format)) throw new HttpError(400, 'format must be pdf, docx, html or pptx');
    const t0 = Date.now();
    await fs.mkdir(this.dir, { recursive: true });
    const n = ++this.seq;
    const stem = path.basename(this.doc.docPath).replace(/\.[^.]+$/, '');
    // Written beside the document (Quarto's --output takes a file name), then moved out of its folder.
    const outName = `.${stem}.qwrite-proof.${format}`;
    const inFolder = path.join(this.doc.dir, outName);
    const done = (r: Omit<ProofResult, 'ms' | 'format'>): ProofResult => ({ ...r, format, ms: Date.now() - t0 });
    let res;
    try {
      res = await this.exporter.export({ format }, { outName });
    } catch (e) {
      return done({ ok: false, log: '', error: (e as Error).message });
    }
    if (!res.ok) {
      await fs.rm(inFolder, { force: true }).catch(() => {});
      return done({ ok: false, log: res.log, error: 'The render failed: see the log.' });
    }
    const ext = format === 'html' ? 'html' : 'pdf';
    const name = `proof-${n}.${ext}`;
    const target = path.join(this.dir, name);
    let log = res.log;
    const deck = isDeckMeta(await this.doc.getMeta());
    let engine = format === 'pdf' ? (deck ? 'slides-pdf' : 'typst') : format === 'html' ? (deck ? 'slides' : 'html') : '';
    try {
      if (format === 'pptx') {
        const pptx = path.join(this.dir, `proof-${n}.pptx`);
        await fs.rename(inFolder, pptx).catch(async () => {
          await fs.copyFile(inFolder, pptx);
          await fs.rm(inFolder, { force: true });
        });
        const conv = await findPptxConverter(findSoffice);
        if (!conv) return done({ ok: false, log, error: 'A PowerPoint proof needs Microsoft PowerPoint or LibreOffice on this computer to lay the file out: neither was found.' });
        engine = conv.kind === 'powerpoint' ? 'powerpoint' : 'libreoffice-pptx';
        const work = path.join(this.dir, `work-${n}`);
        await fs.mkdir(work, { recursive: true });
        try {
          log += '\n' + (conv.kind === 'powerpoint' ? await powerPointToPdf(pptx, target, work) : await libreOfficeToPdf(conv.program, pptx, this.dir, work));
        } finally {
          await fs.rm(work, { recursive: true, force: true }).catch(() => {});
          await fs.rm(pptx, { force: true }).catch(() => {});
        }
      } else if (format === 'docx') {
        const docx = path.join(this.dir, `proof-${n}.docx`);
        await fs.rename(inFolder, docx).catch(async () => {
          await fs.copyFile(inFolder, docx);
          await fs.rm(inFolder, { force: true });
        });
        const conv = await findDocxConverter();
        if (!conv) return done({ ok: false, log, error: 'A Word proof needs Microsoft Word or LibreOffice on this computer to lay the file out: neither was found.' });
        engine = conv.kind;
        const work = path.join(this.dir, `work-${n}`);
        await fs.mkdir(work, { recursive: true });
        try {
          log += '\n' + (conv.kind === 'word' ? await wordToPdf(docx, target, work) : await libreOfficeToPdf(conv.program, docx, this.dir, work));
        } finally {
          await fs.rm(work, { recursive: true, force: true }).catch(() => {});
          await fs.rm(docx, { force: true }).catch(() => {});
        }
      } else {
        await fs.rename(inFolder, target).catch(async () => {
          await fs.copyFile(inFolder, target);
          await fs.rm(inFolder, { force: true });
        });
        if (format === 'html' && !deck) await fs.writeFile(target, formatLinks(await fs.readFile(target, 'utf8')), 'utf8');
      }
    } catch (e) {
      await fs.rm(inFolder, { force: true }).catch(() => {});
      return done({ ok: false, log, error: (e as Error).message });
    }
    // Earlier proofs go (the pane shows the newest).
    for (const f of await fs.readdir(this.dir).catch(() => [] as string[])) if (/^proof-\d+\./.test(f) && f !== name) await fs.rm(path.join(this.dir, f), { force: true }).catch(() => {});
    return done({ ok: true, name, engine, label: LABEL[engine], log: log.trim() });
  }
}
