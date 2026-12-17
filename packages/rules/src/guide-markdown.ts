/**
 * Guides written by members (spec feature 10) are a small Markdown: headings, paragraphs, bullet lists, bold,
 * italic, web links and place mentions. Everything else is plain text. There is no raw HTML: the parser never
 * produces any, the web renders the blocks as React elements (so text is always escaped), and the API strips tags
 * before it stores a guide.
 *
 * A place mention is a link to an idea in the guide's trip: `[@Senso-ji](idea:act_123)`. The editor writes it when
 * someone types @ and picks a place; it shows as the idea's card.
 */

export type GuideInline =
  | { kind: "text"; text: string }
  | { kind: "strong"; children: GuideInline[] }
  | { kind: "em"; children: GuideInline[] }
  | { kind: "link"; href: string; text: string }
  | { kind: "mention"; id: string; label: string };

export type GuideBlock =
  | { kind: "heading"; level: 2 | 3; inline: GuideInline[] }
  | { kind: "paragraph"; inline: GuideInline[] }
  | { kind: "list"; items: GuideInline[][] };

/** The longest guide, in characters of Markdown. */
export const GUIDE_MAX_CHARS = 20_000;

const MENTION_ID = /^[\w-]{1,64}$/;
const SAFE_HREF = /^https?:\/\/[^\s<>"']+$/i;

// A link, then bold, then italic with * or with _ (not inside a word, so snake_case stays as it is).
const INLINE = /\[([^\]\n]{1,300})\]\(([^()\s]{1,600})\)|\*\*(?=\S)(.+?)\*\*|\*(?=[^*\s])([^*]+?)\*|(?<![\p{L}\p{N}_])_(?=[^_\s])([^_]+?)_(?![\p{L}\p{N}_])/gu;

function linkOrText(label: string, href: string): GuideInline {
  if (label.startsWith("@") && href.startsWith("idea:")) {
    const id = href.slice(5);
    const name = label.slice(1).trim();
    if (MENTION_ID.test(id) && name) return { kind: "mention", id, label: name };
  }
  // Anything that isn't a plain web address (javascript:, data:, relative paths) loses its link and keeps its words.
  if (SAFE_HREF.test(href)) return { kind: "link", href, text: label };
  return { kind: "text", text: label };
}

/** The inline pieces of one line or paragraph. */
export function parseInline(text: string, depth = 0): GuideInline[] {
  const out: GuideInline[] = [];
  const push = (piece: GuideInline) => {
    const last = out[out.length - 1];
    if (piece.kind === "text" && last?.kind === "text") last.text += piece.text;
    else if (piece.kind !== "text" || piece.text) out.push(piece);
  };
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    const index = m.index ?? 0;
    if (index > at) push({ kind: "text", text: text.slice(at, index) });
    if (m[1] !== undefined && m[2] !== undefined) push(linkOrText(m[1], m[2]));
    else if (m[3] !== undefined) push(depth < 3 ? { kind: "strong", children: parseInline(m[3], depth + 1) } : { kind: "text", text: m[3] });
    else {
      const inner = m[4] ?? m[5] ?? "";
      push(depth < 3 ? { kind: "em", children: parseInline(inner, depth + 1) } : { kind: "text", text: inner });
    }
    at = index + m[0].length;
  }
  if (at < text.length) push({ kind: "text", text: text.slice(at) });
  return out;
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;

/** The blocks of a guide, in order. */
export function parseGuide(markdown: string): GuideBlock[] {
  const blocks: GuideBlock[] = [];
  let para: string[] = [];
  let list: string[] | null = null;
  const flushPara = () => {
    if (para.length) blocks.push({ kind: "paragraph", inline: parseInline(para.join(" ")) });
    para = [];
  };
  const flushList = () => {
    if (list?.length) blocks.push({ kind: "list", items: list.map((item) => parseInline(item)) });
    list = null;
  };
  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const heading = HEADING.exec(line.trim());
    if (heading) {
      flushPara();
      flushList();
      blocks.push({ kind: "heading", level: heading[1]!.length <= 2 ? 2 : 3, inline: parseInline(heading[2]!.trim()) });
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      flushPara();
      (list ??= []).push(bullet[1]!.trim());
      continue;
    }
    if (list) {
      // An indented line goes on with the bullet above it; anything else ends the list.
      if (/^\s/.test(raw)) {
        list[list.length - 1] += ` ${line.trim()}`;
        continue;
      }
      flushList();
    }
    para.push(line.trim());
  }
  flushPara();
  flushList();
  return blocks;
}

function inlineText(pieces: GuideInline[]): string {
  return pieces
    .map((p) => (p.kind === "text" ? p.text : p.kind === "link" ? p.text : p.kind === "mention" ? p.label : inlineText(p.children)))
    .join("");
}

function inlineMentions(pieces: GuideInline[], out: string[]) {
  for (const p of pieces) {
    if (p.kind === "mention") out.push(p.id);
    else if (p.kind === "strong" || p.kind === "em") inlineMentions(p.children, out);
  }
}

const blockInlines = (b: GuideBlock): GuideInline[][] => (b.kind === "list" ? b.items : [b.inline]);

/** The ids of the ideas a guide mentions, each once, in the order they first appear. */
export function guideMentions(markdown: string): string[] {
  const ids: string[] = [];
  for (const block of parseGuide(markdown)) for (const inline of blockInlines(block)) inlineMentions(inline, ids);
  return [...new Set(ids)];
}

/** The guide as plain text, one block per line. */
export function guidePlainText(markdown: string): string {
  return parseGuide(markdown)
    .flatMap((b) => blockInlines(b).map(inlineText))
    .join("\n");
}

/** The opening words, for a guide's card. */
export function guideExcerpt(markdown: string, max = 160): string {
  const text = parseGuide(markdown)
    .filter((b) => b.kind !== "heading")
    .flatMap((b) => blockInlines(b).map(inlineText))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
}

/** The Markdown for a place mention. Brackets in the name would end the link early, so they go. */
export function mentionMarkdown(id: string, title: string): string {
  const name = title.replace(/[[\]()]/g, "").replace(/\s+/g, " ").trim() || "place";
  return `[@${name}](idea:${id})`;
}

/**
 * What the API stores: HTML tags and comments removed (they would only ever show as text, but nobody should have to
 * read them), control characters dropped, line endings and runs of blank lines tidied.
 */
export function cleanGuideMarkdown(markdown: string): string {
  return markdown
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?(-->|$)/g, "")
    .replace(/<\/?[a-zA-Z][^<>]*>/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
