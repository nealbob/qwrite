/** A comment box that offers names after `@`, and the display of those mentions. */
import { useRef, useState } from 'react';
import { useAppState } from '../ui/context';
import { handleOf } from './comments';
import { splitMentions, typedMention } from './mentions';

/** Who can be mentioned: the document's authors, whoever has written or changed something here, and Claude. */
function usePeople(): Array<{ handle: string; name: string }> {
  const threads = useAppState((s) => s.threads);
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const user = useAppState((s) => s.payload?.user ?? '');
  const people = new Map<string, string>([['claude', 'Claude (AI)']]);
  const add = (name: unknown) => {
    if (typeof name !== 'string' || !name.trim()) return;
    const h = handleOf(name);
    if (h !== handleOf(user) && h !== 'unknown' && h !== 'ai' && !people.has(h)) people.set(h, name.trim());
  };
  for (const a of [meta?.author].flat()) add(typeof a === 'string' ? a : (a as { name?: unknown } | null | undefined)?.name);
  for (const t of Object.values(threads)) for (const e of t.entries) add(e.author);
  return [...people].map(([handle, name]) => ({ handle, name }));
}

type Props = Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> & { value: string; onValue: (v: string) => void };

export function MentionInput({ value, onValue, onKeyDown, ...rest }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [typed, setTyped] = useState<{ at: number; query: string } | null>(null);
  const [hl, setHl] = useState(0);
  const people = usePeople();
  const found = typed ? people.filter((p) => p.handle.includes(typed.query) || p.name.toLowerCase().includes(typed.query)).slice(0, 6) : [];
  const look = (el: HTMLTextAreaElement) => {
    setTyped(typedMention(el.value, el.selectionStart));
    setHl(0);
  };
  const pick = (handle: string) => {
    const el = ref.current!;
    const text = `${value.slice(0, typed!.at)}@${handle} `;
    onValue(text + value.slice(el.selectionStart));
    setTyped(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(text.length, text.length);
    });
  };
  return (
    <div className="qw-mention">
      <textarea
        {...rest}
        ref={ref}
        className="qw-input"
        value={value}
        onChange={(e) => {
          onValue(e.target.value);
          look(e.target);
        }}
        onClick={(e) => look(e.currentTarget)}
        onBlur={() => setTyped(null)}
        onKeyDown={(e) => {
          if (found.length && !e.ctrlKey && !e.metaKey) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setHl((hl + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              pick(found[hl].handle);
              return;
            }
            if (e.key === 'Escape') {
              e.stopPropagation();
              setTyped(null);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
      {found.length > 0 && (
        <ul className="qw-mention-list" role="listbox">
          {found.map((p, i) => (
            <li key={p.handle} role="option" aria-selected={i === hl} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p.handle)}>
              @{p.handle} <span className="qw-muted">{p.name}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Mentions({ body }: { body: string }) {
  return <>{splitMentions(body).map((part, i) => (i % 2 ? <span key={i} className="qw-mention-name">@{part}</span> : part))}</>;
}
