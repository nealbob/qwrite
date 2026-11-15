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

export const inserts = {
  /** `[@a; @b, p. 3]` */
  citation: (keys: string[], locator = ''): SourceCommand => {
    const raw = `[${keys.map((k) => '@' + k).join('; ')}${locator.trim() ? ', ' + locator.trim() : ''}]`;
    return surround(raw, '');
  },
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
  horizontalRule: (): SourceCommand => block('---', '', {}),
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
