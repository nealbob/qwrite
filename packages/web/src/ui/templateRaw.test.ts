import { describe, expect, it } from 'vitest';
import { normalizeTemplateSpec } from '@qwrite/core';
import { errorsAt, fieldValue, getAt, setAt, setHeaderFooter, setHeadingLevel, setMarginSide, setMarginsPerSide } from './templateRaw';

const specOf = (raw: Record<string, unknown>) => normalizeTemplateSpec(raw, 't').spec;

describe('template editor model', () => {
  it('sets and removes nested keys, dropping emptied sections', () => {
    const r = setAt({ fonts: { body: 'Arial' } }, ['page', 'paper'], 'a5');
    expect(r).toEqual({ fonts: { body: 'Arial' }, page: { paper: 'a5' } });
    expect(setAt(r, ['fonts', 'body'], undefined)).toEqual({ page: { paper: 'a5' } });
    expect(getAt(r, ['page', 'paper'])).toBe('a5');
    expect(getAt(r, ['page', 'paper', 'x'])).toBeUndefined();
    expect(setAt({ page: { margins: '2cm' } }, ['page', 'margins', 'top'], '1in')).toEqual({ page: { margins: { top: '1in' } } });
  });

  it('stores typed field text as a number, a length or nothing', () => {
    expect(fieldValue(' 12 ')).toBe(12);
    expect(fieldValue('1.5')).toBe(1.5);
    expect(fieldValue('2.54cm')).toBe('2.54cm');
    expect(fieldValue('  ')).toBeUndefined();
  });

  it('finds the errors about a key', () => {
    const errs = ['"page.margins": "2" is not a length', '"page.margins.top": bad', '"page.marginsx": no', '"sizes.h1": out of range'];
    expect(errorsAt(errs, ['page', 'margins'])).toEqual(errs.slice(0, 2));
    expect(errorsAt(errs, ['sizes', 'h1'])).toEqual([errs[3]]);
  });

  it('switches margins between one length and four sides', () => {
    const raw = { page: { margins: '2cm' } };
    const four = setMarginsPerSide(raw, true, specOf(raw));
    expect(four).toEqual({ page: { margins: { top: '2cm', right: '2cm', bottom: '2cm', left: '2cm' } } });
    const one = setMarginsPerSide(four, false, specOf(four));
    expect(one).toEqual({ page: { margins: '2cm' } });
    // x / y shorthands are written out per side before one side changes.
    const xy = { page: { margins: { x: '1in', y: '2cm' } } };
    expect(setMarginSide(xy, 'left', '3cm', specOf(xy))).toEqual({ page: { margins: { top: '2cm', right: '1in', bottom: '2cm', left: '3cm' } } });
  });

  it('writes out all six heading levels before changing one', () => {
    const raw = { headings: { style: ['bold', 'italic'] } };
    const r = setHeadingLevel(raw, specOf(raw), 3, 'style', 'normal');
    expect(r).toEqual({ headings: { style: ['bold', 'italic', 'italic', 'normal', 'italic', 'italic'] } });
    const b = setHeadingLevel({}, specOf({}), 0, 'space-before', 24);
    expect(getAt(b, ['headings', 'space-before'])).toEqual([24, 14, 12, 12, 12, 12]);
    expect(specOf(b).headings.levels[0].beforePt).toBe(24);
  });

  it('writes header and footer slots, or false for none', () => {
    const f = setHeaderFooter({}, 'footer', 'right', '{page} of {pages}', specOf({}));
    expect(f).toEqual({ footer: { center: '{page}', right: '{page} of {pages}' } });
    const none = setHeaderFooter({ footer: { center: '{page}' } }, 'footer', 'center', '', specOf({ footer: { center: '{page}' } }));
    expect(none).toEqual({ footer: false });
    expect(specOf(none).footer).toEqual({ left: '', center: '', right: '' });
  });
});
