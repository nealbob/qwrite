import { describe, expect, it } from "vitest";
import { EditorState } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { DocBlock } from "@qwrite/core/types";
import { toPM } from "../pandoc/doc";
import { pandoc, schema } from "../pandoc/testutil";
import {
  deckSlides,
  moveSlide,
  slideAt,
  slideOption,
  withSlideOption,
} from "./deck";
import { slideSteps } from "./plugin";

function load(md: string): PMNode {
  const blocks: DocBlock[] = pandoc(md).map((b, i) => ({
    id: `b${i}`,
    index: i,
    start: 0,
    end: 0,
    source: "",
    kind: "other",
    ast: [b],
  }));
  return toPM(blocks, schema);
}

const DECK = `# Part one

## First

Some words here.

::: notes
Say this.
:::

## Second {transition="fade"}

- a
- b

---

Untitled slide text.
`;

describe("deck model", () => {
  it("splits the document into slides at headings at or above the slide level and at rules", () => {
    const slides = deckSlides(load(DECK), 2);
    expect(slides.map((s) => [s.title, s.level, s.rule, s.hasNotes])).toEqual([
      ["Part one", 1, false, false],
      ["First", 2, false, true],
      ["Second", 2, false, false],
      ["", 0, true, false],
    ]);
    expect(slides[1].words).toBe(4);
    expect(slides[1].notesWords).toBe(2);
    // Slide level 1: the ## headings are ordinary text.
    expect(deckSlides(load(DECK), 1).map((s) => s.title)).toEqual([
      "Part one",
      "",
    ]);
    expect(slideAt(slides, slides[2].from + 3)).toBe(2);
    expect(slideAt(slides, 0)).toBe(0);
  });

  it("moves a slide with all its blocks", () => {
    const doc = load(DECK);
    const slides = deckSlides(doc, 2);
    const tr = moveSlide(EditorState.create({ doc }).tr, slides, 2, 1)!;
    expect(deckSlides(tr.doc, 2).map((s) => s.title)).toEqual([
      "Part one",
      "Second",
      "First",
      "",
    ]);
    // The notes went with their slide.
    expect(deckSlides(tr.doc, 2)[2].hasNotes).toBe(true);
    const end = moveSlide(
      EditorState.create({ doc }).tr,
      slides,
      0,
      slides.length,
    )!;
    expect(deckSlides(end.doc, 2).map((s) => s.title)).toEqual([
      "First",
      "Second",
      "",
      "Part one",
    ]);
    expect(moveSlide(EditorState.create({ doc }).tr, slides, 1, 2)).toBeNull();
  });

  it("reads and writes a slide's options on its heading, keeping its other attributes", () => {
    const doc = load(DECK);
    const head = doc.nodeAt(deckSlides(doc, 2)[2].heading!)!;
    expect(slideOption(head, "transition")).toBe("fade");
    expect(withSlideOption(head, "background-color", "#000000")[2]).toEqual([
      ["transition", "fade"],
      ["background-color", "#000000"],
    ]);
    expect(withSlideOption(head, "transition", "")[2]).toEqual([]);
  });
});

describe("build steps", () => {
  const steps = (md: string, incremental = false) => {
    const doc = load(md);
    const nodes: Array<{ node: PMNode; pos: number }> = [];
    doc.forEach((node, pos) => nodes.push({ node, pos }));
    return slideSteps(nodes, incremental).map(
      ([from, , n]) => `${doc.nodeAt(from)!.type.name}:${n}`,
    );
  };

  it("numbers fragments and the items of incremental lists in order, skipping notes", () => {
    expect(
      steps(
        "::: {.fragment}\nA\n:::\n\n::: incremental\n- x\n- y\n:::\n\n::: notes\n::: {.fragment}\nN\n:::\n:::\n",
      ),
    ).toEqual(["div:1", "listItem:2", "listItem:3"]);
    expect(steps("- x\n- y\n")).toEqual([]);
    expect(steps("- x\n- y\n", true)).toEqual(["listItem:1", "listItem:2"]);
    expect(steps("::: nonincremental\n- x\n:::\n", true)).toEqual([]);
  });
});
