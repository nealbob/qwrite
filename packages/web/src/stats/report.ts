/**
 * The document statistics report as one self-contained HTML page (inline CSS and SVG, no scripts,
 * no external resources): the same string is shown in the dialog, saved as a file and printed, so
 * what you share is exactly what you saw. Pure functions of the StatsResponse.
 */
import type { StatsAuthor, StatsResponse } from '@qwrite/core/types';

export interface ReportExtras {
  /** Pages in the editor's page view, when known. */
  pages?: number;
  /** What the page view previews, e.g. "PDF (A4)". */
  pagesOf?: string;
}

/** The author palette (as styles.css `.qw-col-*`). */
const PALETTE = ['#9b2f8f', '#b35900', '#117733', '#7f7413', '#c0475f', '#0f7c8c'];
export function authorColor(slot: string): string {
  if (slot === 'human') return '#1d5fb8';
  if (slot === 'outside') return '#6b6359';
  if (slot === 'prehistory') return '#a3a9b2';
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

function kindLabel(a: StatsAuthor): string {
  return a.unknown ? 'author not recorded' : a.self ? 'you' : a.kind === 'ai' ? 'AI' : 'co-author';
}

/** Who did what, in words: drafting vs editing, from the words they have in the final text. */
export function roleOf(a: StatsAuthor): string {
  if (a.unknown) return 'already in the file';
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
  return `<svg width="100%" viewBox="0 0 ${W} ${H}" role="img" aria-label="Words changed per ${unit}"><line x1="${L}" x2="${W - 8}" y1="${H - B}" y2="${H - B}" stroke="#c9ced6"/><text x="${L - 6}" y="${14}" text-anchor="end" font-size="10" fill="#667080">${fmt(max)}</text>${bars.join('')}${label(0, 'start')}${rows.length > 1 ? label(rows.length - 1, 'end') : ''}</svg><div class="note">Words added plus words removed, per ${unit}.</div>`;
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
  return `<svg width="100%" viewBox="0 0 ${W} ${y + 4}" role="img" aria-label="Authorship map">${out.join('')}</svg><div class="note">Each strip is a paragraph (or heading, list, table), its length the number of words; colours show who typed each run of the current text.</div>`;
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

/** A draft statement of how the text was written, for journals that ask for AI-use disclosure. */
export function disclosureStatement(s: StatsResponse): string | null {
  const ai = s.authors.filter((a) => a.kind === 'ai' && (a.insertedWords || a.finalWords || a.comments));
  if (!ai.length || !s.history) return null;
  const totalFinal = sum(s.authors.map((a) => a.finalWords));
  const totalDraft = sum(s.authors.map((a) => a.draftedWords));
  const humans = s.authors.filter((a) => a.kind === 'human' && !a.unknown && a.finalWords);
  const unknownFinal = sum(s.authors.filter((a) => a.unknown).map((a) => a.finalWords));
  const humanFinal = sum(humans.map((a) => a.finalWords));
  const aiFinal = sum(ai.map((a) => a.finalWords));
  const aiDraft = sum(ai.map((a) => a.draftedWords));
  const names = ai.map((a) => a.name).join(', ');
  const accepted = sum(ai.map((a) => a.accepted));
  const rejected = sum(ai.map((a) => a.rejected));
  const parts = [
    `This document was written in QWrite, which records every version and who made it.`,
    `${humans.length > 1 ? 'The human authors' : humans.length ? (humans[0].self ? 'The author' : humans[0].name) : 'The authors'} wrote ${pct(humanFinal, totalFinal)}% of the words in the final text; AI assistance (${names}) accounts for ${pct(aiFinal, totalFinal)}%.`,
    ...(unknownFinal ? [`The remaining ${pct(unknownFinal, totalFinal)}% was already in the file when QWrite's record began, and who wrote it is not recorded.`] : []),
    `Counting each sentence for whoever first drafted it, ${pct(aiDraft, totalDraft)}% of the text originated with AI.`,
  ];
  const roles = ai.filter((a) => a.finalWords).map((a) => `${a.name}'s surviving contributions were ${roleOf(a)}`);
  if (roles.length) parts.push(roles.join('; ') + '.');
  if (accepted + rejected) parts.push(`AI-proposed changes were reviewed individually by the author${humans.length > 1 ? 's' : ''}: ${accepted} accepted and ${rejected} rejected.`);
  parts.push('The authors take full responsibility for the content.');
  return parts.join(' ');
}

/** A short plain-text summary (for pasting into an email or chat). */
export function textSummary(s: StatsResponse, x: ReportExtras = {}): string {
  const d = s.doc;
  const lines = [
    `${s.title} — document statistics (${fmtDate(s.generatedAt)})`,
    '',
    `Words: ${fmt(d.words)}${d.wordsIn.abstract ? ` (abstract ${fmt(d.wordsIn.abstract)})` : ''}${x.pages ? ` · Pages: ${x.pages}${x.pagesOf ? ` (${x.pagesOf} preview)` : ''}` : ''} · Reading time: ${minutes(d.readingMinutes)}`,
    `Sentences: ${fmt(d.sentences)} · Paragraphs: ${fmt(d.paragraphs)} · Figures: ${d.figures} · Tables: ${d.tables} · Equations: ${d.equations} · Citations: ${d.citations} (${d.citedKeys} sources)`,
    `Readability: Flesch ${d.readability.fleschEase} (${easeWord(d.readability.fleschEase)}), grade ${d.readability.fkGrade}, ${d.readability.avgSentenceWords} words per sentence`,
  ];
  if (s.history && s.authors.length) {
    const tf = sum(s.authors.map((a) => a.finalWords));
    const td = sum(s.authors.map((a) => a.draftedWords));
    const te = sum(s.authors.map((a) => a.insertedWords + a.deletedWords));
    lines.push('', `Contribution (${s.history.versions} recorded versions${s.history.firstDate ? `, ${fmtDate(s.history.firstDate)} – ${fmtDate(s.history.lastDate)}` : ''}):`);
    for (const a of s.authors) {
      if (!a.finalWords && !a.insertedWords && !a.deletedWords) continue;
      lines.push(`- ${a.name} (${kindLabel(a)}): ${pct(a.finalWords, tf)}% of final words, ${pct(a.draftedWords, td)}% of drafted text, ${pct(a.insertedWords + a.deletedWords, te)}% of all edits; ${roleOf(a)}${a.accepted + a.rejected ? `; ${a.accepted} changes accepted, ${a.rejected} rejected` : ''}`);
    }
  }
  const st = disclosureStatement(s);
  if (st) lines.push('', 'Draft AI-use statement:', st);
  return lines.join('\n');
}

// ---------------------------------------------------------------- the page

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #f1f3f5; color: #1d2026; font: 14px/1.5 'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif; }
.page { max-width: 820px; margin: 0 auto; padding: 28px 28px 40px; background: #fff; min-height: 100vh; }
header { border-bottom: 1px solid #dde1e6; padding-bottom: 14px; margin-bottom: 8px; }
.eyebrow { text-transform: uppercase; letter-spacing: .08em; font-size: 11px; color: #667080; font-weight: 600; }
h1 { font: 600 26px/1.25 'Charter', 'Sitka Text', Cambria, Georgia, serif; margin: 4px 0 6px; }
h2 { font-size: 17px; margin: 30px 0 4px; padding-top: 6px; }
h3 { font-size: 13px; margin: 16px 0 6px; color: #3a3f47; }
.meta { color: #667080; font-size: 12.5px; }
.lede { color: #3a3f47; margin: 2px 0 12px; font-size: 13px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); gap: 8px; margin-top: 12px; }
.tile { border: 1px solid #ebedf0; border-radius: 8px; padding: 9px 11px; background: #fafbfc; }
.tile b { display: block; font-size: 20px; font-weight: 650; line-height: 1.2; }
.tile span { font-size: 11.5px; color: #667080; }
.tile.big { grid-column: span 2; background: #f3f6fc; border-color: #dce5f5; }
.tile.big b { font-size: 28px; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 8px 0 4px; font-size: 13px; }
.legend i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 6px; vertical-align: -1px; }
.legend em { color: #667080; font-style: normal; font-size: 11.5px; margin-left: 4px; }
.measure { display: grid; grid-template-columns: 150px 1fr; gap: 4px 14px; align-items: center; margin: 10px 0; }
.measure .name { font-weight: 600; font-size: 13px; }
.measure .why { grid-column: 2; font-size: 11.5px; color: #667080; margin-top: -2px; }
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
.statement { background: #f8f5fb; border: 1px solid #eadff0; border-radius: 8px; padding: 12px 14px; font-size: 13px; }
.note { font-size: 11.5px; color: #667080; margin-top: 4px; }
.method { font-size: 12px; color: #3a3f47; }
.method li { margin: 3px 0; }
.warn { background: #fff8e6; border: 1px solid #f2dfa7; border-radius: 6px; padding: 6px 10px; font-size: 12px; margin: 8px 0; }
footer { margin-top: 30px; border-top: 1px solid #dde1e6; padding-top: 10px; font-size: 11px; color: #667080; }
section { break-inside: avoid; }
@media print { body { background: #fff; } .page { padding: 0; max-width: none; } h2 { break-after: avoid; } }
@media (max-width: 640px) { .grid2 { grid-template-columns: 1fr; } .measure { grid-template-columns: 1fr; } .measure .why { grid-column: 1; } }
`;

function tile(value: string, label: string, big = false): string {
  return `<div class="tile${big ? ' big' : ''}"><b>${value}</b><span>${label}</span></div>`;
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
  const unknown = s.authors.find((a) => a.unknown);
  const began = s.history.firstDate ? ` (${fmtDate(s.history.firstDate)})` : '';
  const preNote =
    pre > 0
      ? unknown
        ? `<div class="warn">${fmt(pre)} words were already in the file when QWrite started tracking it${began}. A file carries no author, so they are shown as “${esc(unknown.name)}” until someone says who wrote them.</div>`
        : s.origin.author
          ? `<div class="note">${fmt(pre)} words were already in the file when QWrite started tracking it${began}; credited to ${esc(s.origin.author)} on the author's word.</div>`
          : ''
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
          .join('')}</table><div class="note">Words written by one author and later removed by another (or themselves) — a sign of who revised whom.</div>`
      : '';
  return `<section>
    <h2>Who wrote it</h2>
    <p class="lede">Authorship has more than one honest answer, so here are three. They agree when one person writes alone and diverge when others polish, rewrite or cut.</p>
    <div class="legend">${legend}</div>
    <div class="measure"><div class="name">Words in final text</div>${stackBar(finals, s.authors)}<div class="why">Each word of the current text, credited to whoever typed it. Strict: a one-word fix earns one word.</div></div>
    <div class="measure"><div class="name">Sentences drafted</div>${stackBar(drafts, s.authors)}<div class="why">Each sentence credited whole to whoever first wrote it — unless later edits replaced most of it. Lenient to the first drafter.</div></div>
    <div class="measure"><div class="name">All edits</div>${stackBar(effort, s.authors)}<div class="why">Every word added or removed over the whole history, kept or not: a measure of effort, not of the result.</div></div>
    ${preNote}
    <table>
      <tr><th>Author</th><th>Final words</th><th>Drafted</th><th>Added / removed</th><th title="Share of the words they added that are still in the text">Kept</th><th title="Saves or edits, with the typical size">Edits</th><th>Role</th><th title="Their changes accepted / rejected in review">Review ✓/✗</th><th>Comments</th></tr>
      ${rows}
    </table>
    <div class="note">Role compares an author's surviving words in sentences they drafted with those in other people's sentences. Edits are saves (consecutive autosaves are merged) or AI edits.</div>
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

export function renderReport(s: StatsResponse, x: ReportExtras = {}): string {
  const d = s.doc;
  const h = s.history;
  const span = h?.firstDate ? `${fmtDate(h.firstDate)} – ${fmtDate(h.lastDate)}` : '';
  const tiles = [
    tile(fmt(d.words), 'words', true),
    x.pages ? tile(String(x.pages), `pages${x.pagesOf ? ` (${esc(x.pagesOf)})` : ''}`) : '',
    tile(minutes(d.readingMinutes), 'to read'),
    tile(fmt(d.sentences), 'sentences'),
    tile(fmt(d.paragraphs), 'paragraphs'),
    d.wordsIn.abstract ? tile(fmt(d.wordsIn.abstract), 'words in abstract') : '',
    tile(fmt(d.characters), 'characters'),
    tile(String(d.headings), 'headings'),
    tile(String(d.figures), 'figures'),
    tile(String(d.tables), 'tables'),
    d.equations ? tile(String(d.equations), 'equations') : '',
    tile(`${d.citations}`, `citations (${d.citedKeys} sources)`),
    d.footnotes ? tile(String(d.footnotes), 'footnotes') : '',
    d.crossRefs ? tile(String(d.crossRefs), 'cross-references') : '',
    s.openComments + s.resolvedComments ? tile(`${s.openComments} / ${s.resolvedComments}`, 'comments open / resolved') : '',
  ].join('');
  const breakdown = `<div class="note">Words count paragraphs, headings, lists, captions and footnotes (${fmt(d.wordsIn.body)} body, ${fmt(d.wordsIn.headings)} headings, ${fmt(d.wordsIn.captions)} captions, ${fmt(d.wordsIn.footnotes)} footnotes); not tables (${fmt(d.wordsIn.tables)} words), code, math, citations, the title or the abstract.</div>`;
  const statement = disclosureStatement(s);
  const growth = h && h.timeline.length > 1 ? `<section><h2>How it grew</h2><p class="lede">Length of the document at each recorded version, coloured by who wrote the words present at that point.</p>${timelineChart(s)}${h.activity.length ? `<h3>Activity</h3>${activityChart(s)}` : ''}</section>` : '';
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
<section><div class="tiles">${tiles}</div>${breakdown}</section>
${contribution(s)}
${growth}
${map}
${sectionsTable(s)}
${writing(s)}
${statement ? `<section><h2>Draft AI-use statement</h2><p class="lede">Many journals ask how AI tools were used. A starting point from the record above — check and edit before use.</p><div class="statement">${esc(statement)}</div></section>` : ''}
<section><h2>How these are measured</h2><ul class="method">
  <li>Text measures come from the parsed document (Pandoc), so markup, code, math and citation keys are not words. Readability formulas assume English.</li>
  <li>Authorship walks every version QWrite recorded${s.historyMode === 'side' ? ' on this branch' : ''}, word by word: each word is credited to the version that inserted it, and the deletions are credited to the version that made them. Comment markup is ignored.</li>
  <li>Your consecutive autosaves are merged into one version, so “edits” for a human are editing sessions; each AI edit is its own version.${h?.coarsened ? ' This history was long, so consecutive versions by one author were merged for speed.' : ''}</li>
  <li>Text changed outside QWrite and never attributed is credited to “Outside edit”. Re-attributing a change (Changes ▸ Change author) updates these figures.</li>
</ul></section>
<footer>Made with QWrite from the document’s recorded history. ${esc(s.path)}</footer>
</div></body></html>`;
}
