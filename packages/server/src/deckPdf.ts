/**
 * A deck's PDF (docs/SLIDES_PLAN.md, phase 2): its Reveal.js slides printed by a Chromium browser (Edge or
 * Chrome, headless), as Reveal.js's own `?print-pdf` mode lays them out: one page per slide, the slide's
 * shape. And a PowerPoint file laid out as PDF for the proof pane: by PowerPoint itself when it is installed
 * (Windows), else by LibreOffice.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { run } from './util.js';

let browserCache: Promise<string | null> | null = null;

/** Where Edge and Chrome usually are. */
function browserCandidates(): string[] {
  const out: string[] = [];
  if (process.env.QWRITE_CHROME) out.push(process.env.QWRITE_CHROME);
  if (process.platform === 'win32') {
    const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA, 'C:\\Program Files (x86)', 'C:\\Program Files'].filter(Boolean) as string[];
    for (const r of roots) out.push(path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    for (const r of roots) out.push(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  } else if (process.platform === 'darwin') {
    out.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    for (const d of ['/usr/bin', '/usr/local/bin', '/snap/bin']) for (const n of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']) out.push(path.join(d, n));
  }
  return [...new Set(out)];
}

/** The Chromium browser that prints decks, or null. Cached. */
export function findBrowser(fresh = false): Promise<string | null> {
  if (fresh) browserCache = null;
  browserCache ??= Promise.resolve(browserCandidates().find((c) => fsSync.existsSync(c)) ?? null);
  return browserCache;
}

/** The browser's arguments for printing `html` to `pdf` (exported for the tests). */
export function printArgs(html: string, pdf: string, profile: string): string[] {
  return [
    // The old headless mode prints Reveal.js's print layout blank.
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-pdf-header-footer',
    '--run-all-compositor-stages-before-draw',
    // Time for Reveal.js to lay the slides out (and fonts and pictures to load) before printing.
    '--virtual-time-budget=20000',
    `--user-data-dir=${profile}`,
    '--allow-file-access-from-files',
    `--print-to-pdf=${pdf}`,
    `${pathToFileURL(html).href}?print-pdf`,
  ];
}

/** Does the file end as a whole PDF does (`%%EOF` in its last bytes)? */
function endsWithEof(file: string, size: number): boolean {
  try {
    const fd = fsSync.openSync(file, 'r');
    try {
      const n = Math.min(1024, size);
      const buf = Buffer.alloc(n);
      fsSync.readSync(fd, buf, 0, n, size - n);
      return buf.includes('%%EOF');
    } finally {
      fsSync.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Wait until `file` exists with a PDF's size and the same size twice in a row; false after `ms`. */
async function settledFile(file: string, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  let last = -1;
  while (Date.now() < end) {
    const size = fsSync.existsSync(file) ? fsSync.statSync(file).size : -1;
    if (size > 2000 && size === last && endsWithEof(file, size)) return true;
    last = size;
    await new Promise((res) => setTimeout(res, 400));
  }
  return false;
}

/** Print a Reveal.js deck (a self-contained HTML file) to PDF. Returns the browser's log. */
export async function printDeck(html: string, pdf: string): Promise<string> {
  const browser = await findBrowser();
  if (!browser) throw new Error('printing slides to PDF needs Microsoft Edge or Google Chrome on this computer (or QWRITE_CHROME set to a Chromium browser): none was found');
  // A profile of its own, so a browser the user has open does not take the job.
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-print-'));
  try {
    await fs.rm(pdf, { force: true });
    const r = await run(browser, printArgs(html, pdf, profile), { timeoutMs: 180_000 });
    const log = `${r.stdout.toString('utf8')}\n${r.stderr}`.trim();
    // Edge's msedge.exe can hand the job to another process and exit first: wait for the PDF to appear and stop growing.
    const ok = r.code === 0 && (await settledFile(pdf, 60_000));
    if (!ok) throw new Error(`${path.basename(browser)} could not print the slides${log ? `: ${log.split('\n').slice(-6).join(' ')}` : ''}`);
    return log;
  } finally {
    // The browser may still be closing and holding its profile for a moment.
    await new Promise((res) => setTimeout(res, 500));
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

export interface PptxConverter {
  kind: 'powerpoint' | 'libreoffice';
  program: string;
}

let pptxConverterCache: Promise<PptxConverter | null> | null = null;

/** How a PowerPoint proof is made here: PowerPoint (Windows, registered for automation), else LibreOffice, else none. Cached. */
export function findPptxConverter(soffice: () => Promise<string | null>, fresh = false): Promise<PptxConverter | null> {
  if (fresh) pptxConverterCache = null;
  pptxConverterCache ??= (async () => {
    if (process.env.QWRITE_DOCX_CONVERTER !== 'libreoffice' && process.platform === 'win32') {
      const r = await run('reg', ['query', 'HKCR\\PowerPoint.Application\\CurVer'], { timeoutMs: 10_000 }).catch(() => null);
      if (r && r.code === 0) return { kind: 'powerpoint', program: 'powershell' };
    }
    const lo = await soffice();
    return lo ? { kind: 'libreoffice', program: lo } : null;
  })();
  return pptxConverterCache;
}

/**
 * PowerPoint automation: open the file read-only without a window, save as PDF. A PowerPoint the user has
 * open is left running; one started here is quit.
 */
export const POWERPOINT_TO_PDF_PS1 = String.raw`param([string]$In, [string]$Out)
$ErrorActionPreference = 'Stop'
$before = @(Get-Process POWERPNT -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$app = $null; $pres = $null; $ours = $false
try {
  $app = New-Object -ComObject PowerPoint.Application
  $ours = @(Get-Process POWERPNT -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id }).Count -gt 0
  # Open(FileName, ReadOnly, Untitled, WithWindow)
  $pres = $app.Presentations.Open($In, -1, 0, 0)
  # 32 = ppSaveAsPDF
  $pres.SaveAs($Out, 32)
} finally {
  if ($pres) { $pres.Close() }
  if ($app -and $ours -and $app.Presentations.Count -eq 0) { $app.Quit() }
}
`;

export async function powerPointToPdf(pptx: string, pdf: string, work: string): Promise<string> {
  const script = path.join(work, 'qwrite-pptx-to-pdf.ps1');
  await fs.writeFile(script, POWERPOINT_TO_PDF_PS1, 'utf8');
  const r = await run('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, pptx, pdf], { timeoutMs: 180_000 });
  const log = `${r.stdout.toString('utf8')}\n${r.stderr}`.trim();
  if (r.code !== 0 || !fsSync.existsSync(pdf)) throw new Error(`PowerPoint could not make the PDF${log ? `: ${log.split('\n').slice(0, 6).join(' ')}` : ''}`);
  return log;
}
