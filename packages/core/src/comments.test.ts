import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import {
  addComment,
  commentsToSpans,
  formatThread,
  newCommentId,
  parseComments,
  replyComment,
  resolveComment,
  spansToComments,
  stripComments,
} from './comments.js';
import type { CommentThread } from './types.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../fixtures');
const review = readFileSync(join(FIXTURES, 'report-review.qmd'), 'utf8');

const byId = (ts: CommentThread[]) => Object.fromEntries(ts.map((t) => [t.id, t]));

describe('parseComments', () => {
  it('parses the review fixture, ignoring code and inline code', () => {
    const ts = parseComments(review);
    expect(ts.map((t) => t.id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10']);
    const c1 = ts[0];
    expect(c1.anchor).toBe('seasonal water allocations');
    expect(c1.entries).toEqual([
      {
        author: 'neal',
        to: 'ai',
        date: '2026-11-12T09:05',
        body: 'Is "seasonal" the right word here? The authority says "opening" allocations.',
      },
    ]);
    expect(review.slice(c1.start, c1.end)).toBe(formatThread(c1));
    const c2 = ts[1];
    expect(c2.anchor).toBe('');
    expect(c2.entries[0].author).toBe('neal');
    const c3 = ts[2];
    expect(c3.anchor).toBe('the *timing* of the first announcement [@ndwa2024]');
    expect(c3.entries.map((e) => e.author)).toEqual(['neal', 'claude', 'neal']);
    expect(c3.entries[1].date).toBe('2026-11-12T09:31');
    expect(c3.entries[1].to).toBeUndefined();
  });

  it('offsets cover the whole markup', () => {
    for (const t of parseComments(review)) {
      const s = review.slice(t.start, t.end);
      expect(s.startsWith(t.anchor ? '{==' : '{>>')).toBe(true);
      expect(s.endsWith('<<}')).toBe(true);
      expect(s).toBe(formatThread(t)); // fixture is canonical
    }
  });

  it('is lenient with unparseable metadata and authors with spaces', () => {
    const ts = parseComments('a {>>just a note<<} b {==x==}{>>@Neal Pike to @ai (2026-01-01T10:00) #c7: hi: there<<}');
    expect(ts[0].entries[0]).toEqual({ author: 'unknown', body: 'just a note' });
    expect(ts[0].id).toBe('c8');
    expect(ts[1].id).toBe('c7');
    expect(ts[1].entries[0]).toEqual({ author: 'Neal Pike', to: 'ai', date: '2026-01-01T10:00', body: 'hi: there' });
  });

  it('a highlight without a comment is not a thread; duplicates get fresh ids', () => {
    const ts = parseComments('{==only highlight==} and {>>@a #c1: x<<} and {>>@b #c1: y<<}');
    expect(ts.map((t) => t.id)).toEqual(['c1', 'c2']);
  });

  it('ignores markup in fenced code with any fence, inline code and front matter', () => {
    const t = [
      '---',
      'note: "{>>@x #c1: no<<}"',
      '---',
      '',
      '~~~~',
      '{>>@x #c2: no<<}',
      '~~~~',
      '',
      'Use ``{>>@x #c3: no<<}`` here {>>@y #c4: yes<<}.',
    ].join('\n');
    expect(parseComments(t).map((x) => x.id)).toEqual(['c4']);
  });
});

describe('formatThread', () => {
  it('re-parses to the same thread', () => {
    const t: CommentThread = {
      id: 'c12',
      anchor: 'some *anchor*',
      entries: [
        { author: 'neal', to: 'ai', date: '2026-11-13T10:22', body: 'first' },
        { author: 'claude', date: '2026-11-13T10:30', body: 'reply with: colons and (parens)' },
        { author: 'Neal Pike', body: '' },
      ],
      start: 0,
      end: 0,
    };
    const s = formatThread(t);
    expect(s).toBe(
      '{==some *anchor*==}{>>@neal to @ai (2026-11-13T10:22) #c12: first<<}{>>@claude (2026-11-13T10:30): reply with: colons and (parens)<<}{>>@Neal Pike: <<}',
    );
    const [p] = parseComments(s);
    expect({ ...p, start: 0, end: 0 }).toEqual(t);
  });

  it('sanitises bodies: newlines become spaces, <<} is broken', () => {
    const s = formatThread({ id: 'c1', anchor: '', entries: [{ author: 'a', body: 'line1\nline2\r\nx <<} y' }], start: 0, end: 0 });
    expect(s).toBe('{>>@a #c1: line1 line2 x << } y<<}');
    expect(parseComments(s)[0].entries[0].body).toBe('line1 line2 x << } y');
  });
});

describe('commentsToSpans / spansToComments', () => {
  it('round-trips the review fixture exactly', () => {
    const { text, threads } = commentsToSpans(review);
    expect(text).not.toContain('{>>@neal to @ai (2026-11-12T09:05)');
    expect(text).toContain('[seasonal water allocations]{.qw-comment cid="c1"}');
    expect(text).toContain('[]{.qw-comment cid="c2"}');
    // markup in code is untouched
    expect(text).toContain('`{==anchor==}{>>@neal (2026-01-01T00:00) #c99: example<<}`');
    expect(spansToComments(text, byId(threads))).toBe(review);
  });

  it('round-trips random canonical documents', () => {
    let seed = 1;
    const r = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const words = ['alpha', 'beta *em*', '`co de`', '[@cite]', 'x\\[y\\]', 'gamma', '\n', '\n\n'];
    for (let it = 0; it < 300; it++) {
      let text = '';
      let id = 1;
      const n = 1 + Math.floor(r() * 12);
      for (let k = 0; k < n; k++) {
        const w = words[Math.floor(r() * words.length)];
        if (r() < 0.3 && !w.includes('\n')) {
          const anchor = r() < 0.3 ? '' : w;
          text += formatThread({
            id: `c${id++}`,
            anchor,
            entries: [{ author: 'neal', to: r() < 0.5 ? 'ai' : undefined, date: '2026-01-01T00:00', body: 'b ' + k }].map((e) =>
              e.to ? e : { author: e.author, date: e.date, body: e.body },
            ),
            start: 0,
            end: 0,
          });
        } else text += w;
        text += ' ';
      }
      const { text: spans, threads } = commentsToSpans(text);
      expect(spansToComments(spans, byId(threads))).toBe(text);
    }
  });

  it('accepts Pandoc output variations', () => {
    const threads = byId(parseComments('{==a==}{>>@n (2026-01-01T00:00) #c1: hi<<} {>>@m #c2: point<<}'));
    // unquoted attr, extra attrs, reordered, nested markdown, escapes, brackets
    const md =
      'See [the *edited* \\[anchor\\] with [link](http://x.org)]{cid=c1 .qw-comment} and []{.qw-comment cid="c2"} and [plain]{.smallcaps}.';
    expect(spansToComments(md, threads)).toBe(
      'See {==the *edited* \\[anchor\\] with [link](http://x.org)==}{>>@n (2026-01-01T00:00) #c1: hi<<} and {>>@m #c2: point<<} and [plain]{.smallcaps}.',
    );
  });

  it('a span whose anchor was emptied becomes a point comment', () => {
    const threads = byId(parseComments('{==a==}{>>@n #c1: hi<<}'));
    expect(spansToComments('x []{.qw-comment cid="c1"} y', threads)).toBe('x {>>@n #c1: hi<<} y');
  });

  it('unknown cid is unwrapped; spans inside other spans and code are handled', () => {
    const threads = byId(parseComments('{==a==}{>>@n #c1: hi<<}'));
    expect(spansToComments('[keep *me*]{.qw-comment cid="zz"}', threads)).toBe('keep *me*');
    expect(spansToComments('[outer [inner]{.qw-comment cid="c1"}]{.underline}', threads)).toBe(
      '[outer {==inner==}{>>@n #c1: hi<<}]{.underline}',
    );
    expect(spansToComments('`[x]{.qw-comment cid="c1"}`', threads)).toBe('`[x]{.qw-comment cid="c1"}`');
    expect(spansToComments('```\n[x]{.qw-comment cid="c1"}\n```\n', threads)).toBe('```\n[x]{.qw-comment cid="c1"}\n```\n');
  });

  it('anchor containing inline code with brackets', () => {
    const src = '{==use `a[0]` here==}{>>@n #c1: x<<}';
    const { text, threads } = commentsToSpans(src);
    expect(text).toBe('[use `a[0]` here]{.qw-comment cid="c1"}');
    expect(spansToComments(text, byId(threads))).toBe(src);
  });
});

describe('newCommentId', () => {
  it('returns the next free c<n>', () => {
    expect(newCommentId([])).toBe('c1');
    expect(newCommentId(['c1', 'c3', 'x'])).toBe('c4');
    expect(newCommentId(new Set(['c10']))).toBe('c11');
  });
});

describe('addComment', () => {
  const doc = [
    '---',
    'title: the word',
    '---',
    '',
    'The word appears here, the word again.',
    '',
    '```',
    'the word in code',
    '```',
    '',
    '{==the word==}{>>@n #c1: existing<<} and `the word` and the word last.',
    '',
  ].join('\n');

  it('wraps the first valid occurrence by default', () => {
    const { text, id } = addComment(doc, { anchorText: 'the word', author: 'claude', body: 'note', date: '2026-11-13T10:00' });
    expect(id).toBe('c2');
    expect(text).toContain('The word appears here, {==the word==}{>>@claude (2026-11-13T10:00) #c2: note<<} again.');
    const ts = parseComments(text);
    expect(ts.map((t) => t.id)).toEqual(['c2', 'c1']);
  });

  it('counts occurrences skipping code, front matter and existing comments', () => {
    const { text } = addComment(doc, { anchorText: 'the word', occurrence: 2, author: 'neal', to: 'ai', body: 'b', date: 'D' });
    expect(text).toContain('and `the word` and {==the word==}{>>@neal to @ai (D) #c2: b<<} last.');
    expect(() => addComment(doc, { anchorText: 'the word', occurrence: 3, author: 'n', body: 'b' })).toThrow();
  });

  it('throws when not found or empty', () => {
    expect(() => addComment(doc, { anchorText: 'missing', author: 'n', body: 'b' })).toThrow();
    expect(() => addComment(doc, { anchorText: '', author: 'n', body: 'b' })).toThrow();
    expect(() => addComment(doc, { anchorText: 'in code', author: 'n', body: 'b' })).toThrow();
  });

  it('matches across a line wrap', () => {
    const { text } = addComment('one two\nthree four', { anchorText: 'two three', author: 'n', body: 'b', date: 'D' });
    expect(text).toBe('one {==two\nthree==}{>>@n (D) #c1: b<<} four');
  });

  it('adds a default date', () => {
    const { text } = addComment('abc', { anchorText: 'b', author: 'n', body: 'x' });
    expect(parseComments(text)[0].entries[0].date).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
  });
});

describe('reply / resolve / strip', () => {
  it('replyComment appends an entry', () => {
    const t = 'A {==b==}{>>@n #c1: q<<} c';
    const r = replyComment(t, 'c1', { author: 'claude', body: 'answer\nhere', date: '2026-01-01T00:00' });
    expect(r).toBe('A {==b==}{>>@n #c1: q<<}{>>@claude (2026-01-01T00:00): answer here<<} c');
    expect(parseComments(r)[0].entries).toHaveLength(2);
    expect(() => replyComment(t, 'c9', { author: 'x', body: 'y' })).toThrow();
  });

  it('resolveComment keeps the anchor', () => {
    expect(resolveComment('A {==b==}{>>@n #c1: q<<}{>>@m: r<<} c', 'c1')).toBe('A b c');
    expect(resolveComment('A {>>@n #c1: q<<} c', 'c1')).toBe('A  c');
    expect(() => resolveComment('x', 'c1')).toThrow();
  });

  it('stripComments resolves everything but leaves code alone', () => {
    const s = stripComments(review);
    expect(s).not.toMatch(/\{>>@neal to @ai \(2026-11-12T09:05\)/);
    expect(s).toContain('depends on seasonal water allocations announced');
    expect(s).toContain('{==some anchored text==}{>>@neal to @ai (2026-01-01T00:00) #c98: example in a fence<<}');
    expect(parseComments(s)).toEqual([]);
  });
});
