/**
 * Review UI: Changes and Comments tabs, the change card over the page, the
 * comment composer and floating Comment button, the view switch, the status
 * bar, and keyboard shortcuts.
 */
import { BookOpen, Check, ChevronDown, ChevronUp, MessageSquarePlus, Presentation, X } from 'lucide-react';
import { desktop } from '../desktop';
import { isDeck } from '../page/style';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { OUTSIDE_EDIT_AUTHOR, isSelf, type Change, type CommentThread, type RejectReason } from '@qwrite/core/types';
import { diffTokens, tokenize } from '@qwrite/core';
import { COPY } from '../copy';
import { api, type ResolvedComment } from '../api';
import { useStore } from '../state/store';
import { useAppState, useController } from '../ui/context';
import type { SidePanelTab } from '../ui/SidePanel';
import { setPanes } from '../ui/panes';
import { cleanMarkdown } from './plan';
import { pointContext } from './comments';
import { MentionInput, Mentions } from './MentionInput';
import { mentionsAi } from './mentions';
import { dateTime, rationale, relTime,showMine, threadForAi, threadIsAi, waitingForAi, type ReviewState, type ReviewView } from './review';
import { byFilter, commentAuthors, countsByAuthor, threadMatchesFilter, type AuthorBook } from './authors';
import { PageStatus } from '../ui/Page';
import { ProofStatus } from '../proof/ProofPane';
import { ContextMenu } from '../ui/ContextMenu';
import './review.css';
import { openStats } from '../stats/store';
import { dismissSyncConflict, resolveSyncConflict, useGitUi } from '../git/store';

export function useReview<S>(select: (s: ReviewState) => S): S {
  return useStore(useController().review.store, select);
}

/** The document's authors and colours; re-renders when they change. */
function useBook(): AuthorBook {
  const c = useController();
  useReview((s) => s.authors);
  useAppState((s) => s.payload?.user);
  return c.review.book();
}

/** The side panel's scrolling box around `el`, and the top edge below its sticky bar (if any). */
function paneBox(el: HTMLElement): { box: HTMLElement; top: number } | null {
  const box = el.closest('.qw-side-body') as HTMLElement | null;
  if (!box) return null;
  let top = box.getBoundingClientRect().top;
  const bar = box.querySelector('.qw-sticky-bar') as HTMLElement | null;
  if (bar) top = Math.max(top, bar.getBoundingClientRect().bottom);
  return { box, top };
}

const CARD_GAP = 8;

/**
 * Scroll a card into the side panel so its start shows: a card that is cut off (above, below or
 * under the sticky bar) is brought in with its top just below the bar, or with its bottom at the
 * bottom edge when it fits and was below. `block: 'nearest'` left tall cards with their top hidden.
 */
export function revealCard(el: HTMLElement) {
  const p = paneBox(el);
  if (!p) return el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  const bottom = p.box.getBoundingClientRect().bottom;
  const r = el.getBoundingClientRect();
  if (r.top >= p.top && r.bottom <= bottom) return;
  const room = bottom - p.top - 2 * CARD_GAP;
  const delta = r.top < p.top || r.height > room ? r.top - (p.top + CARD_GAP) : r.bottom - bottom + CARD_GAP;
  p.box.scrollBy({ top: delta, behavior: 'smooth' });
}

/** Last time a comment was activated (click in the page or pane): the pane does not follow the page scroll right after. */
let lastActivated = 0;

/** `cls` (AuthorBook classes) overrides the plain human/AI colour. */
function AuthorChip({ name, ai, cls }: { name: string; ai: boolean; cls?: string }) {
  return <span className={`qw-author-chip ${cls ?? `qw-by-${ai ? 'ai' : 'human'}`}`}>{name || (ai ? 'AI' : 'You')}</span>;
}

/** Author chip of a change, in that author's colour. */
function ChangeAuthor({ ch }: { ch: Change }) {
  const book = useBook();
  return <AuthorChip name={ch.author} ai={!isSelf(ch)} cls={book.cls(ch.author, ch.authorKind)} />;
}

/**
 * "Change author…": credit a change (all the commits it came from) to someone else. Me, the
 * document's other authors, or any name. Stored as an override; git history is untouched.
 */
function ChangeAuthorMenu({ ch, onDone }: { ch: Change; onDone: () => void }) {
  const c = useController();
  const book = useBook();
  const busy = useReview((s) => s.busy);
  const user = useAppState((s) => s.payload?.user ?? '');
  const [other, setOther] = useState('');
  const pick = (name: string, human: boolean) => {
    onDone();
    void c.review.attributeChange(ch.id, name, human ? 'human' : 'ai');
  };
  const others = book.aiAuthors().filter((a) => !(!isSelf(ch) && a.name === ch.author));
  return (
    <div className="qw-attr-menu" onClick={(e) => e.stopPropagation()}>
      <div className="qw-small qw-muted">Who made this change?</div>
      <div className="qw-attr-choices">
        {!isSelf(ch) && (
          <button className="qw-btn qw-btn-sm" disabled={busy} onClick={() => pick(user, true)}>
            <span className="qw-dot qw-by-human" /> Me
          </button>
        )}
        {others.map((a) => (
          <button key={a.name} className="qw-btn qw-btn-sm" disabled={busy} onClick={() => pick(a.name, false)}>
            <span className={`qw-dot ${book.cls(a.name, 'ai')}`} /> {a.name}
          </button>
        ))}
      </div>
      <form
        className="qw-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (other.trim()) pick(other.trim(), false);
        }}
      >
        <input className="qw-input" placeholder="Other… (e.g. Cursor)" value={other} onChange={(e) => setOther(e.target.value)} />
        <button className="qw-btn qw-btn-sm" disabled={busy || !other.trim()} type="submit">
          Set
        </button>
        <button className="qw-btn qw-btn-sm" type="button" onClick={onDone}>
          Cancel
        </button>
      </form>
    </div>
  );
}

const KIND_LABEL: Record<Change['kind'], string> = { insert: 'Inserted', delete: 'Deleted', replace: 'Replaced' };

function words(s: string, n: number, fromEnd: boolean): string {
  const w = s.replace(/\s+/g, ' ').split(' ');
  if (w.length <= n) return s.replace(/\s+/g, ' ');
  return fromEnd ? '…' + w.slice(-n).join(' ') : w.slice(0, n).join(' ') + '…';
}

