/**
 * Header and footer in the page margins, edited in place: a click on one of the three parts (left, centre,
 * right) of a header or footer opens a one-line field over it showing the text as written (`Page {page}`),
 * labelled with what it is ("Footer · Left"). Enter or leaving the field saves it to the document's styles
 * (every page, and the Word and PDF exports); Escape cancels.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { TEMPLATE_PLACEHOLDERS } from '@qwrite/core';
import { pageConfig, type RunningSlot } from '../page/plugin';
import { editHeaderFooter } from './TemplateEditor';
import { useController } from './context';

interface Editing {
  which: 'header' | 'footer';
  slot: RunningSlot;
  label: string;
  text: string;
  rect: { left: number; top: number; width: number; height: number };
  align: 'left' | 'center' | 'right';
  font: string;
  el: HTMLElement;
}

export function RunningEditor({ article }: { article: { current: HTMLElement | null } }) {
  const c = useController();
  const [ed, setEd] = useState<Editing | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    const root = article.current;
    if (!root) return;
    const onDown = (e: MouseEvent) => {
      const slot = (e.target as HTMLElement | null)?.closest?.('.qw-hf.is-editable .qw-hf-slot') as HTMLElement | null;
      if (!slot || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const r = pageConfig.get().running;
      const which = slot.dataset.hf as 'header' | 'footer';
      const k = slot.dataset.slot as RunningSlot;
      if (!r) return;
      const band = slot.parentElement!.getBoundingClientRect();
      const box = slot.getBoundingClientRect();
      const cs = getComputedStyle(slot);
      // The page may be zoomed (CSS zoom): the field is outside it, so scale its type to match.
      const z = slot.offsetHeight ? box.height / slot.offsetHeight : 1;
      // At least a third of the band wide, so there is room to type in a narrow or empty part.
      const width = Math.max(box.width, band.width / 3);
      const left = k === 'left' ? box.left : k === 'right' ? box.right - width : box.left + box.width / 2 - width / 2;
      done.current = false;
      setEd({ which, slot: k, label: slot.dataset.label ?? '', text: r[which][k], rect: { left, top: box.top, width, height: box.height }, align: k, font: `${(parseFloat(cs.fontSize) * z).toFixed(2)}px ${cs.fontFamily}`, el: slot });
    };
    root.addEventListener('mousedown', onDown, true);
    return () => root.removeEventListener('mousedown', onDown, true);
  }, [article]);

  useEffect(() => {
    if (!ed) return;
    ed.el.classList.add('is-editing');
    const el = input.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
    const close = () => commit();
    window.addEventListener('resize', close);
    document.querySelector('.qw-desk')?.addEventListener('scroll', close, { passive: true });
    return () => {
      ed.el.classList.remove('is-editing');
      window.removeEventListener('resize', close);
      document.querySelector('.qw-desk')?.removeEventListener('scroll', close);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ed]);

  const finish = (save: boolean) => {
    if (!ed || done.current) return;
    done.current = true;
    const text = (input.current?.value ?? ed.text).replace(/[\r\n]+/g, ' ');
    setEd(null);
    if (!save || text === ed.text) return;
    void editHeaderFooter(ed.which, ed.slot, text).then((err) => err && c.toast(err));
  };
  const commit = () => finish(true);

  if (!ed) return null;
  const insert = (f: string) => {
    const el = input.current;
    if (!el) return;
    const a = el.selectionStart ?? el.value.length;
    const b = el.selectionEnd ?? a;
    el.setRangeText(`{${f}}`, a, b, 'end');
    el.focus();
  };
  const header = ed.which === 'header';
  // A header's field list opens below it, a footer's above (toward the text, and on screen at the foot of the desk).
  const place = header ? { top: ed.rect.top } : { bottom: window.innerHeight - ed.rect.top - ed.rect.height };
  return createPortal(
    <div
      className={`qw-hf-editor${header ? ' is-header' : ' is-footer'}`}
      style={{ left: ed.rect.left, width: ed.rect.width, ...place }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <span className="qw-hf-editor-label">{ed.label}</span>
      <input
        ref={input}
        className="qw-hf-editor-input"
        defaultValue={ed.text}
        style={{ font: ed.font, textAlign: ed.align, minHeight: ed.rect.height }}
        aria-label={`${ed.label} (document styles)`}
        spellCheck
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            finish(false);
          }
        }}
        onBlur={commit}
      />
      <div className="qw-hf-editor-fields">
        <span>Insert</span>
        {TEMPLATE_PLACEHOLDERS.map((p) => (
          <button key={p} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(p)} title={`Insert {${p}}`}>
            {p === 'pages' ? 'page count' : p}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}
