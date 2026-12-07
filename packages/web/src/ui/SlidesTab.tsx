/**
 * The Slides tab of the left pane, for a deck (docs/SLIDES_PLAN.md, phase 3): the settings of the slide holding
 * the cursor (transition, background, auto-animate, speaker notes), written as attributes on its heading
 * (`## Results {transition="fade"}`), and the list of slides: click to go, drag to move a slide with all its text.
 */
import { GripVertical, StickyNote } from "lucide-react";
import { useEffect, useReducer, useState } from "react";
import type { Editor } from "@tiptap/core";
import { SLIDE_TRANSITIONS } from "@qwrite/core";
import { useAppState, useController } from "./context";
import { useStore } from "../state/store";
import { pageLayout } from "../page/plugin";
import { deckSlideLevel } from "../page/style";
import {
  deckSlides,
  moveSlide,
  slideAt,
  slideOption,
  withSlideOption,
  type DeckSlide,
  type SlideKey,
} from "../page/deck";
import { resolveMetaFields } from "../pandoc/shortcode";

const NONE: number[] = [];

/** Re-render on every editor transaction (text and selection). */
function useEditorTick(editor: Editor | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!editor) return;
    editor.on("transaction", tick);
    return () => {
      editor.off("transaction", tick);
    };
  }, [editor]);
}

export function SlidesTab() {
  const c = useController();
  const mode = useAppState((s) => s.mode);
  const meta = useAppState((s) => s.payload?.meta) as
    Record<string, unknown> | undefined;
  const editor = c.editor;
  useEditorTick(editor);
  const level = deckSlideLevel(meta);
  const over = useStore(pageLayout, (l) => l.over) ?? NONE;
  if (mode === "source")
    return (
      <p className="qw-muted qw-small">
        The slide list and slide settings work in Visual mode. In Source, a
        slide&apos;s settings are attributes on its heading, as in{" "}
        <code>## Results {'{transition="fade"}'}</code>.
      </p>
    );
  if (!editor) return null;
  const slides = deckSlides(editor.state.doc, level);
  const cur = slideAt(slides, editor.state.selection.from);
  // The title slide is slide 1 when the document has a title (as the page view and Reveal.js count).
  const first = meta?.title ? 2 : 1;
  return (
    <div className="qw-slides-tab">
      <SlideSettings
        editor={editor}
        slide={slides[cur] ?? null}
        num={cur + first}
        level={level}
      />
      <h3 className="qw-side-h">Slides</h3>
      <SlideList
        editor={editor}
        slides={slides}
        cur={cur}
        first={first}
        level={level}
        over={over}
        meta={meta}
      />
    </div>
  );
}

