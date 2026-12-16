/** Text edits behind the guide editor's toolbar and its @ place picker. Pure, so they're tested without a browser. */

export interface Edit {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

type Range = { start: number; end: number };

/** The "@words" being typed just before the caret, when there is one: where it starts and what it says. */
export function mentionQuery(text: string, caret: number): { start: number; end: number; q: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^\s@[\]()]{0,40}(?: [^\s@[\]()]{1,40}){0,3})$/u.exec(before);
  if (!m) return null;
  const start = before.length - m[2]!.length - 1;
  return { start, end: caret, q: m[2]! };
}

/** Wrap the selection (or a placeholder) in markers, leaving the inside selected. Wrapped already: unwrap. */
export function wrapSelection(text: string, { start, end }: Range, before: string, after: string, placeholder: string): Edit {
  const inner = text.slice(start, end);
  if (inner && text.slice(start - before.length, start) === before && text.slice(end, end + after.length) === after) {
    return {
      text: text.slice(0, start - before.length) + inner + text.slice(end + after.length),
      selectionStart: start - before.length,
      selectionEnd: end - before.length,
    };
  }
  const words = inner || placeholder;
  return {
    text: text.slice(0, start) + before + words + after + text.slice(end),
    selectionStart: start + before.length,
    selectionEnd: start + before.length + words.length,
  };
}

/** Start each selected line with a prefix ("## ", "- "); when they all have it already, take it off. */
export function prefixLines(text: string, { start, end }: Range, prefix: string): Edit {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const nextBreak = text.indexOf("\n", end);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const lines = text.slice(lineStart, lineEnd).split("\n");
  const all = lines.every((l) => l.startsWith(prefix));
  const changed = lines.map((l) => (all ? l.slice(prefix.length) : l.startsWith(prefix) ? l : prefix + l)).join("\n");
  return {
    text: text.slice(0, lineStart) + changed + text.slice(lineEnd),
    selectionStart: lineStart,
    selectionEnd: lineStart + changed.length,
  };
}
