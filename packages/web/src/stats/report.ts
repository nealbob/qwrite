/**
 * The document statistics report as one self-contained HTML page (inline CSS and SVG, no scripts,
 * no external resources): the same string is shown in the dialog, saved as a file and printed, so
 * what you share is exactly what you saw. Pure functions of the StatsResponse.
 */
import { isTemplateAuthor, type StatsAuthor, type StatsResponse } from '@qwrite/core/types';

export interface ReportExtras {
  /** Pages in the editor's page view, when known. */
  pages?: number;
  /** What the page view previews, e.g. "PDF (A4)". */
  pagesOf?: string;
  /** A deck: its slides, in order (from the editor; docs/SLIDES_PLAN.md phase 3). */
  slides?: DeckStat[];
}

export interface DeckStat {
  num: number;
  title: string;
  words: number;
  notesWords: number;
  hasNotes: boolean;
  /** Too long for the slide in the page view. */
  over: boolean;
  /** A section title slide. */
  section: boolean;
}

/** Words a speaker says in a minute, for a talk's length. */
const SPEAKING_WPM = 130;

/** The Slides section: words per slide, notes, slides too long or without notes. */
function slidesTable(list: DeckStat[]): string {
  if (!list.length) return '';
  const body = list.filter((d) => !d.section);
  const max = Math.max(1, ...list.map((d) => d.words));
  const rows = list
    .map((d) => {
      const flags = [d.over ? '<span class="flag">too long</span>' : '', !d.section && !d.hasNotes ? '<span class="flag soft">no notes</span>' : ''].join(' ');
      const bar = `<div class="bar"><div style="width:${((d.words / max) * 100).toFixed(1)}%"></div></div>`;
      return `<tr${d.section ? ' class="section"' : ''}><td class="num">${d.num}</td><td>${esc(d.title) || '<em>(no title)</em>'}</td><td class="num">${d.words}</td><td>${bar}</td><td class="num">${d.notesWords || ''}</td><td>${flags}</td></tr>`;
    })
    .join('');
  const avg = body.length ? Math.round(body.reduce((a, d) => a + d.words, 0) / body.length) : 0;
  return `<section><h2>Slides</h2><p class="note">${avg} words per slide on average${body.length ? `; the longest has ${Math.max(...body.map((d) => d.words))}` : ''}. Slides read best with few words: the detail goes in the speaker notes.</p><table class="slides"><tr><th>#</th><th>Slide</th><th>Words</th><th></th><th>Notes</th><th></th></tr>${rows}</table></section>`;
}

/** The author palette (as styles.css `.qw-col-*`). */
const PALETTE = ['#9b2f8f', '#b35900', '#117733', '#7f7413', '#c0475f', '#0f7c8c'];
export function authorColor(slot: string): string {
  if (slot === 'human') return '#1d5fb8';
  if (slot === 'outside') return '#6b6359';
  if (slot === 'prehistory') return '#8f959e';
  if (slot === 'template') return '#6f8499';
  const n = Number(slot.replace(/^c/, ''));
  return PALETTE[(Number.isFinite(n) ? n : 0) % PALETTE.length];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmt = (n: number) => Math.round(n).toLocaleString('en');
const pct = (x: number, total: number) => (total > 0 ? Math.round((100 * x) / total) : 0);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

function fmtDate(iso: string | null | undefined, withYear = true): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) });
}

function minutes(m: number): string {
  if (m < 1) return '< 1 min';
  if (m < 60) return `${Math.round(m)} min`;
  return `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`;
}

/** "Template" text: a new document's starter, credited to the template it came from. */
const fromTemplate = (a: StatsAuthor) => !a.self && (a.color === 'template' || isTemplateAuthor(a.name));

function kindLabel(a: StatsAuthor): string {
  return a.unknown ? 'already in the file' : fromTemplate(a) ? 'starter text' : a.self ? 'you' : a.kind === 'ai' ? 'AI' : 'co-author';
}

