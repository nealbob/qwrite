/**
 * A deck's slides read from its Markdown text, for the Outline tab in Source mode (the visual outline's pictures
 * need the page view, which only the Visual editor draws). Same rule as page/deck.ts: a slide starts at a heading
 * at or above the slide level, or at a `---` line; text before the first is a slide of its own.
 */
export interface SourceSlide {
  /** Offset of the line that starts the slide. */
  pos: number;
  /** 1-based line number. */
  line: number;
  title: string;
  /** The heading's level (0: a `---` line or the text before the first slide). */
  level: number;
  rule: boolean;
  hasNotes: boolean;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*$/;
const RULE = /^\s{0,3}(?:-\s*){3,}$|^\s{0,3}(?:\*\s*){3,}$|^\s{0,3}(?:_\s*){3,}$/;
const NOTES = /^\s{0,3}:{3,}\s*(?:notes\b|\{[^}]*\.notes\b)/;

/** The text of a heading line: its closing #s and its `{...}` attributes dropped. */
function headingTitle(raw: string): string {
  return raw
    .replace(/\s*\{[^{}]*\}\s*$/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/^#+$/, '')
    .trim();
}

/** Does the text (after the front matter) open with a `::: {.cover}` block (the deck's title slide)? */
export function sourceHasCover(text: string): boolean {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n(---|\.\.\.)[ \t]*(\r?\n|$)/, '');
  const first = body.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  return /^[ \t]*:{3,}[ \t]*(\{[^}\n]*\.cover(?![\w-])[^}\n]*\}|cover)[ \t]*$/.test(first);
}

export function sourceSlides(text: string, level: number): SourceSlide[] {
  const out: SourceSlide[] = [];
  const lines = text.split('\n');
  let pos = 0;
  let i = 0;
  // Front matter.
  if (/^---\s*$/.test(lines[0] ?? '')) {
    for (let j = 1; j < lines.length; j++) {
      if (/^(---|\.\.\.)\s*$/.test(lines[j])) {
        for (let k = 0; k <= j; k++) pos += lines[k].length + 1;
        i = j + 1;
        break;
      }
    }
  }
  let fence: string | null = null;
  let cur: SourceSlide | null = null;
  let prevBlank = true;
  for (; i < lines.length; i++) {
    const ln = lines[i];
    const at = pos;
    pos += ln.length + 1;
    if (fence) {
      if (ln.trim().startsWith(fence)) fence = null;
      continue;
    }
    const f = FENCE.exec(ln);
    if (f) {
      fence = f[1];
      if (!cur) cur = { pos: at, line: i + 1, title: '', level: 0, rule: false, hasNotes: false };
      continue;
    }
    const blank = ln.trim() === '';
    const h = HEADING.exec(ln);
    if (h && h[1].length <= level) {
      cur = { pos: at, line: i + 1, title: headingTitle(h[2] ?? ''), level: h[1].length, rule: false, hasNotes: false };
      out.push(cur);
    } else if (prevBlank && RULE.test(ln)) {
      cur = { pos: at, line: i + 1, title: '', level: 0, rule: true, hasNotes: false };
      out.push(cur);
    } else if (!blank) {
      if (!cur) {
        cur = { pos: at, line: i + 1, title: '', level: 0, rule: false, hasNotes: false };
        out.push(cur);
      }
      if (NOTES.test(ln)) cur.hasNotes = true;
    }
    prevBlank = blank;
  }
  return out;
}

/** Index of the slide holding offset `pos` (-1 before the first). */
export function sourceSlideAt(slides: SourceSlide[], pos: number): number {
  let k = -1;
  for (let i = 0; i < slides.length && slides[i].pos <= pos; i++) k = i;
  return k;
}