/** Deleted -> inserted with word-level emphasis, plus a little context. */
export function ChangeSnippet({ c, text }: { c: Change; text: string }) {
  const before = cleanMarkdown(
    text
      .slice(Math.max(0, c.curStart - 80), c.curStart)
      .split(/\n[ \t]*\n/)
      .pop()!
      .replace(/^[\s\S]*<<\}/, '')
      .replace(/\{>>[\s\S]*$/, ''),
  );
  const after = cleanMarkdown(
    text
      .slice(c.curEnd, c.curEnd + 80)
      .split(/\n[ \t]*\n/)[0]
      .replace(/\{>>[\s\S]*$/, '')
      .replace(/^[\s\S]*<<\}/, ''),
  );
  const parts = useMemo(() => {
    const del = cleanMarkdown(c.deleted);
    const ins = cleanMarkdown(c.inserted);
    if (c.kind !== 'replace') return [{ op: c.kind === 'insert' ? 'ins' : 'del', text: c.kind === 'insert' ? ins : del }];
    return diffTokens(tokenize(del), tokenize(ins)).map((r) => ({ op: r.op, text: r.tokens.join('') }));
  }, [c]);
  const long = c.deleted.length + c.inserted.length > 400;
  const au = useBook().cls(c.author, c.authorKind);
  return (
    <div className={`qw-snippet${long ? ' is-long' : ''}`}>
      <span className="qw-ctx">{words(before, 5, true)}</span>
      {parts.map((p, i) =>
        p.op === 'same' ? (
          <span key={i}>{p.text}</span>
        ) : p.op === 'del' ? (
          <del key={i} className={au}>
            {p.text || '¶'}
          </del>
        ) : (
          <ins key={i} className={au}>
            {p.text || '¶'}
          </ins>
        ),
      )}
      <span className="qw-ctx">{words(after, 5, false)}</span>
    </div>
  );
}

const REJECT_CHIPS: Array<{ id: RejectReason; label: string }> = [
  { id: 'meaning', label: 'Meaning wrong' },
  { id: 'style', label: 'Style' },
  { id: 'keep-original', label: 'Keep original' },
  { id: 'not-now', label: 'Not now' },
];

function RejectReasonMenu({ id, onDone }: { id: string; onDone: () => void }) {
  const c = useController();
  const busy = useReview((s) => s.busy);
  const [note, setNote] = useState('');
  const go = (reason?: RejectReason) => {
    onDone();
    void c.review.reject(id, { ...(reason ? { reason } : {}), ...(note.trim() ? { note: note.trim() } : {}) });
  };
  return (
    <div className="qw-reject-menu" onClick={(e) => e.stopPropagation()}>
      <div className="qw-small qw-muted">Reject with reason (shared with assistants):</div>
      <div className="qw-reject-chips">
        {REJECT_CHIPS.map((chip) => (
          <button key={chip.id} type="button" className="qw-btn qw-btn-sm qw-reject-chip" disabled={busy} onClick={() => go(chip.id)}>
            {chip.label}
          </button>
        ))}
      </div>
      <form
        className="qw-row"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <input
          className="qw-input"
          placeholder="Optional note…"
          value={note}
          maxLength={300}
          onChange={(e) => setNote(e.target.value)}
        />
        <button className="qw-btn qw-btn-sm" disabled={busy || !note.trim()} type="submit">
          Reject
        </button>
      </form>
    </div>
  );
}

function ChangeActions({ id, compact, ch }: { id: string; compact?: boolean; ch?: Change }) {
  const c = useController();
  const busy = useReview((s) => s.busy);
  const [attr, setAttr] = useState(false);
  const [why, setWhy] = useState(false);
  const showReason = !ch || !isSelf(ch);
  return (
    <>
      <div className="qw-change-actions">
        <button className="qw-btn qw-btn-sm qw-btn-accept" disabled={busy} onClick={(e) => (e.stopPropagation(), void c.review.accept(id))}>
          <Check aria-hidden />
          Accept
        </button>
        <span className="qw-reject-split">
          <button className="qw-btn qw-btn-sm" disabled={busy} onClick={(e) => (e.stopPropagation(), void c.review.reject(id))}>
            <X aria-hidden />
            Reject
          </button>
          {showReason && (
            <button
              type="button"
              className={`qw-btn qw-btn-sm qw-reject-more${why ? ' is-open' : ''}`}
              disabled={busy}
              aria-label="Reject with a reason"
              aria-expanded={why}
              title="Reject with a reason (helps assistants learn what to avoid)"
              onClick={(e) => {
                e.stopPropagation();
                setAttr(false);
                setWhy(!why);
              }}
            >
              <ChevronDown aria-hidden />
            </button>
          )}
        </span>
        {ch && ch.author === OUTSIDE_EDIT_AUTHOR && (
          <button
            className="qw-btn qw-btn-sm qw-btn-link"
            disabled={busy}
            title="Say who made this edit (it was made outside QWrite; git history is not rewritten)"
            onClick={(e) => {
              e.stopPropagation();
              setWhy(false);
              setAttr(!attr);
            }}
          >
            Who made this?…
          </button>
        )}
      </div>
      {why && <RejectReasonMenu id={id} onDone={() => setWhy(false)} />}
      {ch && attr && <ChangeAuthorMenu ch={ch} onDone={() => setAttr(false)} />}
    </>
  );
}

function ChangeCard({ ch, text }: { ch: Change; text: string }) {
  const c = useController();
  const active = useReview((s) => s.activeChange === ch.id);
  const hidden = useReview((s) => s.hidden[ch.id]);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!active) return;
    const id = requestAnimationFrame(() => ref.current && revealCard(ref.current));
    return () => cancelAnimationFrame(id);
  }, [active]);
  const why = rationale(ch);
  return (
    <li ref={ref} className={`qw-card qw-change-card${active ? ' is-active' : ''}`} onClick={() => c.review.focusChange(ch.id)}>
      <div className="qw-card-head">
        <span className="qw-card-kind">{KIND_LABEL[ch.kind]}</span>
        <ChangeAuthor ch={ch} />
        <span className="qw-card-time" title={ch.date}>
          {relTime(ch.date)}
        </span>
      </div>
      <ChangeSnippet c={ch} text={text} />
      {why && <div className="qw-rationale">{why}</div>}
      {hidden && <div className="qw-muted qw-small">{hidden}</div>}
      <ChangeActions id={ch.id} ch={ch} />
    </li>
  );
}