/** Who did what, in words: drafting vs editing, from the words they have in the final text. */
export function roleOf(a: StatsAuthor): string {
  if (a.unknown) return 'already in the file';
  if (fromTemplate(a)) return 'from the template';
  const fin = a.draftingWords + a.editingWords;
  if (!fin) return a.insertedWords ? 'edits did not survive' : a.comments ? 'commented' : '—';
  const d = a.draftingWords / fin;
  if (d >= 0.75) return 'mostly drafting';
  if (d <= 0.35) return 'mostly editing';
  return 'drafting and editing';
}

// ---------------------------------------------------------------- charts (SVG strings)

/** One 100%-stacked horizontal bar. */
function stackBar(values: number[], authors: StatsAuthor[], width = 520, height = 22): string {
  const total = sum(values);
  if (!total) return `<svg width="${width}" height="${height}" role="img"><rect width="${width}" height="${height}" rx="4" fill="#eef0f3"/></svg>`;
  let x = 0;
  const parts: string[] = [];
  values.forEach((v, i) => {
    if (!v) return;
    const w = (v / total) * width;
    const label = w > 38 ? `<text x="${x + w / 2}" y="${height / 2 + 4}" text-anchor="middle" fill="#fff" font-size="11" font-weight="600">${pct(v, total)}%</text>` : '';
    parts.push(`<g><title>${esc(authors[i].name)}: ${fmt(v)} (${pct(v, total)}%)</title><rect x="${x}" y="0" width="${w}" height="${height}" fill="${authorColor(authors[i].color)}"/>${label}</g>`);
    x += w;
  });
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img"><clipPath id="r${width}${height}"><rect width="${width}" height="${height}" rx="4"/></clipPath><g clip-path="url(#r${width}${height})">${parts.join('')}</g></svg>`;
}

/** Stacked area: document length over the versions, by author of the words present. */
function timelineChart(s: StatsResponse): string {
  const pts = s.history?.timeline ?? [];
  if (pts.length < 2) return '';
  const W = 680;
  const H = 200;
  const L = 44;
  const B = 24;
  const max = Math.max(1, ...pts.map((p) => sum(p.words)));
  const xs = (i: number) => L + (i / (pts.length - 1)) * (W - L - 8);
  const ys = (v: number) => H - B - (v / max) * (H - B - 10);
  const nA = s.authors.length;
  const layers: string[] = [];
  const base = pts.map(() => 0);
  for (let a = 0; a < nA; a++) {
    const top = pts.map((p, i) => base[i] + (p.words[a] ?? 0));
    if (pts.every((p) => !(p.words[a] ?? 0))) continue;
    const up = top.map((v, i) => `${xs(i).toFixed(1)},${ys(v).toFixed(1)}`);
    const down = base.map((v, i) => `${xs(i).toFixed(1)},${ys(v).toFixed(1)}`).reverse();
    layers.push(`<polygon points="${up.join(' ')} ${down.join(' ')}" fill="${authorColor(s.authors[a].color)}" fill-opacity="0.85"><title>${esc(s.authors[a].name)}</title></polygon>`);
    for (let i = 0; i < pts.length; i++) base[i] = top[i];
  }
  const ticks = [0, max / 2, max].map((v) => `<g><line x1="${L}" x2="${W - 8}" y1="${ys(v)}" y2="${ys(v)}" stroke="#e3e6ea"/><text x="${L - 6}" y="${ys(v) + 4}" text-anchor="end" font-size="10" fill="#667080">${fmt(v)}</text></g>`);
  const dl = (i: number, anchor: string) => {
    const d = pts[i].date;
    return d ? `<text x="${xs(i)}" y="${H - 6}" text-anchor="${anchor}" font-size="10" fill="#667080">${esc(fmtDate(d))}</text>` : '';
  };
  return `<svg width="100%" viewBox="0 0 ${W} ${H}" role="img" aria-label="Document length over time by author">${ticks.join('')}${layers.join('')}${dl(0, 'start')}${dl(Math.floor((pts.length - 1) / 2), 'middle')}${dl(pts.length - 1, 'end')}</svg>`;
}

/** Words changed per day (or week, for long histories), stacked by author. */
function activityChart(s: StatsResponse): string {
  let rows = s.history?.activity ?? [];
  if (!rows.length) return '';
  let unit = 'day';
  if (rows.length > 60) {
    unit = 'week';
    const byWeek = new Map<string, number[]>();
    for (const r of rows) {
      const d = new Date(r.day + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      const k = d.toISOString().slice(0, 10);
      const acc = byWeek.get(k) ?? r.words.map(() => 0);
      r.words.forEach((v, i) => (acc[i] += v));
      byWeek.set(k, acc);
    }
    rows = [...byWeek.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, words]) => ({ day, words }));
  }
  const W = 680;
  const H = 150;
  const L = 44;
  const B = 22;
  const max = Math.max(1, ...rows.map((r) => sum(r.words)));
  const bw = Math.max(2, Math.min(28, (W - L - 8) / rows.length - 2));
  const step = (W - L - 8) / rows.length;
  const bars: string[] = [];
  rows.forEach((r, i) => {
    let y = H - B;
    r.words.forEach((v, a) => {
      if (!v) return;
      const h = (v / max) * (H - B - 10);
      y -= h;
      bars.push(`<rect x="${(L + i * step + (step - bw) / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${authorColor(s.authors[a].color)}"><title>${esc(s.authors[a].name)}, ${unit} of ${esc(fmtDate(r.day))}: ${fmt(v)} words</title></rect>`);
    });
  });
  const label = (i: number, anchor: string) => `<text x="${L + i * step + step / 2}" y="${H - 6}" text-anchor="${anchor}" font-size="10" fill="#667080">${esc(fmtDate(rows[i].day))}</text>`;
  return `<svg width="100%" viewBox="0 0 ${W} ${H}" role="img" aria-label="Words changed per ${unit}"><line x1="${L}" x2="${W - 8}" y1="${H - B}" y2="${H - B}" stroke="#c9ced6"/><text x="${L - 6}" y="${14}" text-anchor="end" font-size="10" fill="#667080">${fmt(max)}</text>${bars.join('')}${label(0, 'start')}${rows.length > 1 ? label(rows.length - 1, 'end') : ''}</svg>`;
}

