/**
 * A deck's slides read from its markdown (docs/SLIDES_PLAN.md): where each slide starts, its title, and whether
 * it has speaker notes and builds. For agents (MCP `get_document`) and anything else that has only the text.
 * Slides start as Quarto starts them: a heading at or above the slide level, or a `---` rule.
 */
import { splitBlocks } from "./blocks.js";
import { isSlideFormat } from "./template.js";

export interface DeckOutlineSlide {
  /** 1-based, counting the title slide as 1 when the document has a title. */
  num: number;
  /** 1-based line of the heading or rule that starts it (0 for text before the first slide). */
  line: number;
  title: string;
  /** A section title slide (a heading above the slide level). */
  section: boolean;
  notes: boolean;
  /** Has `.fragment` / `.incremental` builds. */
  builds: boolean;
  words: number;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The deck's slide format and its options, or null when the document is not a deck (its first format is not a slide format). */
export function deckFormat(
  meta: Record<string, unknown> | null | undefined,
): { key: string; options: Record<string, unknown> } | null {
  const f = meta?.format;
  const entries: Array<[string, unknown]> =
    typeof f === "string"
      ? [[f, null]]
      : Array.isArray(f)
        ? f.flatMap((e) =>
            typeof e === "string"
              ? [[e, null] as [string, unknown]]
              : isObj(e)
                ? Object.entries(e)
                : [],
          )
        : isObj(f)
          ? Object.entries(f)
          : [];
  const first = entries[0];
  if (!first || !isSlideFormat(first[0])) return null;
  return { key: first[0], options: isObj(first[1]) ? first[1] : {} };
}

/** The slide level: `slide-level` in the slide format's options or the front matter, else 2. */
export function deckLevel(
  meta: Record<string, unknown> | null | undefined,
): number {
  const d = deckFormat(meta);
  const v = Number(d?.options["slide-level"] ?? meta?.["slide-level"]);
  return Number.isFinite(v) && v >= 1 && v <= 6 ? Math.floor(v) : 2;
}

const words = (s: string) =>
  (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

function headingOf(source: string): { level: number; title: string } | null {
  const lines = source.split(/\r?\n/);
  const atx = /^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t#]*$/.exec(lines[0]);
  let level = 0;
  let title = "";
  if (atx) {
    level = atx[1].length;
    title = atx[2] ?? "";
  } else if (lines.length >= 2 && /^[ \t]{0,3}=+[ \t]*$/.test(lines[1]))
    [level, title] = [1, lines[0]];
  else if (lines.length >= 2 && /^[ \t]{0,3}-+[ \t]*$/.test(lines[1]))
    [level, title] = [2, lines[0]];
  else return null;
  return { level, title: title.replace(/\s*\{[^}]*\}\s*$/, "").trim() };
}

/** The slides of a deck's text. `hasTitle`: the front matter has a title (the title slide is then slide 1). */
export function deckOutline(
  text: string,
  level: number,
  hasTitle: boolean,
): DeckOutlineSlide[] {
  const out: DeckOutlineSlide[] = [];
  let cur: DeckOutlineSlide | null = null;
  const lineAt = (offset: number) => text.slice(0, offset).split("\n").length;
  for (const b of splitBlocks(text)) {
    if (b.kind === "yaml") continue;
    const lead = /^\s*/.exec(b.source)![0].length;
    const src = b.source.slice(lead);
    const h = b.kind === "heading" ? headingOf(src) : null;
    const starts = (h && h.level <= level) || b.kind === "hr";
    if (starts || !cur) {
      cur = {
        num: 0,
        line: starts ? lineAt(b.start + lead) : 0,
        title: h && starts ? h.title : "",
        section: !!h && h.level < level,
        notes: false,
        builds: false,
        words: h && starts ? words(h.title) : 0,
      };
      out.push(cur);
      if (starts) continue;
    }
    if (b.kind === "div") {
      const open = src.split(/\r?\n/)[0];
      if (/^:{3,}\s*(\{[^}]*\.?notes\b[^}]*\}|notes\b)/.test(open)) {
        cur.notes = true;
        continue;
      }
      if (
        /\.(fragment|incremental)\b|^:{3,}\s*(incremental|fragment)\b/.test(
          b.source,
        )
      )
        cur.builds = true;
    }
    cur.words += words(
      b.source.replace(/^:{3,}.*$/gm, "").replace(/[#*_`>[\]()]/g, " "),
    );
  }
  out.forEach((s, i) => (s.num = i + (hasTitle ? 2 : 1)));
  return out;
}