/** "Track changes": the document's trackHuman setting (your own edits). Others' (AI, collaborators) changes are always tracked. */
export function TrackSwitch() {
  const c = useController();
  const on = useReview((s) => s.trackHuman);
  const label = on === null
    ? 'Unavailable: the running QWrite server is older than this window. Stop QWrite and start it again.'
    : on
    ? 'Track changes is on: your own edits show as tracked changes for review. Edits by others (AI, collaborators) are always tracked.'
    : 'Track changes is off: your own edits are saved to history but not marked up or awaiting approval. Edits by others (AI, collaborators) are always tracked.';
  return (
    <label className="qw-switch" title={label}>
      <button
        type="button"
        role="switch"
        aria-checked={!!on}
        className={`qw-switch-track${on ? ' is-on' : ''}`}
        disabled={on === null}
        onClick={() => void c.review.setTrackHuman(!on)}
      >
        <span className="qw-switch-knob" />
      </button>
      <span>{COPY.review.trackChanges}</span>
    </label>
  );
}

/**
 * Author filter shared by the Changes and Comments tabs: All / Mine / one entry per other author with
 * pending changes or comments. It also limits which changes and comments are marked up in the page.
 */
function AuthorFilterBar() {
  const c = useController();
  const changes = useReview((s) => s.changes);
  useReview((s) => s.filter);
  useReview((s) => s.trackHuman);
  useReview((s) => s.pendingTick);
  const threads = useAppState((s) => s.threads);
  const book = useBook();
  const all = Object.values({ ...c.pendingThreads, ...threads });
  const shown = c.review.effectiveFilter();
  const mine = shown === 'human' || showMine(c.review.store.get().trackHuman, changes) || all.some((t) => threadMatchesFilter(t.entries, 'human', book));
  const per: Array<{ name: string; cls: string }> = countsByAuthor(changes, book).map(({ name, cls }) => ({ name, cls }));
  for (const a of commentAuthors(all, book)) if (!per.some((p) => p.name === a.name)) per.push(a);
  const named = shown.startsWith('by:') ? shown.slice(3) : null;
  if (named && !per.some((p) => p.name === named)) per.push({ name: named, cls: book.cls(named, 'ai') });
  const opts: Array<[ReviewState['filter'], string, string?]> = [
    ['all', 'All'],
    ...(mine ? [['human', 'Mine', 'qw-by-human'] as [ReviewState['filter'], string, string]] : []),
    ...per.map((p) => [byFilter(p.name), p.name, p.cls] as [ReviewState['filter'], string, string]),
  ];
  const cur = shown === 'ai' ? 'all' : shown;
  if (opts.length > 3) {
    const active = opts.find(([k]) => k === cur) ?? opts[0];
    return (
      <div className="qw-author-select-wrap" title="Filter changes and comments by author (here and in the page)">
        {active[2] && <span className={`qw-dot ${active[2]}`} aria-hidden />}
        <select
          className="qw-input qw-author-select"
          aria-label="Filter changes and comments by author"
          value={cur}
          onChange={(e) => c.review.setFilter(e.target.value as ReviewState['filter'])}
        >
          {opts.map(([k, l]) => (
            <option key={k} value={k}>
              {k === 'all' ? 'All authors' : l}
            </option>
          ))}
        </select>
      </div>
    );
  }
  return (
    <div className="qw-seg qw-seg-authors" role="group" aria-label="Filter changes and comments by author">
      {opts.map(([k, l, cls]) => (
        <button
          key={k}
          className={cur === k ? 'is-active' : ''}
          onClick={() => c.review.setFilter(k)}
          title={k === 'all' ? 'All changes and comments' : `Only changes and comments by ${l === 'Mine' ? 'you' : l} (here and in the page)`}
        >
          {cls && <span className={`qw-dot ${cls}`} />}
          {l}
        </button>
      ))}
    </div>
  );
}

