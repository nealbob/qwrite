import { describe, expect, it } from 'vitest';
import { externalUrl } from './links';

describe('externalUrl', () => {
  it('keeps absolute urls, maps relative files, skips anchors', () => {
    expect(externalUrl('https://a.org/x')).toBe('https://a.org/x');
    expect(externalUrl('mailto:a@b.c')).toBe('mailto:a@b.c');
    expect(externalUrl('data/a b.pdf')).toBe('files/data/a%20b.pdf');
    expect(externalUrl('#sec-intro')).toBeNull();
    expect(externalUrl('')).toBeNull();
  });
});
