import { describe, expect, it } from 'vitest';
import { schema } from '../pandoc/testutil';
import { wordRange } from '../editor/spelling';

const para = (...content: Parameters<typeof schema.node>[2][]) => schema.node('doc', null, [schema.node('paragraph', null, content.flat() as never)]);

describe('wordRange (replacing a misspelling)', () => {
  const doc = para(schema.text('teh cat saw teh dog'));
  const at = (offset: number) => 1 + offset; // inside the first paragraph

  it('finds the occurrence the click landed on', () => {
    expect(wordRange(doc, at(13), 'teh')).toEqual({ from: at(12), to: at(15) });
    expect(wordRange(doc, at(1), 'teh')).toEqual({ from: at(0), to: at(3) });
  });

  it('takes the nearest occurrence when the click is beside the word', () => {
    expect(wordRange(doc, at(16), 'teh')).toEqual({ from: at(12), to: at(15) });
  });

  it('keeps positions right across inline atoms (a citation counts as one position)', () => {
    const cite = schema.nodes.cite ? schema.nodes.cite.create() : schema.nodes.hardBreak.create();
    const d = para([schema.text('see '), cite, schema.text(' teh dog')]);
    const r = wordRange(d, at(7), 'teh');
    expect(r).not.toBeNull();
    expect(d.textBetween(r!.from, r!.to)).toBe('teh');
  });

  it('returns null when the word is not there', () => {
    expect(wordRange(doc, at(2), 'xyz')).toBeNull();
    expect(wordRange(doc, at(2), '')).toBeNull();
  });
});