function SyncConflictsSection() {
  const c = useController();
  const conflict = useGitUi((s) => s.status?.pendingConflict ?? null);
  const syncing = useGitUi((s) => s.syncing);
  if (!conflict || !conflict.spans.length) return null;
  const who = conflict.theirsAuthor || 'Collaborator';
  return (
    <section className="qw-conflicts" aria-label="Sync conflicts">
      <div className="qw-conflicts-head">
        <span className="qw-conflict-badge">Conflict</span>
        <span className="qw-conflicts-title">
          {conflict.spans.length} overlapping edit{conflict.spans.length === 1 ? '' : 's'} with <b>{who}</b>
        </span>
        <button
          type="button"
          className="qw-link-btn qw-small"
          disabled={syncing}
          onClick={() => void dismissSyncConflict(c)}
          title="Cancel this merge without changing your document"
        >
          Cancel
        </button>
      </div>
      <div className="qw-conflicts-list">
        {conflict.spans.map((sp) => {
          const isStruct = sp.blockKind !== 'paragraph' && sp.blockKind !== 'heading' && sp.blockKind !== 'list';
          return (
            <div key={sp.id} className={`qw-conflict-card${sp.choice ? ' is-chosen' : ''}`}>
              {isStruct && <div className="qw-small qw-muted">Block: {sp.blockKind}</div>}
              <div className="qw-conflict-snippet">
                {sp.before && <span className="qw-ctx">{sp.before}</span>}
                <div className="qw-conflict-side is-ours">
                  <span className="qw-conflict-label">Yours:</span>{' '}
                  <span>{sp.ours.trim() || '(deleted)'}</span>
                </div>
                <div className="qw-conflict-side is-theirs">
                  <span className="qw-conflict-label">{who}:</span>{' '}
                  <span>{sp.theirs.trim() || '(deleted)'}</span>
                </div>
                {sp.after && <span className="qw-ctx">{sp.after}</span>}
              </div>
              <div className="qw-conflict-actions">
                <button
                  type="button"
                  className={`qw-btn qw-btn-sm${sp.choice === 'ours' ? ' qw-btn-primary' : ''}`}
                  disabled={syncing}
                  onClick={() => void resolveSyncConflict(c, { [sp.id]: 'ours' })}
                >
                  Keep yours
                </button>
                <button
                  type="button"
                  className={`qw-btn qw-btn-sm${sp.choice === 'theirs' ? ' qw-btn-primary' : ''}`}
                  disabled={syncing}
                  onClick={() => void resolveSyncConflict(c, { [sp.id]: 'theirs' })}
                >
                  Use {who}&apos;s
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function ChangesTab() {
  const c = useController();
  const changes = useReview((s) => s.changes);
  useReview((s) => s.filter);
  const confirm = useReview((s) => s.confirm);
  const busy = useReview((s) => s.busy);
  const selected = useReview((s) => s.selected.length);
  const text = useAppState((s) => s.payload?.text ?? '');
  const list = c.review.visibleChanges();
  const set = (p: Partial<ReviewState>) => c.review.store.set(p);
  return (
    <div className="qw-review-tab">
      <SyncConflictsSection />
      <div className="qw-review-bar">
        <AuthorFilterBar />
        <div className="qw-nav">
          <button className="qw-btn qw-btn-sm qw-btn-icon" title="Previous change (Alt+[)" aria-label="Previous change" disabled={!list.length} onClick={() => c.review.step(-1)}>
            <ChevronUp aria-hidden />
          </button>
          <button className="qw-btn qw-btn-sm qw-btn-icon" title="Next change (Alt+])" aria-label="Next change" disabled={!list.length} onClick={() => c.review.step(1)}>
            <ChevronDown aria-hidden />
          </button>
        </div>
      </div>
      {selected > 0 && !confirm && (
        <div className="qw-review-bar qw-sel-row">
          <span className="qw-muted qw-small">{selected} in selection</span>
          <span className="qw-row">
            <button className="qw-btn qw-btn-sm qw-btn-accept" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => void c.review.acceptSelected()} title="Accept the changes inside the selection in the page (Ctrl+Alt+Enter)">
              <Check aria-hidden />
              Accept selected
            </button>
            <button className="qw-btn qw-btn-sm" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => void c.review.rejectSelected()} title="Reject the changes inside the selection in the page (Ctrl+Alt+Backspace)">
              <X aria-hidden />
              Reject selected
            </button>
          </span>
        </div>
      )}
      {changes.length > 0 && (
        <div className="qw-review-bar">
          {confirm ? (
            <div className="qw-confirm">
              <span>
                {confirm === 'accept-all' ? 'Accept' : 'Reject'} all {changes.length} change{changes.length > 1 ? 's' : ''}?
              </span>
              <button
                className="qw-btn qw-btn-sm qw-btn-primary"
                disabled={busy}
                onClick={() => void (confirm === 'accept-all' ? c.review.acceptAll() : c.review.rejectAll())}
              >
                Yes
              </button>
              <button className="qw-btn qw-btn-sm" onClick={() => set({ confirm: null })}>
                Cancel
              </button>
            </div>
          ) : (
            <>
              <button className="qw-btn qw-btn-sm" disabled={busy} onClick={() => void c.review.acceptAll()}>
                Accept all
              </button>
              <button className="qw-btn qw-btn-sm" disabled={busy} onClick={() => set({ confirm: 'reject-all' })}>
                Reject all
              </button>
            </>
          )}
        </div>
      )}
      {!list.length && <p className="qw-muted">{changes.length ? 'No changes by this author.' : 'No pending changes. Everything has been reviewed.'}</p>}
      <ul className="qw-cards">
        {list.map((ch) => (
          <ChangeCard key={ch.id} ch={ch} text={text} />
        ))}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------ comments

function Entry({ e, first }: { e: CommentThread['entries'][number]; first: boolean }) {
  const book = useBook();
  const who = book.handle(e.author);
  return (
    <div className={`qw-entry${first ? ' is-first' : ''}`}>
      <div className="qw-entry-head">
        <AuthorChip name={who.human ? book.user || e.author : who.name} ai={!who.human} cls={who.cls} />
        {first && e.to && <span className="qw-muted qw-small">to @{e.to}</span>}
        <span className="qw-card-time" title={relTime(e.date)}>
          {dateTime(e.date)}
        </span>
      </div>
      <div className="qw-entry-body">
        <Mentions body={e.body} />
      </div>
    </div>
  );
}

function ThreadCard({ t, pending }: { t: CommentThread; pending: boolean }) {
  const c = useController();
  const active = useAppState((s) => s.activeThread === t.id);
  const unread = useReview((s) => !!s.unread[t.id]);
  const busy = useReview((s) => s.busy);
  const [reply, setReply] = useState('');
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!active) return;
    lastActivated = Date.now();
    // After the reply box has rendered, so the card's full height is known.
    const id = requestAnimationFrame(() => ref.current && revealCard(ref.current));
    return () => cancelAnimationFrame(id);
  }, [active]);
  const anchor = t.anchor ? cleanMarkdown(t.anchor) : '';
  const doc = c.editor?.state.doc;
  const where = !anchor && doc ? pointContext(doc, t.id) : '';
  const book = useBook();
  const forAi = threadForAi(t, book);
  const byAi = threadIsAi(t, book);
  const waiting = waitingForAi(t, book);
  const firstCls = book.handle(t.entries[0]?.author).cls;
  const send = async () => {
    const body = reply.trim();
    if (!body) return;
    await c.review.reply(t.id, body);
    setReply('');
  };
  return (
    <li
      ref={ref}
      data-thread={t.id}
      className={`qw-card qw-thread-card ${firstCls}${active ? ' is-active' : ''}`}
      onClick={() => c.review.activateThread(t.id)}
    >
      <div className="qw-card-head">
        {unread && <span className="qw-unread" title="New reply" />}
        {anchor ? <span className="qw-anchor-snippet">“{words(anchor, 12, false)}”</span> : <span className="qw-muted qw-small">{where}</span>}
        {forAi && <span className="qw-badge qw-badge-ai">for AI</span>}
        {byAi && <span className="qw-badge qw-badge-ai">AI</span>}
      </div>
      {t.entries.map((e, i) => (
        <Entry key={i} e={e} first={i === 0} />
      ))}
      {waiting && <div className="qw-waiting">Waiting for AI…</div>}
      {pending ? (
        <div className="qw-muted qw-small">Saving…</div>
      ) : (
        active && (
          <div className="qw-reply" onClick={(e) => e.stopPropagation()}>
            <MentionInput
              rows={2}
              placeholder="Reply… (@ to mention)"
              value={reply}
              onValue={setReply}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
              }}
            />
            <div className="qw-row">
              <button className="qw-btn qw-btn-sm qw-btn-primary" disabled={busy || !reply.trim()} onClick={() => void send()}>
                Reply
              </button>
              <div className="qw-tb-spacer" />
              <button className="qw-btn qw-btn-sm" disabled={busy} onClick={() => void c.review.resolve(t.id)}>
                Resolve
              </button>
            </div>
          </div>
        )
      )}
    </li>
  );
}

/**
 * Keep the Comments pane in step with the page: as the page scrolls, the first comment whose anchor
 * is visible in the page is brought to the top of the pane. Paused while the pointer is over the
 * pane, while typing in it, and just after a comment was activated (which scrolls on its own).
 */
function useFollowPage(listRef: { current: HTMLUListElement | null }, ids: string[]) {
  const c = useController();
  const key = ids.join('|');
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const mode = useAppState((s) => s.mode);
  useEffect(() => {
    if (mode !== 'visual') return;
    const view = c.editor?.view;
    const desk = view?.dom.closest('.qw-desk') as HTMLElement | null;
    if (!view || !desk) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: string | null = null;
    const follow = () => {
      const list = listRef.current;
      if (!list || view.isDestroyed) return;
      const p = paneBox(list);
      if (!p || p.box.matches(':hover') || p.box.contains(document.activeElement)) return;
      if (Date.now() - lastActivated < 1200) return;
      const top = desk.getBoundingClientRect().top;
      const bottom = desk.getBoundingClientRect().bottom;
      const inView = (id: string) => {
        const el = view.dom.querySelector(`[data-cid="${CSS.escape(id)}"]`) as HTMLElement | null;
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.bottom > top && r.top < bottom;
      };
      // The open comment stays in the pane while its text is in view; otherwise the first comment in view.
      const active = c.store.get().activeThread;
      let first: string | null = active && idsRef.current.includes(active) && inView(active) ? active : null;
      if (!first) first = idsRef.current.find(inView) ?? null;
      if (!first || first === last) return;
      last = first;
      const card = list.querySelector(`[data-thread="${CSS.escape(first)}"]`) as HTMLElement | null;
      if (!card) return;
      if (first === active) return revealCard(card);
      const delta = card.getBoundingClientRect().top - (p.top + CARD_GAP);
      if (Math.abs(delta) > 2) p.box.scrollBy({ top: delta, behavior: 'smooth' });
    };
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(follow, 120);
    };
    desk.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      desk.removeEventListener('scroll', onScroll);
    };
  }, [c, mode, key, listRef]);
}

