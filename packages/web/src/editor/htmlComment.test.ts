import { describe, expect, it } from 'vitest';
import { isHtmlComment } from './htmlComment';

describe('isHtmlComment', () => {
  it('matches only whole html comments', () => {
    expect(isHtmlComment('html', '<!-- note -->')).toBe(true);
    expect(isHtmlComment('html', '  <!--\nmulti\n-->\n')).toBe(true);
    expect(isHtmlComment('html', '<!-- a --> <b>x</b>')).toBe(false);
    expect(isHtmlComment('html', '<div>')).toBe(false);
    expect(isHtmlComment('latex', '<!-- a -->')).toBe(false);
  });
});
