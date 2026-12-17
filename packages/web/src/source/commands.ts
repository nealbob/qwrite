/**
 * Source-mode formatting commands: pure functions from a CodeMirror
 * EditorState to a TransactionSpec (or null when nothing applies). The toolbar
 * dispatches the spec on the live view; tests apply it to a bare state.
 */
import { EditorSelection, type ChangeSpec, type EditorState, type SelectionRange, type TransactionSpec } from '@codemirror/state';

export type SourceCommand = (state: EditorState) => TransactionSpec | null;

// ---------------------------------------------------------------------------
// Inline wrapping: **bold**, *italic*, ~~strike~~, `code`, ~sub~, ^sup^, [u]{.underline}

export const MARKERS = {
  bold: ['**', '**'],
  italic: ['*', '*'],
  strike: ['~~', '~~'],
  code: ['`', '`'],
  sub: ['~', '~'],
  sup: ['^', '^'],
  underline: ['[', ']{.underline}'],
} as const;
export type InlineKind = keyof typeof MARKERS;

const WORD = /[\p{L}\p{N}_]/u;

/** Is the marker at `at` part of a longer run of the same character (so `*` inside `**`)? */
function partOfRun(text: string, at: number, len: number, ch: string): boolean {
  return text[at - 1] === ch || text[at + len] === ch;
}

/**
 * Wrap the selection in `open`/`close`, or unwrap it when it is already
 * wrapped (markers just outside the selection, or the selection includes
 * them). With an empty selection the word under the cursor is used; with the
 * cursor outside a word an empty pair is inserted and the cursor placed
 * between the markers (or the pair is removed again when the cursor sits in
 * one).
 */
export function wrapInline(kind: InlineKind): SourceCommand {
  const [open, close] = MARKERS[kind];
  const single = open.length === 1 && open === close; // `*`, `~`, `^`, `` ` ``: must not be part of `**` / `~~`
  return (state) => {
    const doc = state.doc;
    const text = doc.toString();
    const tr = state.changeByRange((range) => {
      let { from, to } = range;
      if (range.empty) {
        const line = doc.lineAt(from);
        let a = from - line.from;
        let b = a;
        while (a > 0 && WORD.test(line.text[a - 1])) a--;
        while (b < line.text.length && WORD.test(line.text[b])) b++;
        if (b > a) {
          from = line.from + a;
          to = line.from + b;
        }
      }
      const isRun = (at: number, len: number) => single && open !== '`' && partOfRun(text, at, len, open[0]);
      const outsideOpen = text.slice(from - open.length, from) === open && !isRun(from - open.length, open.length);
      const outsideClose = text.slice(to, to + close.length) === close && !isRun(to, close.length);
      // 1. markers just outside the selection: remove them
      if (outsideOpen && outsideClose) {
        return {
          changes: [
            { from: from - open.length, to: from },
            { from: to, to: to + close.length },
          ],
          range: selectionRange(from - open.length, to - open.length),
        };
      }
      // 2. the selection itself includes the markers
      const inner = text.slice(from, to);
      if (inner.length >= open.length + close.length && inner.startsWith(open) && inner.endsWith(close) && !(single && isRunInside(inner, open[0]))) {
        return {
          changes: [
            { from, to: from + open.length },
            { from: to - close.length, to },
          ],
          range: selectionRange(from, to - open.length - close.length),
        };
      }
      // 3. wrap (empty -> insert a pair and put the cursor inside)
      if (from === to) {
        return { changes: { from, insert: open + close }, range: selectionRange(from + open.length, from + open.length) };
      }
      return {
        changes: [
          { from, insert: open },
          { from: to, insert: close },
        ],
        range: selectionRange(from + open.length, to + open.length),
      };
    });
    return tr;
  };
}

function isRunInside(inner: string, ch: string): boolean {
  return inner.startsWith(ch + ch) || inner.endsWith(ch + ch);
}

function selectionRange(anchor: number, head: number): SelectionRange {
  return EditorSelection.range(anchor, head);
}

// ---------------------------------------------------------------------------
// Line-oriented commands

interface LineSel {
  from: number;
  to: number;
  numbers: number[];
}