export function CommentsTab() {
  const c = useController();
  useAppState((s) => s.threads);
  useAppState((s) => s.derived);
  useReview((s) => s.pendingTick);
  useReview((s) => s.unread);
  useReview((s) => s.filter);
  const all = c.review.orderedThreads();
  const rows = all.filter((r) => c.review.threadVisible(r.thread));
  const nThreads = useAppState((s) => Object.keys(s.threads).length);
  const listRef = useRef<HTMLUListElement>(null);
  useFollowPage(listRef, rows.map((r) => r.thread.id));
  const [showResolved, setShowResolved] = useState(false);
  const [resolved, setResolved] = useState<ResolvedComment[]>([]);
  // The resolved history lives on the server; reload it when shown and when a thread is added or resolved.
  useEffect(() => {
    if (!showResolved) return;
    let live = true;
    api
      .resolvedComments()
      .then((r) => live && setResolved(r.slice().reverse()))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [showResolved, nThreads]);
  return (
    <div className="qw-review-tab">
      <div className="qw-review-bar qw-sticky-bar">
        <button className="qw-btn qw-btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => c.review.openComposer()} title="Comment on the selection (Ctrl+Alt+M, or right-click)">
          <MessageSquarePlus aria-hidden />
          Comment
        </button>
        <label className="qw-check" title="Resolved comments are removed from the document but kept in a history, which the AI can also read (list_comments, include_resolved)">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show resolved
        </label>
      </div>
      <div className="qw-review-bar">
        <AuthorFilterBar />
      </div>
      {!rows.length && <p className="qw-muted">{all.length ? 'No comments by this author.' : 'No open comments. Select text and press Ctrl+Alt+M to add one.'}</p>}
      <ul className="qw-cards" ref={listRef}>
        {rows.map((r) => (
          <ThreadCard key={r.thread.id} t={r.thread} pending={r.pending} />
        ))}
      </ul>
      {showResolved && (
        <>
          <div className="qw-pop-title">Resolved{resolved.length ? ` (${resolved.length})` : ''}</div>
          {!resolved.length && <p className="qw-muted qw-small">No resolved comments yet.</p>}
          <ul className="qw-cards">
            {resolved.map((r, i) => (
              <li key={`${r.id}-${r.resolvedAt}-${i}`} className="qw-card qw-resolved-card">
                {r.anchor && (
                  <div className="qw-card-head">
                    <span className="qw-anchor-snippet">“{words(cleanMarkdown(r.anchor), 12, false)}”</span>
                  </div>
                )}
                {r.entries.map((e, j) => (
                  <Entry key={j} e={e as CommentThread['entries'][number]} first={j === 0} />
                ))}
                <div className="qw-muted qw-small" title={r.resolvedAt}>
                  Resolved by @{r.resolvedBy} {relTime(r.resolvedAt)}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Count({ n, ai }: { n: number; ai?: boolean }) {
  if (!n) return null;
  return <span className={`qw-count${ai ? ' qw-count-ai' : ''}`}>{n}</span>;
}

function ChangesTitle() {
  const n = useReview((s) => s.changes.length);
  return (
    <>
      Changes
      <Count n={n} />
    </>
  );
}

function CommentsTitle() {
  const n = useAppState((s) => Object.keys(s.threads).length);
  const unread = useReview((s) => Object.keys(s.unread).length);
  return (
    <>
      Comments
      <Count n={n} ai={unread > 0} />
    </>
  );
}

export const reviewTabs: SidePanelTab[] = [
  { id: 'changes', title: <ChangesTitle />, render: () => <ChangesTab /> },
  { id: 'comments', title: <CommentsTitle />, render: () => <CommentsTab /> },
];

// ------------------------------------------------------------------ over the page

function ChangePopover() {
  const c = useController();
  const hover = useReview((s) => s.hover);
  const change = useReview((s) => (s.hover ? s.changes.find((x) => x.id === s.hover!.id) : undefined));
  const text = useAppState((s) => s.payload?.text ?? '');
  const mode = useAppState((s) => s.mode);
  if (!hover || !change || mode !== 'visual') return null;
  const why = rationale(change);
  const left = Math.max(8, Math.min(hover.rect.left, window.innerWidth - 340));
  const below = hover.rect.bottom + 230 < window.innerHeight;
  const style = below ? { left, top: hover.rect.bottom + 6 } : { left, bottom: window.innerHeight - hover.rect.top + 6 };
  return (
    <div
      className="qw-popover qw-change-pop"
      style={style}
      onMouseLeave={() => {
        if (!c.review.store.get().hover?.pinned) c.review.store.set({ hover: null });
      }}
    >
      <div className="qw-card-head">
        <span className="qw-card-kind">{KIND_LABEL[change.kind]}</span>
        <ChangeAuthor ch={change} />
        <span className="qw-card-time" title={change.date}>
          {relTime(change.date)}
        </span>
        <div className="qw-tb-spacer" />
        <button className="qw-icon-btn qw-icon-sm" aria-label="Close" onClick={() => c.review.store.set({ hover: null })}>
          <X size={16} aria-hidden />
        </button>
      </div>
      <ChangeSnippet c={change} text={text} />
      {why && <div className="qw-rationale">{why}</div>}
      <ChangeActions id={change.id} ch={change} compact />
    </div>
  );
}

function CommentComposer() {
  const c = useController();
  const comp = useReview((s) => s.composer);
  const [body, setBody] = useState('');
  useEffect(() => {
    if (comp) setBody('');
  }, [comp]);
  if (!comp) return null;
  const post = async () => {
    // Mentioning an AI addresses the comment to it.
    if (await c.review.addComment(body, mentionsAi(body))) setBody('');
  };
  const left = Math.max(8, Math.min(comp.rect.left - 20, window.innerWidth - 340));
  const top = Math.min(comp.rect.bottom + 8, window.innerHeight - 200);
  return (
    <div className="qw-popover qw-composer" style={{ left, top }}>
      <div className="qw-pop-title">Comment</div>
      <MentionInput
        rows={3}
        autoFocus
        value={body}
        aria-label="Comment"
        placeholder="@ to mention"
        onValue={setBody}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void post();
          if (e.key === 'Escape') c.review.closeComposer();
        }}
      />
      <div className="qw-row">
        <div className="qw-tb-spacer" />
        <button className="qw-btn qw-btn-sm" onClick={() => c.review.closeComposer()}>
          Cancel
        </button>
        <button className="qw-btn qw-btn-sm qw-btn-primary" disabled={!body.trim()} onClick={() => void post()}>
          Add
        </button>
      </div>
    </div>
  );
}

/**
 * Small buttons near a non-empty selection: "Comment", and when the selection holds tracked
 * changes, "Accept N" / "Reject N" for just those.
 */
function SelectionCommentButton({ editor }: { editor: Editor | null }) {
  const c = useController();
  const composer = useReview((s) => !!s.composer);
  const n = useReview((s) => s.selected.length);
  const busy = useReview((s) => s.busy);
  const [hasText, setHasText] = useState(false);
  const mode = useAppState((s) => s.mode);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (!editor) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const sel = editor.state.selection;
        const { from, to, empty, $from } = sel;
        // Comments anchor to text in one paragraph; accept / reject also work on a cell or node selection.
        const text = !empty && $from.parent.isTextblock && !!editor.state.doc.textBetween(from, to).trim();
        const changes = c.review.store.get().selected.length > 0;
        if (empty || !editor.view.hasFocus() || !(text || changes)) return setPos(null);
        setHasText(text);
        const end = editor.view.coordsAtPos(sel.ranges[sel.ranges.length - 1].$to.pos);
        const page = editor.view.dom.getBoundingClientRect();
        setPos({ left: page.right + 12, top: end.top - 4 });
      }, 120);
    };
    const hide = () => setTimeout(() => !editor.view.hasFocus() && setPos(null), 150);
    editor.on('selectionUpdate', update);
    editor.on('blur', hide);
    const desk = editor.view.dom.closest('.qw-desk');
    const onScroll = () => setPos(null);
    desk?.addEventListener('scroll', onScroll);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('blur', hide);
      desk?.removeEventListener('scroll', onScroll);
      clearTimeout(t);
    };
  }, [editor]);
  if (!pos || composer || mode !== 'visual' || (!hasText && !n)) return null;
  const plural = n > 1 ? `${n} changes` : 'change';
  return (
    <div className="qw-sel-bar" style={{ left: pos.left, top: pos.top }} onMouseDown={(e) => e.preventDefault()}>
      {hasText && (
        <button
          className="qw-sel-comment"
          title="Comment (Ctrl+Alt+M)"
          onClick={() => {
            setPos(null);
            c.review.openComposer();
          }}
        >
          <MessageSquarePlus aria-hidden />
          Comment
        </button>
      )}
      {n > 0 && (
        <>
          <button className="qw-sel-comment qw-btn-accept" disabled={busy} title={`Accept the ${plural} in the selection (Ctrl+Alt+Enter)`} onClick={() => void c.review.acceptSelected()}>
            <Check aria-hidden />
            Accept {n > 1 ? n : ''}
          </button>
          <button className="qw-sel-comment" disabled={busy} title={`Reject the ${plural} in the selection (Ctrl+Alt+Backspace)`} onClick={() => void c.review.rejectSelected()}>
            <X aria-hidden />
            Reject {n > 1 ? n : ''}
          </button>
        </>
      )}
    </div>
  );
}

