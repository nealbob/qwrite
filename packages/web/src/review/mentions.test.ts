import { describe, expect, it } from 'vitest';
import { mentionsAi, splitMentions, typedMention } from './mentions';

describe('mentions', () => {
  it('finds @names, not email addresses', () => {
    expect(splitMentions('Ask @ann-lee. Not a@b.com')).toEqual(['Ask ', 'ann-lee', '. Not a@b.com']);
  });
  it('knows when an AI is mentioned', () => {
    expect(mentionsAi('@claude please check')).toBe(true);
    expect(mentionsAi('@ann please check')).toBe(false);
  });
  it('reads the name being typed', () => {
    expect(typedMention('hi @An', 6)).toEqual({ at: 3, query: 'an' });
    expect(typedMention('a@b', 3)).toBeNull();
  });
});
