/**
 * A deck's slides in the editor document (docs/SLIDES_PLAN.md, phase 3): the slide list in the left pane, the
 * slide settings, moving a slide. A slide starts at a heading at or above the slide level or at a `---` rule
 * (as Quarto starts them); blocks before the first such start are a slide of their own.
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

export interface DeckSlide {
  /** Document range of the slide's blocks (top level). */
  from: number;
  to: number;
  /** Position of the heading that starts it, or null (a `---` rule, or text before the first slide). */
  heading: number | null;
  /** The heading's level (0 when there is none): a level above the slide level is a section slide. */
  level: number;
  title: string;
  /** Starts with a `---` rule. */
  rule: boolean;
  hasNotes: boolean;
  /** Words on the slide, speaker notes left out. */
  words: number;
  notesWords: number;
}

type Attr = [string, string[], Array<[string, string]>];
const attrOf = (n: PMNode): Attr =>
  (n.attrs.pattr as Attr | undefined) ?? ["", [], []];
const isNotes = (n: PMNode) =>
  n.type.name === "div" && attrOf(n)[1].includes("notes");
const countWords = (s: string) =>
  (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

export function deckSlides(doc: PMNode, level: number): DeckSlide[] {
  const out: DeckSlide[] = [];
  let cur: DeckSlide | null = null;
  doc.forEach((node, offset) => {
    const isHeading =
      node.type.name === "heading" && (node.attrs.level as number) <= level;
    const isRule = node.type.name === "horizontalRule";
    if (isHeading || isRule || !cur) {
      cur = {
        from: offset,
        to: offset + node.nodeSize,
        heading: isHeading ? offset : null,
        level: isHeading ? (node.attrs.level as number) : 0,
        title: isHeading ? node.textContent : "",
        rule: isRule,
        hasNotes: false,
        words: 0,
        notesWords: 0,
      };
      out.push(cur);
    } else cur.to = offset + node.nodeSize;
    if (isRule) return;
    if (isNotes(node)) {
      cur.hasNotes = true;
      cur.notesWords += countWords(node.textContent);
    } else cur.words += countWords(node.textContent);
  });
  return out;
}

/** The index of the slide holding `pos`, or -1. */
/**
 * Does the deck open with a cover block (`::: {.cover}` first in the text)? It is then the title slide, in place of
 * the one made from the front matter (server/src/cover.ts deck_cover), so there is no separate title slide.
 */
export function deckHasCover(doc: PMNode): boolean {
  const n = doc.firstChild;
  return !!n && n.type.name === "div" && attrOf(n)[1].includes("cover");
}

/** The deck has a title slide made from the front matter: a title, and no cover block first. */
export function deckTitleSlide(meta: Record<string, unknown> | undefined | null, doc: PMNode | null): boolean {
  return meta?.title !== undefined && meta?.title !== null && !(doc && deckHasCover(doc));
}

export function slideAt(slides: DeckSlide[], pos: number): number {
  let k = slides.length ? 0 : -1;
  for (let i = 0; i < slides.length; i++) if (slides[i].from <= pos) k = i;
  return k;
}

/** Move slide `i` to just before slide `j` (`j === slides.length`: to the end). Null when nothing moves. */
export function moveSlide(
  tr: Transaction,
  slides: DeckSlide[],
  i: number,
  j: number,
): Transaction | null {
  if (
    i < 0 ||
    i >= slides.length ||
    j < 0 ||
    j > slides.length ||
    j === i ||
    j === i + 1
  )
    return null;
  const s = slides[i];
  const slice = tr.doc.slice(s.from, s.to);
  const target =
    j === slides.length ? slides[slides.length - 1].to : slides[j].from;
  tr.delete(s.from, s.to);
  tr.insert(tr.mapping.map(target, j > i ? 1 : -1), slice.content);
  return tr;
}

/** Slide options Reveal.js reads from the heading's attributes. */
export const SLIDE_KEYS = [
  "transition",
  "background-color",
  "background-image",
  "background-opacity",
  "auto-animate",
] as const;
export type SlideKey = (typeof SLIDE_KEYS)[number];

/** The heading's value for `key` ('' when unset). */
export function slideOption(heading: PMNode, key: SlideKey): string {
  return attrOf(heading)[2].find(([k]) => k === key)?.[1] ?? "";
}

/** The heading's attributes with `key` set to `value` ('' removes it); the id, classes and other keys are kept. */
export function withSlideOption(
  heading: PMNode,
  key: SlideKey,
  value: string,
): Attr {
  const [id, cls, kvs] = attrOf(heading);
  const rest = kvs.filter(([k]) => k !== key);
  return [id, cls, value ? [...rest, [key, value]] : rest];
}