/** Me / the document's AI authors / Other…: who wrote some text. Used by the outside-edit prompt. */
function AuthorPicker({ onPick }: { onPick: (name: string, human: boolean) => void }) {
  const book = useBook();
  const user = useAppState((s) => s.payload?.user ?? '');
  const [other, setOther] = useState<string | null>(null);
  return (
    <>
      <div className="qw-attr-choices">
        <button className="qw-btn qw-btn-sm" onClick={() => onPick(user, true)}>
          <span className="qw-dot qw-by-human" /> Me
        </button>
        {book.aiAuthors().map((a) => (
          <button key={a.name} className="qw-btn qw-btn-sm" onClick={() => onPick(a.name, false)}>
            <span className={`qw-dot ${book.cls(a.name, 'ai')}`} /> {a.name}
          </button>
        ))}
        {other === null && (
          <button className="qw-btn qw-btn-sm" onClick={() => setOther('')}>
            Other…
          </button>
        )}
      </div>
      {other !== null && (
        <form
          className="qw-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (other.trim()) onPick(other.trim(), false);
          }}
        >
          <input className="qw-input" autoFocus placeholder="e.g. Claude, ChatGPT, Cursor" value={other} onChange={(e) => setOther(e.target.value)} />
          <button className="qw-btn qw-btn-sm qw-btn-primary" type="submit" disabled={!other.trim()}>
            Set
          </button>
        </form>
      )}
    </>
  );
}