/** Wrap the selected lines in `[text]{.tb-title}` or `[text]{.tb-subtitle}` (strips heading hashes / prior title span). */
export function setTitleSpan(cls: 'tb-title' | 'tb-subtitle'): SourceCommand {
  return (state) => {
    const { numbers } = selectedLines(state);
    const changes: ChangeSpec[] = [];
    for (const n of numbers) {
      const line = state.doc.line(n);
      const raw = line.text.trim();
      const body = raw
        .replace(/^#{1,6}\s+/, '')
        .replace(/^\[([\s\S]*)\]\s*\{\.(?:tb|cover)-(?:title|subtitle)\}$/, '$1')
        .trim();
      const next = body ? `[${body}]{.${cls}}` : `[Title]{.${cls}}`;
      changes.push({ from: line.from, to: line.to, insert: next });
    }
    return { changes };
  };
}

/** Line numbers touched by the main selection (a selection ending at a line start excludes that line). */
function selectedLines(state: EditorState): LineSel {
  const { from, to } = state.selection.main;
  const a = state.doc.lineAt(from).number;
  let b = state.doc.lineAt(to).number;
  if (to > from && state.doc.line(b).from === to && b > a) b--;
  const numbers: number[] = [];
  for (let i = a; i <= b; i++) numbers.push(i);
  return { from, to, numbers };
}

const HEADING = /^(#{1,6})[ \t]+/;
const BULLET = /^([ \t]*)([-*+])[ \t]+/;
const ORDERED = /^([ \t]*)(\d+[.)])[ \t]+/;
const QUOTE = /^([ \t]*)>[ \t]?/;

/** The `#` level of the line holding the cursor (0 = none). */
export function headingLevel(state: EditorState): number {
  const m = HEADING.exec(state.doc.lineAt(state.selection.main.head).text);
  return m ? m[1].length : 0;
}

/** Set (1-6) or remove (0) the `#` prefix of the lines in the selection. */
export function setHeading(level: number): SourceCommand {
  return (state) => {
    const changes: ChangeSpec[] = [];
    for (const n of selectedLines(state).numbers) {
      const line = state.doc.line(n);
      if (!line.text.trim() && level > 0 && selectedLines(state).numbers.length > 1) continue;
      const m = HEADING.exec(line.text);
      const prefix = level > 0 ? '#'.repeat(level) + ' ' : '';
      changes.push({ from: line.from, to: line.from + (m ? m[0].length : 0), insert: prefix });
    }
    return changes.length ? { changes, userEvent: 'input.format' } : null;
  };
}

/** Toggle `- ` (bullet) or `1. ` (ordered) on the selected lines; switching list kind replaces the marker. */
export function toggleList(kind: 'bullet' | 'ordered'): SourceCommand {
  return (state) => {
    const re = kind === 'bullet' ? BULLET : ORDERED;
    const other = kind === 'bullet' ? ORDERED : BULLET;
    const lines = selectedLines(state).numbers.map((n) => state.doc.line(n)).filter((l) => l.text.trim());
    if (!lines.length) {
      const l = state.doc.lineAt(state.selection.main.head);
      const ins = kind === 'bullet' ? '- ' : '1. ';
      return { changes: { from: l.from, insert: ins }, selection: { anchor: l.from + ins.length }, userEvent: 'input.format' };
    }
    const all = lines.every((l) => re.test(l.text));
    const changes: ChangeSpec[] = [];
    let i = 1;
    for (const l of lines) {
      const cur = re.exec(l.text) ?? other.exec(l.text);
      const indent = /^[ \t]*/.exec(l.text)![0];
      const from = l.from + indent.length;
      const to = cur ? l.from + cur[0].length : from;
      if (all) changes.push({ from, to });
      else changes.push({ from, to, insert: kind === 'bullet' ? '- ' : `${i++}. ` });
    }
    return { changes, userEvent: 'input.format' };
  };
}

/** Toggle `> ` on the selected lines. */
export function toggleQuote(): SourceCommand {
  return (state) => {
    const lines = selectedLines(state).numbers.map((n) => state.doc.line(n));
    const nonBlank = lines.filter((l) => l.text.trim());
    const target = nonBlank.length ? nonBlank : lines;
    const all = target.every((l) => QUOTE.test(l.text));
    const changes: ChangeSpec[] = [];
    for (const l of target) {
      if (all) {
        const m = QUOTE.exec(l.text)!;
        changes.push({ from: l.from + m[1].length, to: l.from + m[0].length });
      } else changes.push({ from: l.from, insert: '> ' });
    }
    return { changes, userEvent: 'input.format' };
  };
}

/** Indent step for a line: list items nest by their marker width, other lines by two spaces. */
function indentUnit(text: string): number {
  return ORDERED.test(text) ? 3 : 2;
}

export function indent(): SourceCommand {
  return (state) => {
    const changes: ChangeSpec[] = [];
    for (const n of selectedLines(state).numbers) {
      const l = state.doc.line(n);
      if (!l.text.trim()) continue;
      changes.push({ from: l.from, insert: ' '.repeat(indentUnit(l.text)) });
    }
    return changes.length ? { changes, userEvent: 'input.indent' } : null;
  };
}

export function outdent(): SourceCommand {
  return (state) => {
    const changes: ChangeSpec[] = [];
    for (const n of selectedLines(state).numbers) {
      const l = state.doc.line(n);
      if (l.text.startsWith('\t')) {
        changes.push({ from: l.from, to: l.from + 1 });
        continue;
      }
      const lead = /^ */.exec(l.text)![0].length;
      const cut = Math.min(lead, indentUnit(l.text.trimStart()));
      if (cut > 0) changes.push({ from: l.from, to: l.from + cut });
    }
    return changes.length ? { changes, userEvent: 'input.outdent' } : null;
  };
}

// ---------------------------------------------------------------------------
// Link

/** `[selected text](url)`. With no selection the link text is `text` ("link text"). */
export function insertLink(url: string, text = 'link text'): SourceCommand {
  return (state) =>
    state.changeByRange((range) => {
      const label = range.empty ? text : state.sliceDoc(range.from, range.to);
      const out = `[${label}](${url})`;
      return {
        changes: { from: range.from, to: range.to, insert: out },
        range: selectionRange(range.from + 1, range.from + 1 + label.length),
      };
    });
}

// ---------------------------------------------------------------------------
// Inserts

/** Replace the selection with `before + selection + after` (cursor/selection stays on the selection). */
function surround(before: string, after: string, placeholder = ''): SourceCommand {
  return (state) =>
    state.changeByRange((range) => {
      const sel = range.empty ? placeholder : state.sliceDoc(range.from, range.to);
      return {
        changes: { from: range.from, to: range.to, insert: before + sel + after },
        range: selectionRange(range.from + before.length, range.from + before.length + sel.length),
      };
    });
}

/**
 * Insert a block (code block, callout, display math, rule) so that it sits on
 * its own lines separated by blank lines. `body` marks where the cursor goes;
 * if the selection is non-empty its text is used as the block's content.
 */
function block(head: string, tail: string, opts: { content?: string; contentFromSelection?: boolean } = {}): SourceCommand {
  return (state) => {
    const { from, to } = state.selection.main;
    const doc = state.doc;
    const lineA = doc.lineAt(from);
    const lineB = doc.lineAt(to);
    const beforeOnLine = doc.sliceString(lineA.from, from).trim() !== '';
    const afterOnLine = doc.sliceString(to, lineB.to).trim() !== '';
    const prevBlank = lineA.number === 1 || doc.line(lineA.number - 1).text.trim() === '';
    const nextBlank = lineB.number === doc.lines || doc.line(lineB.number + 1).text.trim() === '';
    const pre = beforeOnLine ? '\n\n' : prevBlank ? '' : '\n';
    const post = afterOnLine ? '\n\n' : nextBlank ? '' : '\n';
    const selected = state.sliceDoc(from, to);
    const content = opts.contentFromSelection && selected ? selected : (opts.content ?? '');
    const text = head + content + tail;
    const cursor = from + pre.length + head.length + content.length;
    return {
      changes: { from, to, insert: pre + text + post },
      selection: { anchor: from + pre.length + head.length, head: cursor },
      userEvent: 'input',
    };
  };
}

/**
 * Wrap whole blocks in a fenced div (`::: {.fragment}` ... `:::`): the selected lines, or the paragraph or list
 * holding the cursor (the lines between blank lines), with blank lines around the fences.
 */
export function wrapBlocks(head: string, tail = ':::'): SourceCommand {
  return (state) => {
    const doc = state.doc;
    const { from, to } = state.selection.main;
    let a = doc.lineAt(from);
    let b = doc.lineAt(to);
    if (from === to || a.text.trim() !== '') {
      while (a.number > 1 && doc.line(a.number - 1).text.trim() !== '') a = doc.line(a.number - 1);
      while (b.number < doc.lines && doc.line(b.number + 1).text.trim() !== '') b = doc.line(b.number + 1);
    }
    const body = doc.sliceString(a.from, b.to);
    const pre = a.number > 1 && doc.line(a.number - 1).text.trim() !== '' ? '\n' : '';
    const post = b.number < doc.lines && doc.line(b.number + 1).text.trim() !== '' ? '\n' : '';
    const insert = `${pre}${head}\n${body}${body ? '\n' : ''}${tail}${post}`;
    const anchor = a.from + pre.length + head.length + 1;
    return { changes: { from: a.from, to: b.to, insert }, selection: { anchor: anchor + body.length }, userEvent: 'input' };
  };
}

export const inserts = {
  /** `[@a; @b, p. 3]` */
  citation: (keys: string[], locator = ''): SourceCommand => {
    const raw = `[${keys.map((k) => '@' + k).join('; ')}${locator.trim() ? ', ' + locator.trim() : ''}]`;
    return surround(raw, '');
  },
  /** Some text at the cursor (replacing the selection), e.g. a citation written out. */
  text: (s: string): SourceCommand => surround(s, ''),
  /** `@label` (cross-reference or in-text citation). */
  crossRef: (key: string): SourceCommand => surround('@' + key, ''),
  /** `^[ ]` inline footnote, cursor inside. */
  footnote: (): SourceCommand => surround('^[', ']'),
  mathInline: (): SourceCommand => surround('$', '$'),
  mathDisplay: (): SourceCommand => block('$$\n', '\n$$', { contentFromSelection: true }),
  /** `![Caption](path){#fig-label width="60%"}` */
  figure: (o: { src: string; caption: string; label: string; width: string }): SourceCommand => {
    const label = o.label ? (o.label.startsWith('fig-') ? o.label : `fig-${o.label}`) : '';
    const attrs = [label ? `#${label}` : '', o.width ? `width="${o.width}"` : ''].filter(Boolean).join(' ');
    return surround(`![${o.caption}](${o.src})${attrs ? `{${attrs}}` : ''}`, '');
  },
  callout: (kind: string): SourceCommand => block(`::: {.callout-${kind}}\n`, '\n:::', { contentFromSelection: true }),
  codeBlock: (): SourceCommand => block('```\n', '\n```', { contentFromSelection: true }),
  /** A new slide (`## `) or section (`# `) heading, cursor after the marks. */
  slide: (level: number): SourceCommand => block('#'.repeat(Math.max(1, Math.min(6, level))) + ' ', '', {}),
  /** Two columns: `:::: columns` with two `::: {.column width="50%"}`. */
  columns: (): SourceCommand => block(':::: columns\n\n::: {.column width="50%"}\n', '\n:::\n\n::: {.column width="50%"}\n\n:::\n\n::::', {}),
  /**
   * A deck's cover (its title slide): a `::: {.cover}` block at the top of the text, after the front matter,
   * with the title, subtitle and authors as `{{< meta >}}` fields. The cursor goes to its free-text line.
   */
  cover: (fields: string[]): SourceCommand => (state) => {
    const text = state.doc.toString();
    const fm = /^---\r?\n[\s\S]*?\r?\n(---|\.\.\.)[ \t]*(\r?\n|$)/.exec(text);
    const at = fm ? fm[0].length : 0;
    const cls = (f: string) => (f === 'title' ? 'cover-title' : f === 'subtitle' ? 'cover-subtitle' : 'cover-note');
    const line = (f: string) => `[{{< meta ${f} >}}]{.${cls(f)}}\n\n`;
    const head = '\n::: {.cover}\n' + fields.filter((f) => f !== 'author').map(line).join('');
    const tail = (fields.includes('author') ? '\n\n' + line('author').trimEnd() : '') + '\n:::\n\n';
    const cursor = at + head.length;
    return { changes: { from: at, insert: head + 'Your text' + tail }, selection: { anchor: cursor, head: cursor + 'Your text'.length }, scrollIntoView: true };
  },
  /** Speaker notes: `::: notes`. */
  notes: (): SourceCommand => block('::: notes\n', '\n:::', { contentFromSelection: true }),
  horizontalRule: (): SourceCommand => block('---', '', {}),
  /** `{{< pagebreak >}}` as its own block after the paragraph holding the cursor (blank lines around it, none doubled). */
  pageBreak: (): SourceCommand => (state) => {
    const doc = state.doc;
    let line = doc.lineAt(state.selection.main.head);
    if (line.text.trim() !== '') while (line.number < doc.lines && doc.line(line.number + 1).text.trim() !== '') line = doc.line(line.number + 1);
    const at = line.text.trim() === '' ? line.from : line.to;
    return block('{{< pagebreak >}}', '', {})(state.update({ selection: { anchor: at } }).state);
  },
  /**
   * `::: {#refs}` / `:::` (the reference list goes here) after the paragraph holding the cursor.
   * If the text already has a refs div, its opening fence line is selected instead.
   */
  refsDiv: (): SourceCommand => (state) => {
    const doc = state.doc;
    const existing = /^[ \t]{0,3}:{3,}[ \t]*\{[^}\n]*#refs\b[^}\n]*\}.*$/m.exec(doc.toString());
    if (existing) return { selection: { anchor: existing.index, head: existing.index + existing[0].length }, scrollIntoView: true };
    let line = doc.lineAt(state.selection.main.head);
    if (line.text.trim() !== '') while (line.number < doc.lines && doc.line(line.number + 1).text.trim() !== '') line = doc.line(line.number + 1);
    const at = line.text.trim() === '' ? line.from : line.to;
    return block('::: {#refs}\n:::', '', {})(state.update({ selection: { anchor: at } }).state);
  },
  /** `::: {.toc-here}`: the table of contents goes here (a qwrite template); an existing one is selected. */
  tocDiv: (): SourceCommand => (state) => {
    const doc = state.doc;
    const existing = /^[ \t]{0,3}:{3,}[ \t]*(\{[^}\n]*\.toc-here\b[^}\n]*\}|toc-here)[ \t]*$/m.exec(doc.toString());
    if (existing) return { selection: { anchor: existing.index, head: existing.index + existing[0].length }, scrollIntoView: true };
    let line = doc.lineAt(state.selection.main.head);
    if (line.text.trim() !== '') while (line.number < doc.lines && doc.line(line.number + 1).text.trim() !== '') line = doc.line(line.number + 1);
    const at = line.text.trim() === '' ? line.from : line.to;
    return block('::: {.toc-here}\n:::', '', {})(state.update({ selection: { anchor: at } }).state);
  },
  /** Line block: `| ` in front of every selected line (or one empty `| ` line). */
  lineBlock: (): SourceCommand => (state) => {
    if (state.selection.main.empty) return block('| ', '', {})(state);
    const changes: ChangeSpec[] = selectedLines(state)
      .numbers.map((n) => state.doc.line(n))
      .filter((l) => l.text.trim() && !l.text.startsWith('| '))
      .map((l) => ({ from: l.from, insert: '| ' }));
    return changes.length ? { changes, userEvent: 'input' } : null;
  },
  /** Definition list skeleton: term line, then `:   definition`. */
  definitionList: (): SourceCommand => block('Term\n:   ', 'Definition', { content: '' }),
  /** `{{< meta key >}}` */
  metaField: (key: string): SourceCommand => surround(`{{< meta ${key} >}}`, ''),
  /** A pipe-table skeleton with a Quarto caption line; the first header cell is selected. */
  table: (o: { rows?: number; cols?: number; caption?: string; label?: string } = {}): SourceCommand => {
    const cols = Math.max(1, o.cols ?? 2);
    const rows = Math.max(1, o.rows ?? 2);
    const names = Array.from({ length: cols }, (_x, i) => `Column ${i + 1}`);
    const w = names.map((n) => n.length);
    const line = (cells: string[]) => '| ' + cells.map((c, i) => c.padEnd(w[i])).join(' | ') + ' |';
    const label = (o.label ?? 'tbl-label').trim().replace(/^#/, '');
    const lbl = label ? (label.startsWith('tbl-') ? label : `tbl-${label}`) : '';
    const body = [
      line(names),
      '|' + w.map((x) => '-'.repeat(x + 2)).join('|') + '|',
      ...Array.from({ length: Math.max(0, rows - 1) }, () => line(names.map(() => ''))),
      '',
      `: ${o.caption?.trim() || 'Caption'}${lbl ? ` {#${lbl}}` : ''}`,
    ].join('\n');
    const head = '| ';
    return block(head, body.slice(head.length), { content: '' });
  },
};

// ---------------------------------------------------------------------------
// Paragraph styles: unnumbered headings, table notes (`::: {.table-note}`)

const HEAD_LINE = /^(#{1,6})[ \t]+(.*?)([ \t]*\{([^{}]*)\})?[ \t]*$/;

/** Attribute words of `{#id .class key="v"}` content (quoted values kept whole). */
function attrWords(s: string): string[] {
  return s.match(/(?:[^\s"]+(?:"[^"]*")?)+/g) ?? [];
}

const isAttrBlock = (inner: string) => {
  const w = attrWords(inner);
  return w.length > 0 && w.every((x) => /^[#.]\S|^-$|^[\w-]+=/.test(x));
};

/** A heading line's trailing `{...}` attribute: offsets within the line, or null. */
function headingAttr(text: string): { level: number; start: number; end: number; inner: string; innerStart: number } | null {
  const m = HEAD_LINE.exec(text);
  if (!m || m[3] === undefined || !isAttrBlock(m[4])) return null;
  const start = m[1].length + (/^[ \t]+/.exec(text.slice(m[1].length))![0].length) + m[2].length;
  const open = text.indexOf('{', start);
  return { level: m[1].length, start, end: start + m[3].length, inner: m[4], innerStart: open + 1 };
}

/** Heading level (0 = none) and whether the heading is `.unnumbered` (or `{-}`) on the cursor line. */
export function headingInfo(state: EditorState): { level: number; unnumbered: boolean } {
  const text = state.doc.lineAt(state.selection.main.head).text;
  const level = headingLevel(state);
  if (!level) return { level: 0, unnumbered: false };
  const a = headingAttr(text);
  return { level, unnumbered: !!a && attrWords(a.inner).some((w) => w === '.unnumbered' || w === '-') };
}

/**
 * Set the `#` level (1-6) of the selected lines and add or remove `.unnumbered` in the trailing
 * attribute: `{#sec-x}` -> `{#sec-x .unnumbered}`, none -> `{.unnumbered}`; removing it drops `{-}`
 * too, and an attribute left empty. The id, other classes and key-values are kept.
 */
export function setHeadingStyle(level: number, unnumbered: boolean): SourceCommand {
  return (state) => {
    const base = setHeading(level)(state);
    if (!base || level <= 0) return base;
    const changes: ChangeSpec[] = Array.isArray(base.changes) ? [...(base.changes as ChangeSpec[])] : base.changes ? [base.changes] : [];
    const sel = selectedLines(state).numbers;
    for (const n of sel) {
      const line = state.doc.line(n);
      if (!line.text.trim() && sel.length > 1) continue;
      const a = headingAttr(line.text);
      const words = a ? attrWords(a.inner) : [];
      const has = words.some((w) => w === '.unnumbered' || w === '-');
      if (unnumbered === has) continue;
      if (unnumbered) {
        if (a) {
          const at = line.from + a.end - 1; // before the closing brace
          changes.push({ from: at, insert: a.inner.trim() ? ' .unnumbered' : '.unnumbered' });
        } else {
          const end = line.from + line.text.replace(/[ \t]+$/, '').length;
          changes.push({ from: end, insert: ' {.unnumbered}' });
        }
      } else if (a) {
        const rest = words.filter((w) => w !== '.unnumbered' && w !== '-');
        if (rest.length) changes.push({ from: line.from + a.innerStart, to: line.from + a.end - 1, insert: rest.join(' ') });
        else changes.push({ from: line.from + a.start, to: line.from + a.end });
      }
    }
    return { changes, userEvent: 'input.format' };
  };
}

interface OpenFence {
  line: number;
  info: string;
}

const CODE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})/;
const DIV_FENCE = /^[ \t]{0,3}(:{3,})[ \t]*(.*)$/;

/** The fenced divs open at line `upTo` (outermost first), skipping fenced code. */
function openDivs(state: EditorState, upTo: number): OpenFence[] {
  const stack: OpenFence[] = [];
  let code: { ch: string; len: number } | null = null;
  for (let i = 1; i <= upTo; i++) {
    const t = state.doc.line(i).text;
    if (code) {
      const m = /^[ \t]{0,3}(`+|~+)[ \t]*$/.exec(t);
      if (m && m[1][0] === code.ch && m[1].length >= code.len) code = null;
      continue;
    }
    const c = CODE_OPEN.exec(t);
    if (c) {
      code = { ch: c[1][0], len: c[1].length };
      continue;
    }
    const d = DIV_FENCE.exec(t);
    if (!d) continue;
    const info = d[2].replace(/:+[ \t]*$/, '').trim();
    if (info) stack.push({ line: i, info });
    else stack.pop();
  }
  return stack;
}

const isNoteInfo = (info: string) => info === 'table-note' || /^\{[^}]*\.table-note(?![\w-])[^}]*\}$/.test(info);

/** The opening fence line of the `.table-note` div around the cursor, or 0. */
export function tableNoteLine(state: EditorState): number {
  const open = openDivs(state, state.doc.lineAt(state.selection.main.head).number);
  for (let i = open.length - 1; i >= 0; i--) if (isNoteInfo(open[i].info)) return open[i].line;
  return 0;
}

/** Style id at the cursor, as the toolbar's dropdown uses them ('0', '2', '2u', 'note'). */
export function sourceStyle(state: EditorState): string {
  const h = headingInfo(state);
  if (h.level) return `${h.level}${h.unnumbered ? 'u' : ''}`;
  return tableNoteLine(state) ? 'note' : '0';
}

/** First and last line of the paragraph(s) around the selection; null on a blank line alone. */
function paragraphLines(state: EditorState): [number, number] | null {
  const doc = state.doc;
  const nums = selectedLines(state).numbers;
  let a = nums[0];
  let b = nums[nums.length - 1];
  const blank = (n: number) => doc.line(n).text.trim() === '';
  if (blank(a) && a === b) return null;
  while (a > 1 && !blank(a - 1)) a--;
  while (b < doc.lines && !blank(b + 1)) b++;
  while (a < b && blank(a)) a++;
  while (b > a && blank(b)) b--;
  return [a, b];
}

/** Wrap the paragraph(s) around the selection in a fenced div opened by `fence` (an empty one on a blank line). */
function wrapInFence(fence: string): SourceCommand {
  return (state) => {
    const lines = paragraphLines(state);
    if (!lines) return block(fence + '\n', '\n:::', { content: '' })(state);
    const doc = state.doc;
    return {
      changes: [
        { from: doc.line(lines[0]).from, insert: fence + '\n' },
        { from: doc.line(lines[1]).to, insert: '\n:::' },
      ],
      userEvent: 'input.format',
    };
  };
}

/** Wrap the paragraph(s) around the selection in `::: {.table-note}` / `:::` (null inside a note already). */
export function wrapTableNote(): SourceCommand {
  return (state) => (tableNoteLine(state) ? null : wrapInFence('::: {.table-note}')(state));
}

/** Remove the fences of the `.table-note` div around the cursor, keeping its content. */
export function unwrapTableNote(): SourceCommand {
  return (state) => {
    const open = tableNoteLine(state);
    return open ? unwrapFence(state, open) : null;
  };
}

/** The line closing the fenced div opened at line `open`, or 0 when it runs to the end. */
function closeFenceLine(state: EditorState, open: number): number {
  const doc = state.doc;
  let depth = 0;
  let code: { ch: string; len: number } | null = null;
  let close = 0;
  for (let i = open; i <= doc.lines && !close; i++) {
    const t = doc.line(i).text;
    if (code) {
      const m = /^[ \t]{0,3}(`+|~+)[ \t]*$/.exec(t);
      if (m && m[1][0] === code.ch && m[1].length >= code.len) code = null;
      continue;
    }
    const c = CODE_OPEN.exec(t);
    if (c) {
      code = { ch: c[1][0], len: c[1].length };
      continue;
    }
    const d = DIV_FENCE.exec(t);
    if (!d) continue;
    if (d[2].replace(/:+[ \t]*$/, '').trim()) depth++;
    else if (--depth === 0) close = i;
  }
  return close;
}

/** The change removing line `n` whole (its line break too; for the last line, the one before it). */
function dropLine(state: EditorState, n: number): ChangeSpec {
  const doc = state.doc;
  const l = doc.line(n);
  return n < doc.lines ? { from: l.from, to: l.to + 1 } : { from: Math.max(0, l.from - 1), to: l.to };
}

/** Remove the fences of the div opened at line `open`, keeping its content. */
function unwrapFence(state: EditorState, open: number): TransactionSpec {
  const close = closeFenceLine(state, open);
  const doc = state.doc;
  const o = doc.line(open);
  const changes: ChangeSpec[] = [dropLine(state, open)];
  if (close) {
    const c = doc.line(close);
    // the last line takes the break before it, but not one the opening fence's removal already took
    changes.push(close < doc.lines ? dropLine(state, close) : { from: Math.max(o.to + 1, c.from - 1), to: c.to });
  }
  return { changes, userEvent: 'input.format' };
}

// ---------------------------------------------------------------------------
// Paragraph alignment: `::: {.center}` / `::: {.right}` around paragraphs (see editor/align.ts)

export type SourceAlign = 'left' | 'center' | 'right';

/** The alignment a fence's info string gives: `{.center}`, `{#id .right .x}`, `center`. */
function infoAlign(info: string): SourceAlign | null {
  if (info === 'center' || info === 'right') return info;
  const m = /^\{([^}]*)\}$/.exec(info);
  if (!m) return null;
  const w = attrWords(m[1]);
  return w.includes('.center') ? 'center' : w.includes('.right') ? 'right' : null;
}

/** The fence info with the alignment class set (removed for left); '' when nothing is left. */
function infoWithAlign(info: string, align: SourceAlign): string {
  const words = info === 'center' || info === 'right' ? [] : attrWords(/^\{([^}]*)\}$/.exec(info)?.[1] ?? '');
  const rest = words.filter((w) => w !== '.center' && w !== '.right');
  const ids = rest.filter((w) => w.startsWith('#'));
  const others = rest.filter((w) => !w.startsWith('#'));
  const all = align === 'left' ? rest : [...ids, `.${align}`, ...others];
  return all.length ? `{${all.join(' ')}}` : '';
}

/** The innermost aligned div open at the cursor line. */
function alignFence(state: EditorState): { line: number; info: string; align: SourceAlign } | null {
  const open = openDivs(state, state.doc.lineAt(state.selection.main.head).number);
  for (let i = open.length - 1; i >= 0; i--) {
    const a = infoAlign(open[i].info);
    if (a) return { line: open[i].line, info: open[i].info, align: a };
  }
  return null;
}

/** The alignment at the cursor (left when no aligned div is open there). */
export function sourceAlign(state: EditorState): SourceAlign {
  return alignFence(state)?.align ?? 'left';
}

/**
 * Align the paragraph(s) around the selection. Centre/Right wrap them in `::: {.center}` /
 * `::: {.right}`, or change the class of the aligned div they are in; Left removes it. When only
 * some of that div's paragraphs are selected, the div is closed before them and opened again after.
 */
export function setAlign(align: SourceAlign): SourceCommand {
  return (state) => {
    const f = alignFence(state);
    if (!f) return align === 'left' ? null : wrapInFence(`::: {.${align}}`)(state);
    if (f.align === align) return null;
    const doc = state.doc;
    const close = closeFenceLine(state, f.line);
    const last = close ? close - 1 : doc.lines;
    const here = doc.lineAt(state.selection.main.head).number;
    const lines = paragraphLines(state) ?? [here, here];
    const a = Math.max(lines[0], f.line + 1);
    const b = Math.min(lines[1], last);
    const textBetween = (x: number, y: number) => {
      for (let i = x; i <= y; i++) if (doc.line(i).text.trim()) return true;
      return false;
    };
    const before = textBetween(f.line + 1, a - 1);
    const after = textBetween(b + 1, last);
    const openLine = doc.line(f.line);
    const colons = /^[ \t]{0,3}(:{3,})/.exec(openLine.text)![1];
    if (!before && !after) {
      const info = infoWithAlign(f.info, align);
      if (!info) return unwrapFence(state, f.line);
      return { changes: { from: openLine.from, to: openLine.to, insert: `${colons} ${info}` }, userEvent: 'input.format' };
    }
    const fresh = align === 'left' ? null : `::: {.${align}}`;
    const reopen = openLine.text.trim();
    const changes: ChangeSpec[] = [];
    if (before) changes.push({ from: doc.line(a).from, insert: `${colons}\n\n${fresh ? fresh + '\n' : ''}` });
    else changes.push(fresh ? { from: openLine.from, to: openLine.to, insert: fresh } : dropLine(state, f.line));
    if (after) changes.push({ from: doc.line(b).to, insert: `${fresh ? '\n:::' : ''}\n\n${reopen}` });
    else if (!fresh && close) changes.push(dropLine(state, close));
    return { changes, userEvent: 'input.format' };
  };
}
