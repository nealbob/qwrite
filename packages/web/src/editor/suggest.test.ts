import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { schema } from '../pandoc/testutil';
import { findSuggestMatch } from './suggest';

function at(text: string) {
  let state = EditorState.create({ doc: schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, schema.text(text))]), schema });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, text.length + 1)));
  return findSuggestMatch(state);
}

describe('findSuggestMatch', () => {
  it('outside brackets: an in-text citation', () => {
    expect(at('as @smi')).toMatchObject({ query: 'smi', bracket: false, from: 4 });
  });
  it('inside an open bracket: a bracketed citation being typed', () => {
    expect(at('as [@smi')).toMatchObject({ query: 'smi', bracket: true });
    expect(at('as [see @smi')).toMatchObject({ bracket: true });
    expect(at('as [@a, p. 3; -@smi')).toMatchObject({ query: 'smi', bracket: true });
  });
  it('a closed bracket or an inline note is not a citation bracket', () => {
    expect(at('[x] and @smi')?.bracket).toBe(false);
    expect(at('note^[see @smi')?.bracket).toBe(false);
  });
  it('year-only -@ only inside brackets', () => {
    expect(at('[-@smi')).toMatchObject({ bracket: true, from: 3 });
    expect(at('so -@smi')).toBeNull();
  });
  it('not in e-mail addresses', () => {
    expect(at('me@smi')).toBeNull();
  });
});