/**
 * Non-blocking question after an edit made outside QWrite (the document's outsideEditAuthor is
 * 'ask'): who made it? Choosing re-attributes those commits; closing leaves them as "Outside edit".
 */
function OutsideEditPrompt() {
  const c = useController();
  const prompt = useReview((s) => s.outsidePrompt);
  const [always, setAlways] = useState(false);
  useEffect(() => {
    if (!prompt) setAlways(false);
  }, [prompt]);
  if (!prompt) return null;
  return (
    <div className="qw-outside-prompt" role="dialog" aria-label="Who made this change?">
      <div className="qw-row">
        <strong>The file was changed outside QWrite. Who made this change?</strong>
        <div className="qw-tb-spacer" />
        <button className="qw-icon-btn qw-icon-sm" aria-label="Not now" title="Not now (keep it as “Outside edit”)" onClick={() => c.review.dismissOutside()}>
          <X size={16} aria-hidden />
        </button>
      </div>
      <AuthorPicker onPick={(name, human) => void c.review.answerOutside(name, human ? 'human' : 'ai', always)} />
      <label className="qw-check">
        <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} /> Always use this for this document
      </label>
    </div>
  );
}

/** Active change/thread highlighting and the flash animation, as dynamic CSS. */
function ReviewStyles() {
  const active = useReview((s) => s.activeChange);
  const thread = useAppState((s) => s.activeThread);
  const flash = useReview((s) => s.flash);
  const c = useController();
  useReview((s) => s.filter);
  useReview((s) => s.pendingTick);
  useAppState((s) => s.threads);
  const esc = (s: string) => s.replace(/["\\]/g, '\\$&');
  let css = '';
  // Comments filtered out by author: no highlight in the page.
  for (const r of c.review.orderedThreads())
    if (!c.review.threadVisible(r.thread)) {
      const id = esc(r.thread.id);
      css += `.qw-doc .qw-comment[data-cid="${id}"]{background:none;border-bottom-color:transparent;cursor:text}.qw-doc .qw-comment-point[data-cid="${id}"]{display:none}`;
    }
  if (active) css += `.qw-doc [data-change="${esc(active)}"]{outline:2px solid rgba(60,90,140,.45);outline-offset:1px;border-radius:2px}`;
  if (thread) css += `.qw-doc .qw-comment[data-cid="${esc(thread)}"]{background:#f7dd77}.qw-doc .qw-comment-point[data-cid="${esc(thread)}"]{background:#c9a21c}`;
  if (flash) {
    const sel = flash.kind === 'change' ? `[data-change="${esc(flash.id)}"]` : `[data-cid="${esc(flash.id)}"]`;
    const anim = `qw-flash-${flash.n % 2}`;
    css += `.qw-doc ${sel}{animation:${anim} 1.2s ease-out 1}`;
  }
  return <style>{css}</style>;
}

export function ReviewOverlays({ editor }: { editor: Editor | null }) {
  const c = useController();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && (e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key === 'Backspace') && c.review.store.get().selected.length) {
        e.preventDefault();
        void (e.key === 'Enter' ? c.review.acceptSelected() : c.review.rejectSelected());
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === ']' || e.key === '[' || e.code === 'BracketRight' || e.code === 'BracketLeft')) {
        e.preventDefault();
        c.review.step(e.key === ']' || e.code === 'BracketRight' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [c]);
  return (
    <>
      <ReviewStyles />
      <OutsideEditPrompt />
      <ChangePopover />
      <CommentComposer />
      <SelectionCommentButton editor={editor} />
      <ContextMenu editor={editor} />
    </>
  );
}

// ------------------------------------------------------------------ toolbar + status bar

export function ReviewToolbar() {
  const c = useController();
  const view = useReview((s) => s.view);
  const mode = useAppState((s) => s.mode);
  const views: Array<[ReviewView, string, string]> = [
    ['markup', COPY.review.views.markup.label, COPY.review.views.markup.title],
    ['none', COPY.review.views.none.label, COPY.review.views.none.title],
    ['authorship', COPY.review.views.authorship.label, COPY.review.views.authorship.title],
  ];
  return (
    <div className="qw-tb-group">
      <button
        className="qw-tb-btn qw-tb-labelled"
        title={COPY.review.commentTitle}
        disabled={mode !== 'visual'}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => c.review.openComposer()}
      >
        <MessageSquarePlus aria-hidden />
        {COPY.review.commentButton}
      </button>
      <select className="qw-style-select qw-view-select" value={view} title={COPY.review.reviewViewTitle} onChange={(e) => c.review.setView(e.target.value as ReviewView)}>
        {views.map(([v, l, t]) => (
          <option key={v} value={v} title={t}>
            {l}
          </option>
        ))}
      </select>
      <TrackSwitch />
    </div>
  );
}

