/** `@name` in comments: finding them, and what is being typed. Pure: unit-tested. */
import { isAiHandle } from './comments';

const MENTION = /(?<![\p{L}\p{N}_.@-])@([\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*)/gu;

/** The body cut at its mentions: `[text, handle, text, handle, …, text]`. */
export function splitMentions(body: string): string[] {
  return body.split(MENTION);
}

export function mentionsAi(body: string): boolean {
  return splitMentions(body).some((part, i) => i % 2 === 1 && isAiHandle(part));
}

/** The `@…` ending at the caret: where its `@` is and what follows it, else null. */
export function typedMention(text: string, caret: number): { at: number; query: string } | null {
  const m = /(?:^|[^\p{L}\p{N}_.@-])@([\p{L}\p{N}_.-]*)$/u.exec(text.slice(0, caret));
  return m ? { at: caret - m[1].length - 1, query: m[1].toLowerCase() } : null;
}