/** The authorship map: every paragraph as a strip, its length the paragraph's words, coloured by who wrote each run. */
function authorshipMap(s: StatsResponse): string {
  if (!s.map.length) return '';
  const W = 680;
  const LABEL = 150;
  const RH = 7;
  const GAP = 3;
  const maxWords = Math.max(1, ...s.map.filter((r) => r.kind !== 'heading').map((r) => sum(r.runs.map((x) => x[1]))));
  const scale = (W - LABEL - 4) / Math.min(maxWords, 260);
  let y = 4;
  const out: string[] = [];
  for (const row of s.map) {
    const words = sum(row.runs.map((x) => x[1]));
    const isHead = row.kind === 'heading' || row.kind === 'yaml';
    if (isHead) {
      y += 6;
      out.push(`<text x="0" y="${y + 9}" font-size="11" font-weight="600" fill="#3a3f47">${esc((row.label ?? '').slice(0, 26))}</text>`);
    }
    let x = LABEL;
    for (const [a, n] of row.runs) {
      const w = Math.max(1, Math.min(n * scale, W - x));
      if (x >= W) break;
      out.push(`<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${isHead ? RH + 4 : RH}" fill="${authorColor(s.authors[a].color)}"><title>${esc(s.authors[a].name)}: ${n} words</title></rect>`);
      x += w;
    }
    if (words * scale > W - LABEL) out.push(`<text x="${W - 2}" y="${y + 7}" text-anchor="end" font-size="9" fill="#fff">…</text>`);
    y += (isHead ? RH + 4 : RH) + GAP;
  }
  return `<svg width="100%" viewBox="0 0 ${W} ${y + 4}" role="img" aria-label="Authorship map">${out.join('')}</svg>`;
}

function histogram(values: number[], labels: string[]): string {
  const W = 300;
  const H = 120;
  const max = Math.max(1, ...values);
  const bw = W / values.length;
  const bars = values
    .map((v, i) => {
      const h = (v / max) * (H - 34);
      return `<rect x="${i * bw + 6}" y="${H - 20 - h}" width="${bw - 12}" height="${h}" rx="2" fill="${i >= 3 ? '#c0475f' : '#1d5fb8'}" fill-opacity="${i >= 3 ? 0.8 : 0.75}"><title>${labels[i]} words: ${v}</title></rect><text x="${i * bw + bw / 2}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#667080">${labels[i]}</text><text x="${i * bw + bw / 2}" y="${H - 24 - h}" text-anchor="middle" font-size="10" fill="#3a3f47">${v}</text>`;
    })
    .join('');
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Sentence lengths">${bars}</svg>`;
}

