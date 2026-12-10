/**
 * A deck template's `reference.pptx` (docs/SLIDES_PLAN.md, phase 2): Pandoc's default reference presentation with
 * the spec's fonts, colours, type sizes and slide shape patched in, as `buildReferenceDocx` does for Word. Pandoc
 * picks layouts by name (Title Slide, Title and Content, Section Header, Two Content, Comparison, Content with
 * Caption, Blank), so the layouts keep their names and placeholders; only their look changes.
 *
 * Sizes: the spec's are Reveal.js px on a `slides.widthPx`-wide slide. Pandoc's slide is 10 in (720 pt) wide, so
 * a size becomes `px * 720 / widthPx` points, keeping the proportions of the page view and the Reveal.js output.
 */
import type { TemplateSpec } from '@qwrite/core';
import { readZip, writeZip } from './tableNote.js';
import { run } from './util.js';

/** Pandoc's default slide: 9144000 x 5143500 EMU (10 x 5.625 in, 16:9). */
const BASE_CX = 9144000;
const BASE_CY = 5143500;
const SLIDE_PT = 720;

const hex = (c: string) => c.replace('#', '').toUpperCase();
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fill = (c: string) => `<a:solidFill><a:srgbClr val="${hex(c)}"/></a:solidFill>`;

/** What the patch needs from a spec, in PowerPoint's units. */
export function pptxLook(spec: TemplateSpec) {
  const sl = spec.slides;
  const w = sl?.widthPx ?? 960;
  const h = sl?.heightPx ?? 540;
  const k = SLIDE_PT / w;
  /** Hundredths of a point, as `sz` takes them. */
  const sz = (px: number) => Math.round(px * k * 100);
  const text = sl?.color ?? '#222222';
  const bg = sl?.background ?? '#FFFFFF';
  const heading = spec.colors.heading.toUpperCase() === '#000000' ? text : spec.colors.heading;
  return {
    cy: Math.round((BASE_CX * h) / w),
    type: sl?.aspect === '4:3' ? 'screen4x3' : sl?.aspect === '16:10' ? 'screen16x10' : 'screen16x9',
    sz: { title: sz(spec.sizes.title), subtitle: sz(spec.sizes.subtitle), h1: sz(spec.sizes.h1), h2: sz(spec.sizes.h2), body: sz(spec.sizes.body) },
    h1: { bold: spec.headings.levels[0].bold, italic: spec.headings.levels[0].italic },
    h2: { bold: spec.headings.levels[1].bold, italic: spec.headings.levels[1].italic },
    sectionAlign: sl?.sectionAlign ?? 'middle',
    text,
    bg,
    heading,
    link: spec.colors.link.toUpperCase() === '#000000' ? heading : spec.colors.link,
    fonts: { heading: spec.fonts.heading, body: spec.fonts.body },
    titleSlide: { background: sl?.titleSlide.background ?? null, color: sl?.titleSlide.color ?? null },
  };
}
type Look = ReturnType<typeof pptxLook>;

/** Scale the y positions and heights of shapes, for a slide taller or shorter than Pandoc's 16:9. */
function scaleY(xml: string, f: number): string {
  if (Math.abs(f - 1) < 1e-6) return xml;
  return xml
    .replace(/(<a:off x="-?\d+" y=")(-?\d+)(")/g, (_m, a, y, b) => `${a}${Math.round(Number(y) * f)}${b}`)
    .replace(/(<a:ext cx="\d+" cy=")(\d+)(")/g, (_m, a, y, b) => `${a}${Math.round(Number(y) * f)}${b}`);
}

