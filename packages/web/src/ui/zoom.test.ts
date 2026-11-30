import { describe, expect, it } from 'vitest';
import { stepZoom } from '../page/prefs';
import { stepSourceFontSize } from '../source/prefs';
import { zoomKey } from './zoom';

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = { ctrlKey: true }) => zoomKey({ ctrlKey: false, metaKey: false, altKey: false, key: k, ...mods });

describe('zoom keys', () => {
  it('reads Ctrl/Cmd with = + - _ 0', () => {
    expect(key('=')).toBe(1);
    expect(key('+')).toBe(1);
    expect(key('-')).toBe(-1);
    expect(key('_')).toBe(-1);
    expect(key('0')).toBe(0);
    expect(key('=', { metaKey: true })).toBe(1);
  });
  it('ignores other keys, no modifier, and Alt', () => {
    expect(key('a')).toBeNull();
    expect(key('=', {})).toBeNull();
    expect(key('=', { ctrlKey: true, altKey: true })).toBeNull();
  });
});

describe('page zoom steps', () => {
  it('steps through the list and stops at its ends', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(0.5, -1)).toBe(0.5);
  });
  it('steps from what Fit width works out to', () => {
    expect(stepZoom('fit', 1, 0.8)).toBe(0.9);
    expect(stepZoom('fit', -1, 0.8)).toBe(0.75);
    expect(stepZoom('fit', 1, 1)).toBe(1.1);
  });
});

describe('source font size steps', () => {
  it('steps and clamps', () => {
    expect(stepSourceFontSize(14, 1)).toBe(15);
    expect(stepSourceFontSize(14, -1)).toBe(13);
    expect(stepSourceFontSize(28, 1)).toBe(28);
    expect(stepSourceFontSize(10, -1)).toBe(10);
    expect(stepSourceFontSize(17, 1)).toBe(18);
  });
});