function wordCount(editor: Editor): number {
  const t = editor.state.doc.textBetween(0, editor.state.doc.content.size, ' ', ' ');
  const m = t.match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu);
  return m ? m.length : 0;
}

/**
 * Status bar button that shows the HTML render (the proof's HTML) full screen: a deck's Reveal.js slides
 * ("Presentation mode") or a document's HTML page ("Reading view"). In the desktop app it opens a window of its
 * own (Esc ends it; a deck's S opens the presenter view), else a browser tab.
 */
function PresentButton() {
  const c = useController();
  const deck = useAppState((s) => isDeck(s.payload?.meta as Record<string, unknown> | undefined));
  const [busy, setBusy] = useState(false);
  const present = async () => {
    setBusy(true);
    // A browser opens the tab now (a popup after an await is blocked), and is sent to the page when it is ready.
    const tab = desktop?.present ? null : window.open('about:blank', '_blank');
    try {
      await c.flush();
      const r = await api.proof('html');
      if (!r.ok || !r.name) throw new Error(r.error || `The ${deck ? 'slides' : 'document'} could not be rendered (see the proof pane for the log).`);
      const url = `${location.origin}/api/proof/file?name=${encodeURIComponent(r.name)}`;
      if (desktop?.present) await desktop.present(url);
      else if (tab) tab.location.href = url;
      else window.open(url, '_blank');
    } catch (e) {
      tab?.close();
      c.toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const Icon = deck ? Presentation : BookOpen;
  return (
    <button
      className="qw-status-btn qw-present-btn"
      disabled={busy}
      onClick={() => void present()}
      title={deck ? 'Show the slides full screen (Reveal.js). Esc ends the show; S opens the presenter view with your notes.' : 'Read the HTML output full screen. Esc closes it.'}
    >
      <Icon aria-hidden size={13} />
      {busy ? COPY.review.rendering : deck ? COPY.review.presentationMode : COPY.review.readingView}
    </button>
  );
}

export function StatusBar({ editor }: { editor: Editor | null }) {
  const c = useController();
  const [words, setWords] = useState(0);
  const changes = useReview((s) => s.changes);
  const view = useReview((s) => s.view);
  const threads = useAppState((s) => s.threads);
  const connected = useAppState((s) => s.connected);
  const loaded = useAppState((s) => !!s.payload);
  useEffect(() => {
    if (!editor) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      clearTimeout(t);
      t = setTimeout(() => setWords(wordCount(editor)), 400);
    };
    run();
    editor.on('update', run);
    editor.on('transaction', run);
    return () => {
      editor.off('update', run);
      editor.off('transaction', run);
      clearTimeout(t);
    };
  }, [editor]);
  const trackHuman = useReview((s) => s.trackHuman);
  const book = useBook();
  const mine = changes.filter((x) => isSelf(x)).length;
  const ai = changes.length - mine;
  const per = countsByAuthor(changes, book);
  const list = Object.values(threads);
  const waiting = list.filter((t) => waitingForAi(t, book)).length;
  // Authors in the authorship view: the human, then everyone else who wrote some of the text.
  const authorship = useReview((s) => s.response?.authorship);
  const legend = useMemo(() => {
    const names: string[] = [];
    for (const a of authorship ?? []) if (!isSelf(a) && !names.includes(a.author)) names.push(a.author);
    return names;
  }, [authorship]);
  const go = (tab: string, filter?: ReviewState['filter']) => {
    if (filter) c.review.setFilter(filter);
    c.store.set({ sideTab: tab });
    setPanes({ right: true });
  };
  return (
    <footer className="qw-status">
      {loaded ? (
        <button className="qw-status-words" onClick={openStats} title="Document statistics: readability, sections and who wrote what">
          {`${words.toLocaleString()} words`}
        </button>
      ) : (
        <span />
      )}
      {loaded && <PageStatus editor={editor} />}
      {showMine(trackHuman, changes) && (
        <button className="qw-status-btn" onClick={() => go('changes', 'human')} title="Your pending changes">
          <span className="qw-dot qw-by-human" /> {mine} mine
        </button>
      )}
      {trackHuman !== null && (
        <button
          className="qw-status-btn qw-muted"
          onClick={() => go('changes')}
          title={trackHuman ? 'Your edits are tracked for review (switch in the toolbar)' : 'Your edits are saved but not tracked (switch in the toolbar)'}
        >
          {trackHuman ? 'Track changes: on' : 'Track changes: off'}
        </button>
      )}
      {per.length > 1 ? (
        <span className="qw-status-authors">
          {per.map((p) => (
            <button key={p.name} className="qw-status-btn" onClick={() => go('changes', byFilter(p.name))} title={`Pending changes by ${p.name}`}>
              <span className={`qw-dot ${p.cls}`} /> {p.n} {p.name}
            </button>
          ))}
        </span>
      ) : (
        <button
          className="qw-status-btn"
          onClick={() => go('changes', per[0] ? byFilter(per[0].name) : 'all')}
          title={per[0] ? `Pending changes by ${per[0].name}` : 'Pending changes by AI authors'}
        >
          <span className={`qw-dot ${per[0]?.cls ?? 'qw-by-ai qw-col-c0'}`} /> {ai} AI
        </button>
      )}
      <button className="qw-status-btn" onClick={() => go('comments')}>
        {list.length} open comment{list.length === 1 ? '' : 's'}
        {waiting > 0 && ` · ${waiting} waiting for AI`}
      </button>
      {view === 'authorship' && (
        <span className="qw-legend">
          <span className="qw-auth qw-by-human">You</span>
          {legend.length ? (
            legend.map((n) => (
              <span key={n} className={`qw-auth ${book.cls(n, 'ai')}`}>
                {n}
              </span>
            ))
          ) : (
            <span className="qw-auth qw-by-ai qw-col-c0">AI</span>
          )}
        </span>
      )}
      <div className="qw-tb-spacer" />
      <ProofStatus />
      {loaded && <PresentButton />}
      <span className={connected ? 'qw-conn' : 'qw-conn is-off'}>{connected ? '● Connected' : '○ Not connected'}</span>
    </footer>
  );
}