/** A scale with a marker, e.g. Flesch reading ease 0-100. */
function gauge(value: number, min: number, max: number, labels: [string, string], invert = false): string {
  const W = 220;
  const x = Math.max(0, Math.min(1, (value - min) / (max - min))) * W;
  const g = invert ? ['#117733', '#c0475f'] : ['#c0475f', '#117733'];
  return `<svg width="${W}" height="30" viewBox="0 -2 ${W} 32" role="img"><defs><linearGradient id="g${min}${max}${invert ? 'i' : ''}"><stop offset="0" stop-color="${g[0]}" stop-opacity=".35"/><stop offset="1" stop-color="${g[1]}" stop-opacity=".35"/></linearGradient></defs><rect y="6" width="${W}" height="8" rx="4" fill="url(#g${min}${max}${invert ? 'i' : ''})"/><circle cx="${x}" cy="10" r="6" fill="#1d2026"/><text x="0" y="28" font-size="9" fill="#667080">${labels[0]}</text><text x="${W}" y="28" font-size="9" fill="#667080" text-anchor="end">${labels[1]}</text></svg>`;
}

// ---------------------------------------------------------------- text

function easeWord(f: number): string {
  if (f >= 70) return 'easy';
  if (f >= 50) return 'fairly difficult';
  if (f >= 30) return 'difficult (typical of academic writing)';
  return 'very difficult';
}