export function patchTheme(xml: string, l: Look): string {
  const latin = (block: 'majorFont' | 'minorFont', font: string) => (s: string) =>
    s.replace(new RegExp(`(<a:${block}><a:latin typeface=")[^"]*(")`), `$1${xmlEsc(font)}$2`);
  const color = (slot: string, c: string) => (s: string) => s.replace(new RegExp(`<a:${slot}>[\\s\\S]*?</a:${slot}>`), `<a:${slot}><a:srgbClr val="${hex(c)}"/></a:${slot}>`);
  return [latin('majorFont', l.fonts.heading), latin('minorFont', l.fonts.body), color('dk1', l.text), color('lt1', l.bg), color('dk2', l.heading), color('accent1', l.heading), color('hlink', l.link)].reduce((s, f) => f(s), xml);
}

export function patchMaster(xml: string, l: Look): string {
  let s = xml;
  // Slide titles: left aligned (as Reveal.js sets them), the heading colour and the h2 size/style.
  s = s.replace(/<p:titleStyle><a:lvl1pPr algn="ctr"/, '<p:titleStyle><a:lvl1pPr algn="l"');
  s = s.replace(
    /(<p:titleStyle>[\s\S]*?<a:defRPr sz=")\d+(")([^>]*>)<a:solidFill>[\s\S]*?<\/a:solidFill>/,
    (_m, a: string, b: string, rest: string) => {
      const clean = rest.replace(/\s+(?:b|i)="[01]"/g, '');
      return `${a}${l.sz.h2}${b} b="${l.h2.bold ? 1 : 0}" i="${l.h2.italic ? 1 : 0}"${clean}${fill(l.heading)}`;
    },
  );
  // Body text: the body size, then a little smaller per level.
  const steps = [1, 0.9, 0.8, 0.75, 0.75, 0.75, 0.75, 0.75, 0.75];
  s = s.replace(/<p:bodyStyle>[\s\S]*?<\/p:bodyStyle>/, (body) =>
    body.replace(/<a:lvl(\d)pPr([^>]*)>([\s\S]*?)<a:defRPr sz="\d+"/g, (_m, n, attrs, mid) => `<a:lvl${n}pPr${attrs}>${mid}<a:defRPr sz="${Math.round(l.sz.body * steps[Number(n) - 1])}"`),
  );
  return s;
}

/** The layout whose `<p:cSld name>` is `name`, patched by `fn`. */
function layoutNamed(files: Map<string, string>, name: string, fn: (s: string) => string): void {
  for (const [file, xml] of files) if (xml.includes(`<p:cSld name="${name}"`)) files.set(file, fn(xml));
}

export function patchTitleLayout(xml: string, l: Look): string {
  let s = xml;
  if (l.titleSlide.background) s = s.replace(/(<p:cSld name="Title Slide">)/, `$1<p:bg><p:bgPr>${fill(l.titleSlide.background)}<a:effectLst/></p:bgPr></p:bg>`);
  const titleColor = l.titleSlide.color ?? l.heading;
  // The title placeholder (ctrTitle): its own size, bold, in the title slide's colour.
  s = s.replace(/(<p:ph type="ctrTitle"\/>[\s\S]*?<p:txBody><a:bodyPr\/>)<a:lstStyle\/>/, `$1<a:lstStyle><a:lvl1pPr><a:defRPr sz="${l.sz.title}" b="1">${fill(titleColor)}</a:defRPr></a:lvl1pPr></a:lstStyle>`);
  // The subtitle: its size, in the title slide's text colour.
  const subColor = l.titleSlide.color ?? l.text;
  s = s.replace(/(<p:ph type="subTitle"[^>]*\/>[\s\S]*?<a:lvl1pPr [^>]*>)<a:buNone\/><a:defRPr>[\s\S]*?<\/a:defRPr>/, `$1<a:buNone/><a:defRPr sz="${l.sz.subtitle}">${fill(subColor)}</a:defRPr>`);
  return s;
}

