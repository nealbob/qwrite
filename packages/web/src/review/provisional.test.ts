import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';
import { advanceProv, EMPTY_PROV, isEmptyProv, provisionalDecorations, provisionalKey, provisionalPlugin, type ProvState } from './provisional';
import { loadDoc } from './testdoc';
import { schema } from '../pandoc/testutil';

const TEXT = 'Alpha beta gamma.\n\nSecond paragraph here.\n';

function start(active = true) {
  const { doc } = loadDoc(TEXT);
  let on = active;
  const plugin = provisionalPlugin({ active: () => on, cls: () => 'qw-by-human', authoritative: (tr) => !!tr.getMeta('authoritative') });
  let state = EditorState.create({ doc, schema, plugins: [plugin] });
  const prov = () => provisionalKey.getState(state)!;
  const run = (fn: (tr: Transaction) => Transaction) => (state = state.apply(fn(state.tr)));
  /** Position of `word` in the document. */
  const at = (word: string) => {
    let found = -1;
    state.doc.descendants((n, pos) => {
      if (found < 0 && n.isText && n.text!.includes(word)) found = pos + n.text!.indexOf(word);
    });
    return found;
  };
  return {
    get state() {
      return state;
    },
    prov,
    run,
    at,
    setActive: (v: boolean) => (on = v),
  };
}

const insText = (s: EditorState, st: ProvState) => st.ins.map((r) => s.doc.textBetween(r.from, r.to, ' '));

describe('provisional marks', () => {
  it('typed text becomes one merged insertion', () => {
    const t = start();
    const p = t.at('beta');
    t.run((tr) => tr.insertText('X', p));
    t.run((tr) => tr.insertText('Y', p + 1));
    t.run((tr) => tr.insertText('Z', p + 2));
    expect(insText(t.state, t.prov())).toEqual(['XYZ']);
    expect(t.prov().dels).toEqual([]);
  });

  it('deleting original text leaves a deletion marker with the text', () => {
    const t = start();
    const p = t.at('beta');
    t.run((tr) => tr.delete(p, p + 4));
    expect(t.prov().dels).toEqual([{ pos: p, text: 'beta' }]);
    expect(t.state.doc.textContent).not.toContain('beta');
  });

  it('replacing a selection gives a deletion plus an insertion', () => {
    const t = start();
    const p = t.at('beta');
    t.run((tr) => tr.insertText('delta', p, p + 4));
    expect(t.prov().dels).toEqual([{ pos: p, text: 'beta' }]);
    expect(insText(t.state, t.prov())).toEqual(['delta']);
  });

  it('deleting provisionally inserted text shrinks the insertion and adds no deletion', () => {
    const t = start();
    const p = t.at('beta');
    t.run((tr) => tr.insertText('XYZ', p));
    t.run((tr) => tr.delete(p + 1, p + 3));
    expect(insText(t.state, t.prov())).toEqual(['X']);
    expect(t.prov().dels).toEqual([]);
    t.run((tr) => tr.delete(p, p + 1));
    expect(isEmptyProv(t.prov())).toBe(true);
  });

  it('a deletion spanning original and inserted text only records the original part', () => {
    const t = start();
    const p = t.at('beta');
    t.run((tr) => tr.insertText('XY', p + 4)); // "betaXY"
    t.run((tr) => tr.delete(p + 2, p + 6)); // "ta" + "XY"
    expect(t.prov().dels).toEqual([{ pos: p + 2, text: 'ta' }]);
    expect(t.prov().ins).toEqual([]);
  });

  it('typing inside a provisional insertion extends it; marks map through edits before them', () => {
    const t = start();
    const p = t.at('gamma');
    t.run((tr) => tr.insertText('AB', p));
    t.run((tr) => tr.insertText('-', p + 1));
    expect(insText(t.state, t.prov())).toEqual(['A-B']);
    t.run((tr) => tr.insertText('QQ', 1)); // before everything
    expect(insText(t.state, t.prov())).toEqual(['QQ', 'A-B']);
  });

  it('undoing a deletion (re-typing the same text at the same place) cancels the marker', () => {
    const t = start();
    const p = t.at('beta');
    t.run((tr) => tr.delete(p, p + 4));
    t.run((tr) => tr.insertText('beta', p));
    expect(isEmptyProv(t.prov())).toBe(true);
  });

  it('ignores server syncs and selection-only transactions', () => {
    const t = start();
    const p = t.at('beta');
    t.run((tr) => tr.insertText('X', p).setMeta('qwSync', true));
    t.run((tr) => tr.setSelection(TextSelection.create(tr.doc, 2)));
    expect(isEmptyProv(t.prov())).toBe(true);
  });

  it('records nothing while tracking is off, and an authoritative snapshot or reset drops everything', () => {
    const t = start(false);
    const p = t.at('beta');
    t.run((tr) => tr.insertText('X', p));
    expect(isEmptyProv(t.prov())).toBe(true);
    t.setActive(true);
    t.run((tr) => tr.insertText('Y', p));
    t.run((tr) => tr.delete(p + 2, p + 4));
    expect(isEmptyProv(t.prov())).toBe(false);
    t.run((tr) => tr.setMeta('authoritative', true));
    expect(isEmptyProv(t.prov())).toBe(true);
    t.run((tr) => tr.insertText('Z', p));
    t.run((tr) => tr.setMeta(provisionalKey, { reset: true }));
    expect(isEmptyProv(t.prov())).toBe(true);
    t.run((tr) => tr.insertText('W', p));
    t.setActive(false);
    t.run((tr) => tr.insertText('V', p));
    expect(isEmptyProv(t.prov())).toBe(true);
  });

  it('renders an inline decoration per insertion and a widget per deletion', () => {
    const t = start();
    const p = t.at('beta');
    t.run((tr) => tr.insertText('X', p, p + 4));
    const ds = provisionalDecorations(t.state.doc, t.prov(), 'qw-by-human').find();
    expect(ds).toHaveLength(2);
    expect(ds.some((d) => d.from !== d.to && (d as any).type.attrs.class.includes('qw-ins'))).toBe(true);
    expect(advanceProv(EMPTY_PROV, t.state.tr)).toBe(EMPTY_PROV);
  });
});