// ---------------------------------------------------------------- the page

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #1d2026; font: 14px/1.5 'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif; }
.page { max-width: 820px; margin: 0 auto; padding: 24px 28px 32px; }
header { border-bottom: 1px solid #dde1e6; padding-bottom: 12px; margin-bottom: 4px; }
.eyebrow { text-transform: uppercase; letter-spacing: .08em; font-size: 11px; color: #667080; font-weight: 600; }
h1 { font: 600 26px/1.25 'Charter', 'Sitka Text', Cambria, Georgia, serif; margin: 4px 0 6px; }
h2 { font-size: 17px; margin: 30px 0 4px; padding-top: 6px; }
h3 { font-size: 13px; margin: 16px 0 6px; color: #3a3f47; }
.meta { color: #667080; font-size: 12.5px; }
.facts { columns: 3 190px; column-gap: 32px; margin-top: 14px; }
.facts .kv { break-inside: avoid; font-size: 14px; padding: 5px 0; }
.facts .kv span:first-child { color: #3a3f47; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 8px 0 4px; font-size: 13px; }
.legend i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 6px; vertical-align: -1px; }
.legend em { color: #667080; font-style: normal; font-size: 11.5px; margin-left: 4px; }
.measure { display: grid; grid-template-columns: 150px 1fr; gap: 4px 14px; align-items: center; margin: 8px 0; }
.measure .name { font-weight: 600; font-size: 13px; }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; margin-top: 6px; }
th, td { text-align: right; padding: 6px 8px; border-bottom: 1px solid #ebedf0; white-space: nowrap; }
th:first-child, td:first-child { text-align: left; }
th { font-weight: 600; color: #3a3f47; font-size: 11.5px; background: #f7f8fa; }
td.l { text-align: left; white-space: normal; }
.dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; }
.kind { font-size: 10.5px; color: #667080; border: 1px solid #dde1e6; border-radius: 9px; padding: 0 6px; margin-left: 4px; }
.minibar { display: inline-block; width: 70px; height: 7px; background: #eef0f3; border-radius: 4px; vertical-align: 1px; overflow: hidden; }
.minibar > span { display: block; height: 100%; background: #1d5fb8; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 24px; }
.kv { display: flex; justify-content: space-between; border-bottom: 1px dotted #dde1e6; padding: 4px 0; font-size: 13px; }
.kv span:last-child { font-weight: 600; }
.chips { display: flex; flex-wrap: wrap; gap: 5px; }
.chip { background: #eef2f8; border-radius: 12px; padding: 2px 9px; font-size: 12px; }
.chip small { color: #667080; margin-left: 3px; }
blockquote { margin: 6px 0; padding: 8px 12px; border-left: 3px solid #dde1e6; color: #3a3f47; font: 13.5px/1.5 'Charter', Cambria, Georgia, serif; }
.note { font-size: 11.5px; color: #667080; margin-top: 4px; }
table.slides td, table.slides th { text-align: left; }
table.slides td.num { text-align: right; font-variant-numeric: tabular-nums; color: #4a5260; }
table.slides tr.section td { font-weight: 600; background: #f4f6f9; }
table.slides .bar { width: 90px; height: 6px; background: #eef0f3; border-radius: 3px; overflow: hidden; }
table.slides .bar > div { height: 100%; background: #6b8fd6; }
.flag { font-size: 10.5px; color: #b42318; border: 1px solid #f1b5ae; border-radius: 3px; padding: 0 4px; white-space: nowrap; }
.flag.soft { color: #8a6d12; border-color: #ead48f; }
.warn { background: #fff8e6; border: 1px solid #f2dfa7; border-radius: 6px; padding: 6px 10px; font-size: 12px; margin: 8px 0; }
section { break-inside: avoid; }
@media print { body { background: #fff; } .page { padding: 0; max-width: none; } h2 { break-after: avoid; } }
@media (max-width: 640px) { .grid2 { grid-template-columns: 1fr; } .measure { grid-template-columns: 1fr; } }
`;

/** One label / value row of the summary. */
function fact(value: string, label: string): string {
  return `<div class="kv"><span>${label}</span><span>${value}</span></div>`;
}

function kv(k: string, v: string, title?: string): string {
  return `<div class="kv"${title ? ` title="${esc(title)}"` : ''}><span>${k}</span><span>${v}</span></div>`;
}

function authorCell(a: StatsAuthor): string {
  return `<span class="dot" style="background:${authorColor(a.color)}"></span>${esc(a.name)}<span class="kind">${kindLabel(a)}</span>`;
}

function contribution(s: StatsResponse): string {
  if (!s.history) return `<section><h2>Who wrote it</h2><div class="warn">The history could not be read${s.historyError ? `: ${esc(s.historyError)}` : ''}.</div></section>`;
  const A = s.authors.filter((a) => a.finalWords || a.insertedWords || a.deletedWords || a.comments || a.accepted || a.rejected);
  const idx = A.map((a) => s.authors.indexOf(a));
  const pick = (f: (a: StatsAuthor) => number) => s.authors.map((a, i) => (idx.includes(i) ? f(a) : 0));
  const finals = pick((a) => a.finalWords);
  const drafts = pick((a) => a.draftedWords);
  const effort = pick((a) => a.insertedWords + a.deletedWords);
  const tf = sum(finals);
  const td = sum(drafts);
  const te = sum(effort);
  const legend = A.map((a) => `<span><i style="background:${authorColor(a.color)}"></i>${esc(a.name)}<em>${kindLabel(a)}</em></span>`).join('');
  const rows = A.map(
    (a) => `<tr>
      <td>${authorCell(a)}</td>
      <td>${fmt(a.finalWords)} <small>(${pct(a.finalWords, tf)}%)</small></td>
      <td>${pct(a.draftedWords, td)}%</td>
      <td>${fmt(a.insertedWords)} / ${fmt(a.deletedWords)}</td>
      <td>${a.kept === null ? '—' : `${Math.round(a.kept * 100)}%`}</td>
      <td>${a.edits ? `${fmt(a.edits)} <small>(~${fmt(a.medianEditWords)} w)</small>` : '—'}</td>
      <td class="l">${roleOf(a)}</td>
      <td>${a.accepted + a.rejected ? `${a.accepted} / ${a.rejected}` : '—'}</td>
      <td>${a.comments || '—'}</td>
    </tr>`,
  ).join('');
  const pre = s.history.preHistoryWords;
  const began = s.history.firstDate ? ` (${fmtDate(s.history.firstDate)})` : '';
  const credit = s.origin.author;
  const preNote =
    pre > 0
      ? !credit
        ? `<div class="note">${fmt(pre)} words were already in the file when QWrite started tracking it${began}; they are shown as Pre-existing.</div>`
        : isTemplateAuthor(credit)
          ? `<div class="note">${fmt(pre)} words came from the template the document was created from${began}.</div>`
          : `<div class="note">${fmt(pre)} words predate QWrite’s history${began}; credited to ${esc(credit)}.</div>`
      : '';
  // who edited whom
  const del = s.history.deletions;
  const editors = idx.filter((i) => sum(del[i] ?? []) > 0);
  const victims = idx.filter((j) => idx.some((i) => (del[i]?.[j] ?? 0) > 0));
  const matrix =
    editors.length && victims.length && idx.length > 1
      ? `<h3>Who removed whose words</h3><table><tr><th>Removed by ↓ / written by →</th>${victims.map((j) => `<th>${esc(s.authors[j].name)}</th>`).join('')}</tr>${editors
          .map((i) => {
            const rowMax = Math.max(1, ...victims.map((j) => del[i][j]));
            return `<tr><td>${authorCell(s.authors[i])}</td>${victims
              .map((j) => {
                const v = del[i][j];
                const alpha = v ? 0.08 + 0.5 * (v / rowMax) : 0;
                return `<td style="background:rgba(29,95,184,${alpha.toFixed(2)})">${v ? fmt(v) : '·'}</td>`;
              })
              .join('')}</tr>`;
          })
          .join('')}</table>`
      : '';
  return `<section>
    <h2>Who wrote it</h2>
    <div class="legend">${legend}</div>
    <div class="measure"><div class="name">Words in final text</div>${stackBar(finals, s.authors)}</div>
    <div class="measure"><div class="name">Sentences drafted</div>${stackBar(drafts, s.authors)}</div>
    <div class="measure"><div class="name">All edits</div>${stackBar(effort, s.authors)}</div>
    ${preNote}
    <table>
      <tr><th>Author</th><th>Final words</th><th>Drafted</th><th>Added / removed</th><th title="Share of the words they added that are still in the text">Kept</th><th title="Saves or edits, with the typical size">Edits</th><th>Role</th><th title="Their changes accepted / rejected in review">Review ✓/✗</th><th>Comments</th></tr>
      ${rows}
    </table>
    ${matrix}
  </section>`;
}

function sectionsTable(s: StatsResponse): string {
  const secs = s.doc.sections;
  if (secs.length < 2) return '';
  const total = Math.max(1, sum(secs.map((x) => x.words)));
  const rows = secs
    .map((x, i) => {
      const words = s.sectionWords[i] ?? [];
      const mini = sum(words) ? stackBar(words, s.authors, 110, 9) : '';
      return `<tr><td class="l">${esc(x.title || '(before the first heading)')}</td><td>${fmt(x.words)}</td><td><span class="minibar"><span style="width:${pct(x.words, total)}%"></span></span> ${pct(x.words, total)}%</td><td>${x.avgSentenceWords || '—'}</td><td>${x.sentences ? x.fkGrade : '—'}</td><td>${mini}</td></tr>`;
    })
    .join('');
  return `<section><h2>Sections</h2><table><tr><th>Section</th><th>Words</th><th>Share</th><th title="Average words per sentence">Words / sentence</th><th title="Flesch-Kincaid grade level">Grade</th><th>Written by</th></tr>${rows}</table></section>`;
}

function writing(s: StatsResponse): string {
  const d = s.doc;
  const r = d.readability;
  const longest = d.longestSentence && d.longestSentence.words > 30 ? `<h3>Longest sentence (${d.longestSentence.words} words)</h3><blockquote>${esc(d.longestSentence.text)}</blockquote>` : '';
  const terms = d.topTerms.length ? `<h3>Most used terms</h3><div class="chips">${d.topTerms.map((t) => `<span class="chip">${esc(t.term)}<small>${t.count}</small></span>`).join('')}</div>` : '';
  return `<section>
    <h2>The writing</h2>
    <div class="grid2">
      <div>
        <h3>Reading ease (Flesch): ${r.fleschEase}</h3>
        ${gauge(r.fleschEase, 0, 100, ['hard', 'easy'])}
        <div class="note">${easeWord(r.fleschEase)}</div>
        <h3>Grade level</h3>
        ${kv('Flesch-Kincaid grade', String(r.fkGrade), 'US school grade needed to follow the text')}
        ${kv('Gunning fog', String(r.fog))}
        ${kv('Words per sentence', String(r.avgSentenceWords))}
        ${kv('Letters per word', String(r.avgWordLetters))}
        ${kv('Words per paragraph', String(d.avgParagraphWords))}
      </div>
      <div>
        <h3>Sentence lengths (words)</h3>
        ${histogram(d.sentenceLengths, ['1–10', '11–20', '21–30', '31–40', '41+'])}
        ${kv('Long sentences (over 30 words)', `${Math.round(d.longSentenceShare * 100)}%`)}
        ${kv('Passive-looking sentences', `${Math.round(d.passiveShare * 100)}%`, 'A form of "to be" followed by a past participle; a rough heuristic')}
        ${kv('Hedging words per 1,000', String(d.hedgesPer1000), 'may, might, could, suggests, likely, …')}
        ${kv('Vocabulary variety', d.lexicalDiversity.toFixed(2), 'Moving-average type-token ratio over 100-word windows (0–1)')}
      </div>
    </div>
    ${longest}
    ${terms}
  </section>`;
}

function disclosureText(s: StatsResponse): string {
  const totalWords = sum(s.authors.map((a) => a.finalWords));
  const aiAuthors = s.authors.filter((a) => a.kind === 'ai' && !a.unknown && !fromTemplate(a) && (a.finalWords > 0 || a.insertedWords > 0));
  if (!aiAuthors.length || !totalWords) {
    return 'No AI-assisted edits were recorded in this document’s QWrite version history.';
  }
  const aiWords = sum(aiAuthors.map((a) => a.finalWords));
  const aiDrafted = sum(aiAuthors.map((a) => a.draftedWords));
  const names = aiAuthors.map((a) => a.name).join(', ');
  const aiShare = pct(aiWords, totalWords);
  const roleDesc = aiDrafted > aiWords * 0.6 ? 'drafting and editing' : aiShare <= 15 ? 'copyediting and minor revisions' : 'editing and partial drafting';
  const accepted = sum(aiAuthors.map((a) => a.accepted));
  const rejected = sum(aiAuthors.map((a) => a.rejected));
  const reviewClause = accepted + rejected > 0 ? ` Across recorded review actions, ${fmt(accepted)} AI change(s) were accepted and ${fmt(rejected)} rejected.` : '';
  return `AI tools (${names}) were used for ${roleDesc}, accounting for approximately ${aiShare}% (${fmt(aiWords)} of ${fmt(totalWords)} words) of the surviving text as recorded in QWrite’s version history.${reviewClause} All AI suggestions were reviewed by the author(s).`;
}

function transparency(s: StatsResponse): string {
  const g = s.integrity;
  if (!g) return '';
  const totalChars = g.charsTyped + g.charsPasted;
  const inputSummary =
    totalChars > 0
      ? `${pct(g.charsTyped, totalChars)}% typed in editor (${fmt(g.charsTyped)} chars) · ${pct(g.charsPasted, totalChars)}% pasted (${fmt(g.charsPasted)} chars across ${fmt(g.pasteCount)} paste${g.pasteCount === 1 ? '' : 's'})`
      : 'No editor typing/paste telemetry recorded yet';
  const chainLabel =
    g.reviewLog.total === 0
      ? 'No review decisions logged yet'
      : g.reviewLog.valid
        ? `Intact (${fmt(g.reviewLog.hashed)} hash-chained${g.reviewLog.legacy ? `, ${fmt(g.reviewLog.legacy)} pre-chain` : ''})`
        : `Chain mismatch at line(s) ${g.reviewLog.brokenAt.join(', ')}`;
  const notes: string[] = [];
  if (g.overrideCommits > 0) notes.push(`${fmt(g.overrideCommits)} commit(s) re-attributed via .qwrite/attribution.json`);
  if (g.outsideEdits > 0) notes.push(`${fmt(g.outsideEdits)} unattributed outside edit(s)`);
  if (s.origin.words > 0 && !s.origin.author) notes.push(`${fmt(s.origin.words)} pre-existing word(s) already in the file before QWrite history began`);
  return `<section>
    <h2>Process &amp; transparency</h2>
    <p class="note">Self-recorded process transparency from QWrite’s local git history and review log (not cryptographic proof).</p>
    ${kv('Review-log hash chain', chainLabel)}
    ${kv('Recorded editor input', inputSummary)}
    ${notes.length ? kv('Provenance disclosures', notes.join('; ')) : kv('Provenance disclosures', 'None (no attribution overrides or outside edits)')}
    <h3>Suggested AI-use disclosure</h3>
    <blockquote>${esc(disclosureText(s))}</blockquote>
  </section>`;
}

export function renderReport(s: StatsResponse, x: ReportExtras = {}): string {
  const d = s.doc;
  const h = s.history;
  const span = h?.firstDate ? `${fmtDate(h.firstDate)} – ${fmtDate(h.lastDate)}` : '';
  const deck = x.slides;
  const talkWords = deck ? deck.reduce((a, sl) => a + Math.max(sl.notesWords, sl.words), 0) : 0;
  const facts = [
    fact(fmt(d.words), 'Words'),
    deck ? fact(String(deck.length ? deck[deck.length - 1].num : 1), 'Slides') : '',
    deck ? fact(minutes(talkWords / SPEAKING_WPM), 'Talk time (notes, else slide text, at 130 words a minute)') : '',
    deck ? fact(String(deck.filter((sl) => !sl.section && !sl.hasNotes).length), 'Slides without notes') : '',
    deck && deck.some((sl) => sl.over) ? fact(String(deck.filter((sl) => sl.over).length), 'Slides too long') : '',
    !deck && x.pages ? fact(String(x.pages), `Pages${x.pagesOf ? ` (${esc(x.pagesOf)})` : ''}`) : '',
    !deck ? fact(minutes(d.readingMinutes), 'Reading time') : '',
    fact(fmt(d.sentences), 'Sentences'),
    fact(fmt(d.paragraphs), 'Paragraphs'),
    d.wordsIn.abstract ? fact(fmt(d.wordsIn.abstract), 'Abstract words') : '',
    fact(fmt(d.characters), 'Characters'),
    fact(String(d.headings), 'Headings'),
    fact(String(d.figures), 'Figures'),
    fact(String(d.tables), 'Tables'),
    d.equations ? fact(String(d.equations), 'Equations') : '',
    fact(String(d.citations), 'Citations'),
    fact(String(d.citedKeys), 'Sources'),
    d.footnotes ? fact(String(d.footnotes), 'Footnotes') : '',
    d.crossRefs ? fact(String(d.crossRefs), 'Cross-references') : '',
    s.openComments + s.resolvedComments ? fact(`${s.openComments} / ${s.resolvedComments}`, 'Comments open / resolved') : '',
  ].join('');
  const growth = h && h.timeline.length > 1 ? `<section><h2>How it grew</h2>${timelineChart(s)}${h.activity.length ? `<h3>Activity</h3>${activityChart(s)}` : ''}</section>` : '';
  const map = s.map.length ? `<section><h2>Authorship map</h2>${authorshipMap(s)}</section>` : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(s.title)} — document statistics</title><style>${CSS}</style></head>
<body><div class="page">
<header>
  <div class="eyebrow">Document statistics</div>
  <h1>${esc(s.title)}</h1>
  <div class="meta">${esc(s.name)}${s.branch ? ` · branch ${esc(s.branch)}` : ''} · ${esc(fmtDate(s.generatedAt))}${h ? ` · ${fmt(h.versions)} recorded versions${span ? `, ${esc(span)}` : ''}` : ''}</div>
</header>
<section><div class="facts">${facts}</div></section>
${contribution(s)}
${growth}
${map}
${deck ? slidesTable(deck) : sectionsTable(s)}
${writing(s)}
${transparency(s)}
</div></body></html>`;
}
