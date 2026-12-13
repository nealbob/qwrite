/**
 * Document statistics (pure, no I/O): what the text is (counts, readability,
 * structure) and who wrote it (authorship over the whole version history).
 *
 * Two inputs, two functions:
 *  - `documentStats(blocks, meta)` reads the Pandoc AST of each top-level
 *    block, so markup, code, math and citations are never counted as words.
 *  - `historyStats(versions)` walks every version of the document (oldest
 *    first, texts with comment markup already removed) and keeps, for every
 *    live token, the version that inserted it. It reports several measures of
 *    contribution, because "who wrote this" has more than one honest answer:
 *      * final: words of the current text, credited to whoever typed them
 *        (word-level blame: strict; a one-word fix earns one word);
 *      * drafted: each sentence of the current text credited whole to the
 *        author who first wrote it, unless later edits replaced most of it
 *        (then to whoever wrote most of it): lenient to the first drafter;
 *      * effort: words inserted plus words deleted over the whole history,
 *        whether or not they survived;
 *      * kept: the share of an author's inserted words still in the text;
 *      * role: of the words an author has in the current text, how many sit
 *        in sentences they drafted (drafting) vs in others' (editing).
 */
import { splitBlocks } from './blocks.js';
import { diffRuns, Interner } from './diff.js';
import { diffKey, tokenizeForDiff } from './tokens.js';
import { isSelf, type AuthorKind, type PandocBlock, type PandocInline, type Version } from './types.js';

// ===========================================================================
// Text measures
// ===========================================================================

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu;

/** Words as the status bar counts them. */
export function countWords(text: string): number {
  return text.match(WORD_RE)?.length ?? 0;
}

function wordsOf(text: string): string[] {
  return text.match(WORD_RE) ?? [];
}

/** Abbreviations that end with a full stop but do not end a sentence. */
const ABBREV = new Set([
  'e.g', 'i.e', 'etc', 'al', 'cf', 'vs', 'fig', 'figs', 'eq', 'eqs', 'tab', 'sec', 'no', 'nos', 'vol', 'pp', 'p', 'ch',
  'dr', 'mr', 'mrs', 'ms', 'prof', 'st', 'jr', 'sr', 'approx', 'ca', 'resp', 'viz', 'n.b', 'u.s', 'u.k', 'jan', 'feb',
  'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'inc', 'ltd', 'co', 'corp',
]);