function SlideList(props: {
  editor: Editor;
  slides: DeckSlide[];
  cur: number;
  first: number;
  level: number;
  over: number[];
  meta: Record<string, unknown> | undefined;
}) {
  const c = useController();
  const { editor, slides, cur, first, level, over, meta } = props;
  const title = meta?.title
    ? resolveMetaFields(String(meta.title), meta)
    : null;
  const [drag, setDrag] = useState<number | null>(null);
  const [drop, setDrop] = useState<number | null>(null);
  const end = () => {
    setDrag(null);
    setDrop(null);
  };
  const onDrop = () => {
    if (drag !== null && drop !== null) {
      const tr = moveSlide(editor.state.tr, slides, drag, drop);
      if (tr) editor.view.dispatch(tr.scrollIntoView());
    }
    end();
  };
  return (
    <ol
      className="qw-slide-list"
      onDragLeave={(e) =>
        !e.currentTarget.contains(e.relatedTarget as Node) && setDrop(null)
      }
    >
      {title !== null && (
        <li className="qw-slide-row is-title">
          <span className="qw-slide-num">1</span>
          <span className="qw-slide-title">{title || "Title slide"}</span>
        </li>
      )}
      {slides.map((s, i) => {
        const num = i + first;
        const section = s.heading !== null && s.level < level;
        const cls = [
          "qw-slide-row",
          i === cur ? "is-current" : "",
          section ? "is-section" : "",
          drag === i ? "is-dragging" : "",
          drop === i ? "drop-before" : "",
          drop === slides.length && i === slides.length - 1 ? "drop-after" : "",
        ].join(" ");
        return (
          <li
            key={`${i}:${s.from}`}
            className={cls}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", String(num));
              setDrag(i);
            }}
            onDragOver={(e) => {
              if (drag === null) return;
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setDrop(e.clientY > r.top + r.height / 2 ? i + 1 : i);
            }}
            onDrop={(e) => {
              e.preventDefault();
              onDrop();
            }}
            onDragEnd={end}
          >
            <GripVertical size={12} className="qw-slide-grip" aria-hidden />
            <button
              className="qw-slide-go"
              onClick={() => c.goTo(s.heading ?? s.from)}
              title={`Slide ${num}: drag to move it with all its text`}
            >
              <span className="qw-slide-num">{num}</span>
              <span className="qw-slide-title">
                {s.title ? (
                  resolveMetaFields(s.title, meta)
                ) : (
                  <em>{s.rule ? "(no title)" : "(before the first slide)"}</em>
                )}
              </span>
              {s.hasNotes && (
                <StickyNote
                  size={11}
                  className="qw-slide-notes"
                  aria-label="has speaker notes"
                />
              )}
              {over.includes(num) && (
                <span className="qw-slide-over" title="Too long for the slide">
                  long
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

const TRANSITION_LABEL: Record<string, string> = {
  "": "Deck default",
  none: "None",
  fade: "Fade",
  slide: "Slide",
  convex: "Convex",
  concave: "Concave",
  zoom: "Zoom",
};

function SlideSettings({
  editor,
  slide,
  num,
  level,
}: {
  editor: Editor;
  slide: DeckSlide | null;
  num: number;
  level: number;
}) {
  const c = useController();
  if (!slide)
    return (
      <p className="qw-muted qw-small">
        No slides yet: Slide &gt; New slide starts one.
      </p>
    );
  const head =
    slide.heading !== null ? editor.state.doc.nodeAt(slide.heading) : null;
  const set = (key: SlideKey, value: string) => {
    const pos = slide.heading;
    const node = pos !== null ? editor.state.doc.nodeAt(pos) : null;
    if (pos === null || !node) return;
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        pattr: withSlideOption(node, key, value),
      }),
    );
  };
  const notes = () => {
    if (
      !editor.state.selection.from ||
      editor.state.selection.from < slide.from ||
      editor.state.selection.from > slide.to
    )
      c.goTo(slide.heading ?? slide.from);
    c.insertNotes(level);
  };
  return (
    <section className="qw-slide-settings" aria-label="Slide settings">
      <h3 className="qw-side-h">
        Slide {num}
        {slide.title && <span className="qw-muted"> · {slide.title}</span>}
      </h3>
      {!head ? (
        slide.rule ? (
          <p className="qw-small qw-muted">
            This slide starts with <code>---</code> and has no title. To set its
            options, give it a heading (it can be empty:{" "}
            <code>## {'{background-color="black"}'}</code>).
          </p>
        ) : (
          <p className="qw-small qw-muted">
            This text comes before the first slide heading.
          </p>
        )
      ) : (
        <Fields head={head} set={set} />
      )}
      <div className="qw-slide-field">
        <span>Speaker notes</span>
        <button className="qw-btn qw-btn-sm" onClick={notes}>
          {slide.hasNotes
            ? `Go to notes (${slide.notesWords} words)`
            : "Add notes"}
        </button>
      </div>
      <p className="qw-small qw-muted qw-slide-hint">
        Reveal.js settings, also in its PDF. PowerPoint shows the slide plain.
      </p>
    </section>
  );
}

function Fields({
  head,
  set,
}: {
  head: NonNullable<ReturnType<Editor["state"]["doc"]["nodeAt"]>>;
  set: (key: SlideKey, value: string) => void;
}) {
  const transition = slideOption(head, "transition");
  const bg = slideOption(head, "background-color");
  const img = slideOption(head, "background-image");
  const anim = slideOption(head, "auto-animate");
  const [imgDraft, setImgDraft] = useState(img);
  useEffect(() => setImgDraft(img), [img]);
  const hexBg = /^#[0-9a-f]{6}$/i.test(bg) ? bg : "#ffffff";
  return (
    <>
      <label className="qw-slide-field">
        <span>Transition</span>
        <select
          value={transition}
          onChange={(e) => set("transition", e.target.value)}
        >
          {[
            "",
            ...SLIDE_TRANSITIONS,
            ...(transition &&
            !(SLIDE_TRANSITIONS as readonly string[]).includes(transition)
              ? [transition]
              : []),
          ].map((t) => (
            <option key={t} value={t}>
              {TRANSITION_LABEL[t] ?? t}
            </option>
          ))}
        </select>
      </label>
      <div className="qw-slide-field">
        <span>Background</span>
        <input
          type="color"
          value={hexBg}
          onChange={(e) => set("background-color", e.target.value)}
          aria-label="Background colour"
        />
        {bg ? (
          <button
            className="qw-link-btn qw-small"
            onClick={() => set("background-color", "")}
          >
            None
          </button>
        ) : (
          <span className="qw-small qw-muted">deck&apos;s</span>
        )}
      </div>
      <label className="qw-slide-field">
        <span>Picture</span>
        <input
          type="text"
          placeholder="assets/photo.jpg or a URL"
          value={imgDraft}
          onChange={(e) => setImgDraft(e.target.value)}
          onBlur={() =>
            imgDraft.trim() !== img && set("background-image", imgDraft.trim())
          }
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      </label>
      <label
        className="qw-slide-field qw-slide-check"
        title="Moves matching text and pictures smoothly from the previous slide (which needs auto-animate too)"
      >
        <input
          type="checkbox"
          checked={anim === "true"}
          onChange={(e) => set("auto-animate", e.target.checked ? "true" : "")}
        />
        <span>Auto-animate from the slide before</span>
      </label>
    </>
  );
}
