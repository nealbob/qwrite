import { describe, expect, it } from "vitest";
import { deckFormat, deckLevel, deckOutline } from "./deck.js";

const TEXT = `---
title: T
format:
  qwrite-revealjs: default
---

# Part one

## First {background-color="black"}

Some words here.

::: notes
Say this.
:::

## Second

::: {.incremental}
- a
- b
:::

---

Untitled.
`;

describe("deck outline", () => {
  it("knows a deck by its first format and reads its slide level", () => {
    expect(
      deckFormat({ format: { "qwrite-revealjs": { "slide-level": 1 } } }),
    ).toEqual({ key: "qwrite-revealjs", options: { "slide-level": 1 } });
    expect(
      deckFormat({ format: { html: "default", revealjs: "default" } }),
    ).toBeNull();
    expect(deckLevel({ format: { revealjs: { "slide-level": 1 } } })).toBe(1);
    expect(deckLevel({ format: "revealjs" })).toBe(2);
  });

  it("lists the slides with their lines, notes and builds", () => {
    const s = deckOutline(TEXT, 2, true);
    expect(
      s.map((x) => [x.num, x.line, x.title, x.section, x.notes, x.builds]),
    ).toEqual([
      [2, 7, "Part one", true, false, false],
      [3, 9, "First", false, true, false],
      [4, 17, "Second", false, false, true],
      [5, 24, "", false, false, false],
    ]);
    expect(s[1].words).toBe(4);
  });
});
