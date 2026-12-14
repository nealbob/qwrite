import { useEffect, useState } from 'react';
import type { ContextItem } from '@qwrite/core';
import { api, type NewDocDetails } from '../api';
import { ContextFields, PURPOSE_HINT } from '../ui/ContextFields';

export interface NewDocForm {
  title: string;
  subtitle: string;
  authors: string;
  date: string;
  purpose: string;
  context: ContextItem[];
}

function today(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** The new-document dialog's fields, with today's date and the user's name filled in. */
export function useNewDocForm() {
  const [form, setForm] = useState<NewDocForm>(() => ({ title: '', subtitle: '', authors: '', date: today(), purpose: '', context: [] }));
  useEffect(() => {
    api.getProfile().then(
      (p) => p.user && setForm((f) => (f.authors ? f : { ...f, authors: p.user! })),
      () => {},
    );
  }, []);
  return [form, setForm] as const;
}

export function newDocDetails(f: NewDocForm): NewDocDetails {
  return {
    subtitle: f.subtitle.trim(),
    authors: f.authors.split('\n').map((s) => s.trim()).filter(Boolean),
    date: f.date.trim(),
    purpose: f.purpose.trim(),
    context: f.context,
  };
}

export function NewDocFields({ form, onChange }: { form: NewDocForm; onChange: (f: NewDocForm) => void }) {
  const set = (k: Exclude<keyof NewDocForm, 'context'>) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...form, [k]: e.target.value });
  return (
    <>
      <label>
        Title
        <input className="qw-input" autoFocus value={form.title} onChange={set('title')} placeholder="Document title" />
      </label>
      <label>
        Subtitle
        <input className="qw-input" value={form.subtitle} onChange={set('subtitle')} />
      </label>
      <label>
        Authors <span className="qw-muted">(one per line)</span>
        <textarea className="qw-input" rows={2} value={form.authors} onChange={set('authors')} />
      </label>
      <label>
        Date
        <input className="qw-input" value={form.date} onChange={set('date')} />
      </label>
      <label>
        Purpose
        <textarea className="qw-input" rows={3} value={form.purpose} onChange={set('purpose')} placeholder={PURPOSE_HINT} />
        <span className="qw-muted qw-small">Saved in the document&apos;s metadata so AI assistants understand its goal and audience.</span>
      </label>
      <ContextFields items={form.context} onChange={(context) => onChange({ ...form, context })} />
    </>
  );
}