export function patchSectionLayout(xml: string, l: Look): string {
  const defRPr = `<a:defRPr sz="${l.sz.h1}" b="${l.h1.bold ? 1 : 0}" i="${l.h1.italic ? 1 : 0}">${fill(l.heading)}</a:defRPr>`;
  const anchor = l.sectionAlign === 'top' ? 't' : l.sectionAlign === 'bottom' ? 'b' : 'ctr';
  const topY = Math.round(l.cy * 0.08);
  const boxH = Math.max(1, l.cy - Math.round(l.cy * 0.2));
  let s = xml.replace(/<a:defRPr sz="\d+" b="1" cap="all"\/>/, defRPr);
  s = s.replace(
    /(<p:ph type="title"\/>[\s\S]*?<p:spPr><a:xfrm><a:off x="-?\d+" y=")-?\d+("\/>[\s\S]*?<a:ext cx="\d+" cy=")\d+("\/>[\s\S]*?<p:txBody><a:bodyPr)(?: anchor="[^"]*")?(\/>)/,
    `$1${topY}$2${boxH}$3 anchor="${anchor}"$4`,
  );
  return s;
}

/** Build reference.pptx from Pandoc's default one (`base`) and the spec. */
export function buildReferencePptx(base: Buffer, spec: TemplateSpec): Buffer {
  const l = pptxLook(spec);
  const entries = readZip(base);
  const text = new Map<string, string>();
  for (const e of entries) if (/^ppt\/(theme\/theme1|slideMasters\/slideMaster1|slideLayouts\/slideLayout\d+|presentation)\.xml$/.test(e.name)) text.set(e.name, e.data().toString('utf8'));
  const need = (n: string) => {
    const v = text.get(n);
    if (v == null) throw new Error(`the default reference.pptx has no ${n}`);
    return v;
  };
  const f = l.cy / BASE_CY;
  text.set('ppt/theme/theme1.xml', patchTheme(need('ppt/theme/theme1.xml'), l));
  text.set('ppt/slideMasters/slideMaster1.xml', scaleY(patchMaster(need('ppt/slideMasters/slideMaster1.xml'), l), f));
  const layouts = new Map([...text].filter(([n]) => n.startsWith('ppt/slideLayouts/')));
  for (const [n, x] of layouts) layouts.set(n, scaleY(x, f));
  layoutNamed(layouts, 'Title Slide', (x) => patchTitleLayout(x, l));
  layoutNamed(layouts, 'Section Header', (x) => patchSectionLayout(x, l));
  for (const [n, x] of layouts) text.set(n, x);
  text.set('ppt/presentation.xml', need('ppt/presentation.xml').replace(/<p:sldSz [^>]*\/>/, `<p:sldSz cx="${BASE_CX}" cy="${l.cy}" type="${l.type}"/>`));
  for (const e of entries) {
    const t = text.get(e.name);
    if (t != null) e.replace(Buffer.from(t, 'utf8'));
    // Pandoc stamps its default file's entries with the current time: fix them so output is reproducible.
    e.time = 0;
    e.date = (1 << 5) | 1;
  }
  return writeZip(entries);
}

let defaultRefPptx: Promise<Buffer> | null = null;

/** Pandoc's default reference.pptx (through Quarto's bundled Pandoc, else a `pandoc` on PATH). */
export function pandocDefaultReferencePptx(): Promise<Buffer> {
  defaultRefPptx ??= (async () => {
    const errs: string[] = [];
    for (const [cmd, args] of [
      ['quarto', ['pandoc', '--print-default-data-file', 'reference.pptx']],
      ['pandoc', ['--print-default-data-file', 'reference.pptx']],
    ] as Array<[string, string[]]>) {
      try {
        const r = await run(cmd, args, { timeoutMs: 60_000 });
        if (r.code === 0 && r.stdout.length > 1000) return r.stdout;
        errs.push(`${cmd}: exit ${r.code} ${r.stderr.trim()}`);
      } catch (e) {
        errs.push(`${cmd}: ${(e as Error).message}`);
      }
    }
    defaultRefPptx = null;
    throw new Error(`could not get Pandoc's default reference.pptx (is Quarto installed?): ${errs.join('; ')}`);
  })();
  return defaultRefPptx;
}