/** Split prose into sentences (English-oriented heuristics: abbreviations, initials, decimals). */
export function splitSentences(text: string): string[] {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return [];
  const out: string[] = [];
  let start = 0;
  const re = /[.!?]+["'”’)\]]*(?=\s+|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) {
    const end = m.index + m[0].length;
    const before = t.slice(start, m.index);
    const rawLast = (/(\S+)$/.exec(before)?.[1] ?? '').replace(/^[("'“‘[]+/, '');
    const lastWord = rawLast.toLowerCase();
    const next = t.slice(end).trimStart();
    if (m[0][0] === '.') {
      if (ABBREV.has(lastWord) || ABBREV.has(lastWord.replace(/\.$/, ''))) continue;
      if (/^\p{Lu}$/u.test(rawLast)) continue; // an initial: "J. Smith"
      if (next && /^[\p{Ll}]/u.test(next)) continue; // lower case follows: probably not a sentence end
    }
    out.push(t.slice(start, end).trim());
    start = end;
  }
  const rest = t.slice(start).trim();
  if (rest) out.push(rest);
  return out.filter((s) => countWords(s) > 0);
}

/** Syllables in an English word (heuristic: vowel groups, silent e, common endings). */
export function syllables(word: string): number {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return /\d/.test(word) ? 1 : 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups?.length ?? 1);
}

const PASSIVE_RE =
  /\b(?:am|is|are|was|were|be|been|being)\s+(?:\w+ly\s+)?(?:\w+ed|known|shown|given|taken|made|seen|found|done|written|built|chosen|driven|drawn|held|kept|left|paid|put|set|told|thought|brought|bought|caught|taught|understood|undertaken|won|run|begun|grown|thrown|spent|sent|meant|lost|led|read|said|sold|felt|cut|hidden|broken|spoken|stolen|frozen)\b/i;

const HEDGES = ['may', 'might', 'could', 'perhaps', 'possibly', 'likely', 'unlikely', 'suggest', 'suggests', 'appear', 'appears', 'seem', 'seems', 'somewhat', 'arguably', 'potentially', 'relatively', 'generally', 'approximately'];

const STOP = new Set(
  (
    'a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves ' +
    'however thus therefore although though whereas whether within without across among upon may might must shall one two three also using used use based given per et al well much many'
  ).split(' '),
);

export interface ReadabilityStats {
  words: number;
  sentences: number;
  syllables: number;
  /** Words of three or more syllables. */
  complexWords: number;
  /** Flesch Reading Ease (higher is easier; 30-50 is typical of academic prose). */
  fleschEase: number;
  /** Flesch-Kincaid grade level. */
  fkGrade: number;
  /** Gunning fog index. */
  fog: number;
  avgSentenceWords: number;
  avgWordLetters: number;
}

function readability(sentences: string[]): ReadabilityStats {
  let words = 0;
  let syl = 0;
  let complex = 0;
  let letters = 0;
  for (const s of sentences)
    for (const w of wordsOf(s)) {
      words++;
      const n = syllables(w);
      syl += n;
      if (n >= 3 && !/(?:ed|es|ing)$/i.test(w) && !/^\p{Lu}/u.test(w)) complex++;
      letters += w.replace(/[^\p{L}\p{N}]/gu, '').length;
    }
  const n = sentences.length || 1;
  const wps = words / n;
  const spw = words ? syl / words : 0;
  return {
    words,
    sentences: sentences.length,
    syllables: syl,
    complexWords: complex,
    fleschEase: words ? round1(206.835 - 1.015 * wps - 84.6 * spw) : 0,
    fkGrade: words ? round1(0.39 * wps + 11.8 * spw - 15.59) : 0,
    fog: words ? round1(0.4 * (wps + (100 * complex) / words)) : 0,
    avgSentenceWords: round1(wps),
    avgWordLetters: words ? round1(letters / words) : 0,
  };
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

/** Moving-average type-token ratio over a window of `w` words (length-independent lexical diversity). */
function mattr(words: string[], w = 100): number {
  if (words.length === 0) return 0;
  if (words.length <= w) return round2(new Set(words).size / words.length);
  const counts = new Map<string, number>();
  for (let i = 0; i < w; i++) counts.set(words[i], (counts.get(words[i]) ?? 0) + 1);
  let sum = counts.size;
  let n = 1;
  for (let i = w; i < words.length; i++) {
    const out = words[i - w];
    const c = counts.get(out)! - 1;
    if (c === 0) counts.delete(out);
    else counts.set(out, c);
    counts.set(words[i], (counts.get(words[i]) ?? 0) + 1);
    sum += counts.size;
    n++;
  }
  return round2(sum / n / w);
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

// ===========================================================================
// documentStats: the Pandoc AST of the current text
// ===========================================================================

/** A top-level block as the server holds it: offsets into the file text and its AST. */
export interface StatsBlock {
  start: number;
  end: number;
  kind: string;
  ast: PandocBlock[] | null;
}

export interface SectionStats {
  title: string;
  level: number;
  /** Offsets into the file text: from the heading to the next section. */
  start: number;
  end: number;
  words: number;
  sentences: number;
  avgSentenceWords: number;
  fkGrade: number;
  fleschEase: number;
}

export interface DocumentStats {
  /** Body words: paragraphs, headings, lists, quotes, captions, footnotes, table notes (not tables, code, math or citations). */
  words: number;
  /** Characters of that text with and without spaces. */
  characters: number;
  charactersNoSpaces: number;
  wordsIn: { body: number; headings: number; captions: number; footnotes: number; tables: number; abstract: number; title: number };
  paragraphs: number;
  sentences: number;
  headings: number;
  figures: number;
  tables: number;
  equations: number;
  inlineMath: number;
  codeBlocks: number;
  footnotes: number;
  /** Citations (each cited key once per citation) and distinct keys. Cross-references are counted apart. */
  citations: number;
  citedKeys: number;
  crossRefs: number;
  links: number;
  readability: ReadabilityStats;
  /** Moving-average type-token ratio (0-1). */
  lexicalDiversity: number;
  /** Share of sentences that look passive (be + participle). */
  passiveShare: number;
  /** Share of sentences over 30 words. */
  longSentenceShare: number;
  /** Hedging words per 1,000 words. */
  hedgesPer1000: number;
  /** Sentence lengths in buckets: 1-10, 11-20, 21-30, 31-40, 41+ words. */
  sentenceLengths: number[];
  avgParagraphWords: number;
  longestSentence: { words: number; text: string } | null;
  /** Most frequent content words. */
  topTerms: Array<{ term: string; count: number }>;
  /** Minutes, at 238 words a minute (reading) and 150 (speaking). */
  readingMinutes: number;
  speakingMinutes: number;
  sections: SectionStats[];
}

const XREF_RE = /^(?:fig|tbl|sec|eq|lst|thm|lem|cor|prp|cnj|def|exm|exr|sol|rem|alg|apx)-/;
const SHORTCODE_RE = /\{\{<[\s\S]*?>\}\}/g;

interface Unit {
  kind: 'body' | 'heading' | 'caption' | 'footnote' | 'table';
  text: string;
  section: number;
}

interface Walk {
  units: Unit[];
  section: number;
  cites: number;
  keys: Set<string>;
  xrefs: number;
  images: number;
  tables: number;
  equations: number;
  inlineMath: number;
  code: number;
  notes: number;
  links: number;
  headings: number;
}

function inlineText(inls: PandocInline[] | undefined, w: Walk): string {
  if (!Array.isArray(inls)) return '';
  let s = '';
  for (const x of inls) {
    switch (x.t) {
      case 'Str':
        s += x.c;
        break;
      case 'Space':
      case 'SoftBreak':
      case 'LineBreak':
        s += ' ';
        break;
      case 'Emph':
      case 'Strong':
      case 'Underline':
      case 'Strikeout':
      case 'Superscript':
      case 'Subscript':
      case 'SmallCaps':
        s += inlineText(x.c, w);
        break;
      case 'Quoted':
        s += '"' + inlineText(x.c[1], w) + '"';
        break;
      case 'Span':
        s += inlineText(x.c[1], w);
        break;
      case 'Link':
        w.links++;
        s += inlineText(x.c[1], w);
        break;
      case 'Code':
        s += x.c[1];
        break;
      case 'Math':
        if (x.c[0]?.t === 'DisplayMath') w.equations++;
        else w.inlineMath++;
        s += ' ';
        break;
      case 'Cite': {
        for (const c of x.c[0] ?? []) {
          const id = String(c.citationId ?? '');
          if (XREF_RE.test(id)) w.xrefs++;
          else {
            w.cites++;
            w.keys.add(id);
          }
        }
        s += ' ';
        break;
      }
      case 'Image':
        w.images++;
        {
          const cap = cleanText(inlineText(x.c[1], w));
          if (cap) w.units.push({ kind: 'caption', text: cap, section: w.section });
        }
        break;
      case 'Note':
        w.notes++;
        for (const b of x.c ?? []) walkBlock(b, w, 'footnote');
        s += ' ';
        break;
      default:
        break; // RawInline and unknowns
    }
  }
  return s;
}

function cleanText(s: string): string {
  return s.replace(SHORTCODE_RE, ' ').replace(/\s+/g, ' ').trim();
}

function pushText(w: Walk, kind: Unit['kind'], inls: PandocInline[]) {
  const text = cleanText(inlineText(inls, w));
  if (text) w.units.push({ kind, text, section: w.section });
}

function walkBlocks(bs: PandocBlock[] | undefined, w: Walk, kind: Unit['kind']) {
  for (const b of bs ?? []) walkBlock(b, w, kind);
}

function walkBlock(b: PandocBlock, w: Walk, kind: Unit['kind']): void {
  switch (b.t) {
    case 'Para':
    case 'Plain':
      pushText(w, kind, b.c);
      break;
    case 'Header':
      w.headings++;
      pushText(w, 'heading', b.c[2]);
      break;
    case 'BlockQuote':
      walkBlocks(b.c, w, kind);
      break;
    case 'BulletList':
      for (const item of b.c ?? []) walkBlocks(item, w, kind);
      break;
    case 'OrderedList':
      for (const item of b.c?.[1] ?? []) walkBlocks(item, w, kind);
      break;
    case 'DefinitionList':
      for (const [term, defs] of b.c ?? []) {
        pushText(w, kind, term);
        for (const d of defs ?? []) walkBlocks(d, w, kind);
      }
      break;
    case 'LineBlock':
      for (const line of b.c ?? []) pushText(w, kind, line);
      break;
    case 'Div': {
      const [id, classes] = b.c[0] ?? ['', []];
      if (id === 'refs') break;
      walkBlocks(b.c[1], w, (classes as string[]).includes('table-note') ? 'caption' : kind);
      break;
    }
    case 'Figure':
      walkBlocks(b.c?.[1]?.[1], w, 'caption');
      walkBlocks(b.c?.[2], w, kind);
      break;
    case 'Table': {
      w.tables++;
      walkBlocks(b.c?.[1]?.[1], w, 'caption');
      const rows: any[] = [...(b.c?.[3]?.[1] ?? [])];
      for (const body of b.c?.[4] ?? []) rows.push(...(body?.[2] ?? []), ...(body?.[3] ?? []));
      rows.push(...(b.c?.[5]?.[1] ?? []));
      for (const row of rows) for (const cell of row?.[1] ?? []) walkBlocks(cell?.[4], w, 'table');
      break;
    }
    case 'CodeBlock':
      w.code++;
      break;
    default:
      break; // RawBlock, HorizontalRule, Null
  }
}

function metaText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(metaText).join(' ');
  if (v && typeof v === 'object') return Object.values(v).map(metaText).join(' ');
  return '';
}

export function documentStats(blocks: StatsBlock[], meta: Record<string, unknown> = {}): DocumentStats {
  const w: Walk = { units: [], section: 0, cites: 0, keys: new Set(), xrefs: 0, images: 0, tables: 0, equations: 0, inlineMath: 0, code: 0, notes: 0, links: 0, headings: 0 };
  // Sections start at the shallowest heading level used (often 1, sometimes 2).
  let top = 9;
  for (const b of blocks) for (const x of b.ast ?? []) if (x.t === 'Header') top = Math.min(top, x.c[0]);
  const sections: Array<{ title: string; level: number; start: number; end: number }> = [];
  const textEnd = blocks.length ? blocks[blocks.length - 1].end : 0;
  for (const b of blocks) {
    if (b.kind === 'yaml') continue;
    const ast = b.ast ?? [];
    const h = ast[0]?.t === 'Header' ? ast[0] : null;
    if (h && h.c[0] <= top) {
      sections.push({ title: cleanText(inlineText(h.c[2], { ...w, units: [] })), level: h.c[0], start: b.start, end: textEnd });
      if (sections.length > 1) sections[sections.length - 2].end = b.start;
      w.section = sections.length;
    } else if (sections.length === 0 && w.section === 0 && ast.length) {
      // text before the first heading: a "front" section
      if (!sections.length) sections.push({ title: '', level: 0, start: b.start, end: textEnd });
      w.section = 1;
    }
    walkBlocks(ast, w, 'body');
  }
  // Re-number: unit.section is 1-based into `sections` (0 = none).
  const prose = w.units.filter((u) => u.kind !== 'table');
  const bodyish = w.units.filter((u) => u.kind === 'body' || u.kind === 'footnote');
  const sentencesByUnit = bodyish.map((u) => splitSentences(u.text));
  const allSentences = sentencesByUnit.flat();
  const rd = readability(allSentences);
  const allWords = prose.flatMap((u) => wordsOf(u.text));
  const lower = bodyish.flatMap((u) => wordsOf(u.text)).map((x) => x.toLowerCase());
  const lens = allSentences.map(countWords);
  const buckets = [0, 0, 0, 0, 0];
  for (const n of lens) buckets[Math.min(4, Math.floor((n - 1) / 10))]++;
  let longest: DocumentStats['longestSentence'] = null;
  for (const s of allSentences) {
    const n = countWords(s);
    if (!longest || n > longest.words) longest = { words: n, text: s.length > 400 ? s.slice(0, 399) + '…' : s };
  }
  const passive = allSentences.filter((s) => PASSIVE_RE.test(s)).length;
  const hedgeSet = new Set(HEDGES);
  const hedges = lower.filter((x) => hedgeSet.has(x)).length;
  const freq = new Map<string, number>();
  for (const x of lower) if (x.length >= 4 && !STOP.has(x) && !/^\d/.test(x)) freq.set(x, (freq.get(x) ?? 0) + 1);
  const topTerms = [...freq.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 16)
    .map(([term, count]) => ({ term, count }));
  const sum = (k: Unit['kind']) => w.units.filter((u) => u.kind === k).reduce((n, u) => n + countWords(u.text), 0);
  const bodyText = prose.map((u) => u.text).join(' ');
  const paragraphs = w.units.filter((u) => u.kind === 'body').length;
  const bodyWords = sum('body');
  const abstract = countWords(metaText(meta.abstract));
  const title = countWords(metaText(meta.title)) + countWords(metaText(meta.subtitle));
  const secStats: SectionStats[] = sections.map((s, i) => {
    const units = bodyish.filter((u) => u.section === i + 1);
    const sents = units.flatMap((u) => splitSentences(u.text));
    const r = readability(sents);
    const words = w.units.filter((u) => u.section === i + 1 && u.kind !== 'table').reduce((n, u) => n + countWords(u.text), 0);
    return { ...s, words, sentences: r.sentences, avgSentenceWords: r.avgSentenceWords, fkGrade: r.fkGrade, fleschEase: r.fleschEase };
  });
  return {
    words: allWords.length,
    characters: bodyText.length,
    charactersNoSpaces: bodyText.replace(/\s/g, '').length,
    wordsIn: { body: bodyWords, headings: sum('heading'), captions: sum('caption'), footnotes: sum('footnote'), tables: sum('table'), abstract, title },
    paragraphs,
    sentences: allSentences.length,
    headings: w.headings,
    figures: w.images,
    tables: w.tables,
    equations: w.equations,
    inlineMath: w.inlineMath,
    codeBlocks: w.code,
    footnotes: w.notes,
    citations: w.cites,
    citedKeys: w.keys.size,
    crossRefs: w.xrefs,
    links: w.links,
    readability: rd,
    lexicalDiversity: mattr(lower),
    passiveShare: allSentences.length ? round2(passive / allSentences.length) : 0,
    longSentenceShare: lens.length ? round2(lens.filter((n) => n > 30).length / lens.length) : 0,
    hedgesPer1000: lower.length ? round1((hedges * 1000) / lower.length) : 0,
    sentenceLengths: buckets,
    avgParagraphWords: paragraphs ? round1(bodyWords / paragraphs) : 0,
    longestSentence: longest,
    topTerms,
    readingMinutes: round1(allWords.length / 238),
    speakingMinutes: round1(allWords.length / 150),
    sections: secStats,
  };
}

// ===========================================================================
// historyStats: contribution over the version history
// ===========================================================================

export interface AuthorContribution {
  name: string;
  kind: AuthorKind;
  self: boolean;
  /** Words of the current text this author typed. */
  finalWords: number;
  /** Words of the current text in sentences credited to this author (see module comment). */
  draftedWords: number;
  /** Of finalWords: in sentences this author is credited with (drafting) / in others' sentences (editing). */
  draftingWords: number;
  editingWords: number;
  /** Over the whole history. */
  insertedWords: number;
  deletedWords: number;
  /** Words this author deleted that they had written themselves. */
  selfDeletedWords: number;
  /** finalWords / insertedWords (0-1), or null when they inserted nothing. */
  kept: number | null;
  /** Versions (saves / edits) by this author, not counting the start of the history. */
  edits: number;
  /** Median words changed (inserted + deleted) per edit. */
  medianEditWords: number;
  /** Sentences of the current text containing words by this author. */
  sentencesTouched: number;
  /** Sentences credited to this author: written alone / edited by others / rewritten from someone else's. */
  sentencesSolo: number;
  sentencesEdited: number;
  sentencesRewritten: number;
  firstEdit: string | null;
  lastEdit: string | null;
  /** Distinct calendar days with edits. */
  activeDays: number;
}

export interface HistoryStats {
  authors: AuthorContribution[];
  /** Versions walked (after merging, see `coarsened`). */
  versions: number;
  /** Words already in the first version (text that predates the recorded history), credited to its author. */
  preHistoryWords: number;
  firstDate: string | null;
  lastDate: string | null;
  /** deletions[a][b]: words by author index b deleted by author index a. */
  deletions: number[][];
  /** Length of the document over time, split by the author of the words present. */
  timeline: Array<{ date: string | null; words: number[] }>;
  /** Words changed per day and author (inserted + deleted). */
  activity: Array<{ day: string; words: number[] }>;
  sentences: number;
  /** True when consecutive versions by one author were merged to keep the walk fast. */
  coarsened: boolean;
  /** Every word of the last version: its offset in that text and its author's index. */
  wordPos: Int32Array;
  wordAuthor: Uint16Array;
}

export interface HistoryOptions {
  /** Above this many versions, consecutive versions by the same author are merged. Default 1500. */
  maxVersions?: number;
  /** Timeline points at most. Default 240. */
  maxPoints?: number;
}

const WORDISH = /[\p{L}\p{N}]/u;
const NON_PROSE = new Set(['yaml', 'code', 'math', 'html', 'link-def']);

/**
 * For each token of `text`: whether it is a word of prose. Not words: whole blocks of front matter,
 * code, display math, raw HTML and link definitions; inline, `{…}` attributes and shortcodes, link and
 * image targets `](…)`, citation keys `@key`, inline code and inline math. This keeps the history's
 * counts close to the document word count (which reads the Pandoc AST).
 */
function wordMask(text: string, toks: string[]): Uint8Array {
  const ranges: Array<[number, number]> = [];
  for (const b of splitBlocks(text)) if (NON_PROSE.has(b.kind)) ranges.push([b.start, b.end]);
  const out = new Uint8Array(toks.length);
  let pos = 0;
  let r = 0;
  let brace = 0;
  let paren = 0;
  let tick = false;
  let math = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    while (r < ranges.length && ranges[r][1] <= pos) r++;
    const inRange = r < ranges.length && ranges[r][0] <= pos;
    pos += t.length;
    if (inRange) continue;
    if (/\n\s*\n/.test(t)) {
      brace = paren = 0;
      tick = math = false;
      continue;
    }
    if (t === '`') tick = !tick;
    else if (tick) continue;
    else if (t === '{') brace++;
    else if (t === '}') brace = Math.max(0, brace - 1);
    else if (t === '(' && toks[i - 1] === ']') paren = 1;
    else if (paren && t === '(') paren++;
    else if (paren && t === ')') paren--;
    else if (t === '$') {
      if (math) math = false;
      else if (toks[i + 1] && !/^[\s\d]/.test(toks[i + 1])) math = true;
    } else if (!brace && !paren && !math && WORDISH.test(t) && toks[i - 1] !== '@' && toks[i - 1] !== '#') out[i] = 1;
  }
  return out;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function coarsen(versions: Version[], max: number): { versions: Version[]; coarsened: boolean } {
  if (versions.length <= max) return { versions, coarsened: false };
  // Keep the last version of each run by one author (and the first version).
  const out: Version[] = [versions[0]];
  for (let i = 1; i < versions.length; i++) {
    const next = versions[i + 1];
    if (next && next.author === versions[i].author && i !== versions.length - 1) continue;
    out.push(versions[i]);
  }
  if (out.length <= max) return { versions: out, coarsened: true };
  // Still too many: keep an even sample (first and last always).
  const step = (out.length - 1) / (max - 1);
  const sampled: Version[] = [];
  for (let k = 0; k < max; k++) sampled.push(out[Math.round(k * step)]);
  return { versions: sampled, coarsened: true };
}

export function historyStats(input: Version[], opts: HistoryOptions = {}): HistoryStats {
  const { versions, coarsened } = coarsen(input, opts.maxVersions ?? 1500);
  const maxPoints = opts.maxPoints ?? 240;
  // ---- authors ----
  const names: string[] = [];
  const idxOf = new Map<string, number>();
  const verAuthor = versions.map((v) => {
    let i = idxOf.get(v.author);
    if (i === undefined) {
      i = names.length;
      names.push(v.author);
      idxOf.set(v.author, i);
    }
    return i;
  });
  const nA = names.length;
  const authorInfo = names.map((n) => {
    const v = versions[verAuthor.indexOf(idxOf.get(n)!)];
    return { kind: v.authorKind, self: isSelf(v) };
  });
  const inserted = new Array<number>(nA).fill(0);
  const deleted = new Array<number>(nA).fill(0);
  const selfDeleted = new Array<number>(nA).fill(0);
  const deletions = names.map(() => new Array<number>(nA).fill(0));
  const editSizes: number[][] = names.map(() => []);
  const days: Array<Set<string>> = names.map(() => new Set());
  const first: Array<string | null> = names.map(() => null);
  const last: Array<string | null> = names.map(() => null);
  const activity = new Map<string, number[]>();
  const timeline: HistoryStats['timeline'] = [];

  const intern = new Interner();
  if (versions.length === 0) {
    return { authors: [], versions: 0, preHistoryWords: 0, firstDate: null, lastDate: null, deletions: [], timeline: [], activity: [], sentences: 0, coarsened, wordPos: new Int32Array(0), wordAuthor: new Uint16Array(0) };
  }
  // ---- walk ----
  let toks = tokenizeForDiff(versions[0].text);
  let ids: number[] = toks.map((t) => intern.id(diffKey(t)));
  let mask = wordMask(versions[0].text, toks);
  let owner: number[] = toks.map(() => 0); // version index that inserted each live token
  const a0 = verAuthor[0];
  let preHistoryWords = 0;
  for (let k = 0; k < mask.length; k++) preHistoryWords += mask[k];
  inserted[a0] += preHistoryWords;
  const snapshot = (date: string | null) => {
    const words = new Array<number>(nA).fill(0);
    for (let k = 0; k < owner.length; k++) if (mask[k]) words[verAuthor[owner[k]]]++;
    timeline.push({ date, words });
  };
  snapshot(versions[0].date ?? null);
  for (let v = 1; v < versions.length; v++) {
    const a = verAuthor[v];
    const nt = tokenizeForDiff(versions[v].text);
    const nid = nt.map((t) => intern.id(diffKey(t)));
    const nmask = wordMask(versions[v].text, nt);
    const runs = diffRuns(ids, nid);
    const nOwner: number[] = new Array(nt.length);
    let ins = 0;
    let del = 0;
    for (const r of runs) {
      if (r.op === 'same') for (let k = 0; k < r.aEnd - r.aStart; k++) nOwner[r.bStart + k] = owner[r.aStart + k];
      else if (r.op === 'del') {
        for (let k = r.aStart; k < r.aEnd; k++) {
          if (!mask[k]) continue;
          const by = verAuthor[owner[k]];
          del++;
          deletions[a][by]++;
          if (by === a) selfDeleted[a]++;
        }
      } else
        for (let j = r.bStart; j < r.bEnd; j++) {
          nOwner[j] = v;
          if (nmask[j]) ins++;
        }
    }
    inserted[a] += ins;
    deleted[a] += del;
    editSizes[a].push(ins + del);
    const date = versions[v].date ?? null;
    if (date) {
      const day = date.slice(0, 10);
      days[a].add(day);
      if (!first[a] || date < first[a]!) first[a] = date;
      if (!last[a] || date > last[a]!) last[a] = date;
      if (ins + del) {
        const row = activity.get(day) ?? new Array<number>(nA).fill(0);
        row[a] += ins + del;
        activity.set(day, row);
      }
    }
    toks = nt;
    ids = nid;
    mask = nmask;
    owner = nOwner;
    snapshot(date);
  }

  // ---- the final text: words, sentences ----
  const finalW = new Array<number>(nA).fill(0);
  const drafted = new Array<number>(nA).fill(0);
  const drafting = new Array<number>(nA).fill(0);
  const editing = new Array<number>(nA).fill(0);
  const touched = new Array<number>(nA).fill(0);
  const solo = new Array<number>(nA).fill(0);
  const edited = new Array<number>(nA).fill(0);
  const rewritten = new Array<number>(nA).fill(0);
  const pos: number[] = [];
  const who: number[] = [];
  let sentences = 0;
  {
    let off = 0;
    let sent: number[] = []; // version indexes of the words of the current sentence
    const close = () => {
      if (!sent.length) return;
      sentences++;
      const per = new Array<number>(nA).fill(0);
      let originV = Infinity;
      for (const v of sent) {
        per[verAuthor[v]]++;
        if (v < originV) originV = v;
      }
      const origin = verAuthor[originV];
      let major = 0;
      for (let i = 1; i < nA; i++) if (per[i] > per[major]) major = i;
      const credited = per[origin] * 2 >= sent.length ? origin : major;
      drafted[credited] += sent.length;
      for (let i = 0; i < nA; i++) {
        if (!per[i]) continue;
        touched[i]++;
        if (i === credited) drafting[i] += per[i];
        else editing[i] += per[i];
      }
      if (per[credited] >= sent.length * 0.95) solo[credited]++;
      else if (credited === origin) edited[credited]++;
      else rewritten[credited]++;
      sent = [];
    };
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k];
      if (mask[k]) {
        finalW[verAuthor[owner[k]]]++;
        pos.push(off);
        who.push(verAuthor[owner[k]]);
        sent.push(owner[k]);
      } else if (/^\s+$/.test(t)) {
        const nl = t.match(/\r\n|\r|\n/g)?.length ?? 0;
        const next = toks[k + 1] ?? '';
        if (nl >= 2 || (nl === 1 && /^[#\-*+|:>]$|^\d+$/.test(next))) close();
      } else if (/^[.!?]$/.test(t) && /^\s/.test(toks[k + 1] ?? ' ')) {
        const prevWord = (toks[k - 1] ?? '').toLowerCase();
        if (!(t === '.' && (ABBREV.has(prevWord) || /^\p{Lu}$/u.test(toks[k - 1] ?? '')))) close();
      }
      off += t.length;
    }
    close();
  }

  // ---- thin the timeline ----
  let points = timeline;
  if (timeline.length > maxPoints) {
    const step = (timeline.length - 1) / (maxPoints - 1);
    points = [];
    for (let k = 0; k < maxPoints; k++) points.push(timeline[Math.round(k * step)]);
  }
  const dates = versions.map((v) => v.date).filter((d): d is string => !!d).sort();
  const authors: AuthorContribution[] = names.map((name, i) => ({
    name,
    kind: authorInfo[i].kind,
    self: authorInfo[i].self,
    finalWords: finalW[i],
    draftedWords: drafted[i],
    draftingWords: drafting[i],
    editingWords: editing[i],
    insertedWords: inserted[i],
    deletedWords: deleted[i],
    selfDeletedWords: selfDeleted[i],
    kept: inserted[i] ? round2(Math.min(1, finalW[i] / inserted[i])) : null,
    edits: editSizes[i].length,
    medianEditWords: median(editSizes[i]),
    sentencesTouched: touched[i],
    sentencesSolo: solo[i],
    sentencesEdited: edited[i],
    sentencesRewritten: rewritten[i],
    firstEdit: first[i],
    lastEdit: last[i],
    activeDays: days[i].size,
  }));
  return {
    authors,
    versions: versions.length,
    preHistoryWords,
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null,
    deletions,
    timeline: points,
    activity: [...activity.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, words]) => ({ day, words })),
    sentences,
    coarsened,
    wordPos: Int32Array.from(pos),
    wordAuthor: Uint16Array.from(who),
  };
}

// ===========================================================================
// GET /api/stats
// ===========================================================================

/** One author in the report: history totals plus colour and review / comment activity. */
export interface StatsAuthor extends Omit<AuthorContribution, 'name' | 'kind' | 'self'> {
  name: string;
  kind: AuthorKind;
  self: boolean;
  /** Colour slot as in AuthorInfo.color: 'human', 'outside', 'c0', 'c1', …; 'prehistory' / 'template' for PRE_HISTORY_AUTHOR / TEMPLATE_AUTHOR. */
  color: string;
  /** PRE_HISTORY_AUTHOR: text that was already in the file when QWrite's history began (a file carries no author). */
  unknown?: boolean;
  /** Their changes the reviewer accepted / rejected (from `.qwrite/review-log.jsonl`). */
  accepted: number;
  rejected: number;
  /** Comment entries written (open and resolved threads). */
  comments: number;
}

/** Process transparency & log integrity summary shown in the Authorship Report (docs/AI_PLAN.md, Phase 5). */
export interface StatsIntegrity {
  reviewLog: { total: number; hashed: number; legacy: number; valid: boolean; brokenAt: number[] };
  charsTyped: number;
  charsPasted: number;
  pasteCount: number;
  overrideCommits: number;
  outsideEdits: number;
}

export interface StatsResponse {
  name: string;
  path: string;
  title: string;
  generatedAt: string;
  /** The user (git user.name). */
  user: string;
  historyMode: 'side' | 'direct';
  branch: string | null;
  doc: DocumentStats;
  /** Null when the history could not be read (`historyError`). */
  history: Omit<HistoryStats, 'authors' | 'wordPos' | 'wordAuthor'> | null;
  historyError?: string;
  /** Authors in the history's order (indexes match `deletions`, `timeline`, `activity`, `sectionWords`, `map`). */
  authors: StatsAuthor[];
  /** Words of each section (doc.sections order) by author index. */
  sectionWords: number[][];
  /** The authorship map: one row per top-level block with words, as runs of [author index, words]. */
  map: Array<{ kind: string; label?: string; section: number; runs: Array<[number, number]> }>;
  openComments: number;
  resolvedComments: number;
  /** The text that was in the file when QWrite's history began (see GET /api/origin). */
  origin: { sha: string | null; words: number; author: string | null };
  /** Process transparency signals (review-log hash chain, typed vs. pasted counts, attribution overrides). */
  integrity?: StatsIntegrity;
}
