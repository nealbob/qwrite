import { describe, expect, it } from 'vitest';
import { addComment, computeChanges, hashText, stripCommentsWithMap } from '@qwrite/core';
import type { Change, ChangesResponse } from '@qwrite/core/types';
import { responseMatches, showMine } from './review';

/** A response the way the server builds it: changes on comment-stripped text, offsets mapped to the real text. */
function serverResponse(base: string, cur: string, withVersion = true): ChangesResponse {
  const map = stripCommentsWithMap(cur);
  const r = computeChanges([
    { text: base, author: 'Neal', authorKind: 'human' },
    { text: map.text, author: 'Neal', authorKind: 'human' },
  ]);
  const changes = r.changes.map((c) => ({ ...c, curStart: map.toOriginal(c.curStart, 'start'), curEnd: map.toOriginal(c.curEnd, 'end') }));
  const authorship = r.authorship.map((a, i, all) => ({ ...a, start: i ? map.toOriginal(a.start, 'start') : 0, end: i === all.length - 1 ? cur.length : map.toOriginal(a.end, 'start') }));
  return { baseline: 'b', baseText: r.baseText, changes, authorship, ...(withVersion ? { version: hashText(cur) } : {}) };
}

describe('responseMatches', () => {
  const base = 'Title\n\n';
  const typed = base + 'A brand new sentence about cats and dogs.\n';
  const commented = addComment(typed, { anchorText: 'cats', author: 'neal', body: 'hm' }).text;

  it('accepts a response for the saved text even when a comment sits inside a pending change', () => {
    const res = serverResponse(base, commented);
    expect(res.changes).toHaveLength(1);
    expect(responseMatches(res, { version: hashText(commented), text: commented })).toBe(true);
    // the old content check could never accept this response: the list froze
    expect(responseMatches({ ...res, version: undefined }, { version: hashText(commented), text: commented })).toBe(false);
  });

  it('rejects a response computed for another text', () => {
    const res = serverResponse(base, typed);
    expect(responseMatches(res, { version: hashText(commented), text: commented })).toBe(false);
    expect(responseMatches(res, null)).toBe(false);
  });

  it('falls back to checking offsets when the server sends no version', () => {
    const res = serverResponse(base, typed, false);
    expect(responseMatches(res, { version: 'x', text: typed })).toBe(true);
  });
});

describe('showMine', () => {
  const human = { authorKind: 'human' } as Change;
  const ai = { authorKind: 'ai' } as Change;
  it('hides the human chip/filter only when untracked with nothing of theirs pending', () => {
    expect(showMine(false, [ai])).toBe(false);
    expect(showMine(false, [ai, human])).toBe(true);
    expect(showMine(true, [])).toBe(true);
    expect(showMine(null, [])).toBe(true);
  });
});
