import { describe, expect, it } from "vitest";
import { cleanGuideMarkdown, guideExcerpt, guideMentions, guidePlainText, mentionMarkdown, parseGuide, parseInline } from "../src/guide-markdown";

describe("guide Markdown", () => {
  it("reads headings, paragraphs and bullet lists", () => {
    const blocks = parseGuide("# Chengdu\n\nPandas first.\nThen tea.\n\n- Jinli Street\n- Hotpot\n  with friends\n### Getting around");
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "paragraph", "list", "heading"]);
    expect(blocks[0]).toEqual({ kind: "heading", level: 2, inline: [{ kind: "text", text: "Chengdu" }] });
    expect(blocks[1]).toEqual({ kind: "paragraph", inline: [{ kind: "text", text: "Pandas first. Then tea." }] });
    expect(blocks[2]).toEqual({
      kind: "list",
      items: [[{ kind: "text", text: "Jinli Street" }], [{ kind: "text", text: "Hotpot with friends" }]],
    });
    expect(blocks[3]).toMatchObject({ kind: "heading", level: 3 });
  });

  it("reads bold, italic, links and place mentions", () => {
    expect(parseInline("A **big** _quiet_ *park* by [the river](https://example.com/r) and [@Senso-ji](idea:act_1).")).toEqual([
      { kind: "text", text: "A " },
      { kind: "strong", children: [{ kind: "text", text: "big" }] },
      { kind: "text", text: " " },
      { kind: "em", children: [{ kind: "text", text: "quiet" }] },
      { kind: "text", text: " " },
      { kind: "em", children: [{ kind: "text", text: "park" }] },
      { kind: "text", text: " by " },
      { kind: "link", href: "https://example.com/r", text: "the river" },
      { kind: "text", text: " and " },
      { kind: "mention", id: "act_1", label: "Senso-ji" },
      { kind: "text", text: "." },
    ]);
    // snake_case and lone stars stay as they are.
    expect(parseInline("my_file_name costs 2 * 3")).toEqual([{ kind: "text", text: "my_file_name costs 2 * 3" }]);
  });

  it("never makes a link out of anything but a web address", () => {
    for (const href of ["javascript:alert`1`", "data:text/html,hi", "/trips/x", "vbscript:x", "JaVaScRiPt:void0"]) {
      expect(parseInline(`[click](${href})`)).toEqual([{ kind: "text", text: "click" }]);
    }
    expect(parseInline("[click](javascript:alert(1))").some((p) => p.kind === "link")).toBe(false);
    expect(parseInline("[@x](idea:bad id)")).toEqual([{ kind: "text", text: "[@x](idea:bad id)" }]);
    expect(parseInline("[@x](idea:../../etc)")).toEqual([{ kind: "text", text: "@x" }]);
  });

  it("keeps HTML as text, and strips it before a guide is stored", () => {
    expect(parseInline("<script>alert(1)</script>")).toEqual([{ kind: "text", text: "<script>alert(1)</script>" }]);
    expect(cleanGuideMarkdown("Hi <b>there</b><script>x()</script>\r\n\r\n\r\n\r\n<!-- note -->I <3 it<img src=x onerror=alert(1)>\u0007")).toBe(
      "Hi therex()\n\nI <3 it",
    );
  });

  it("lists mentions once each, in order, and makes plain text and excerpts", () => {
    const md = `## Day one\n\n${mentionMarkdown("a1", "Giant [Panda] Base")} then ${mentionMarkdown("b2", "Jinli")}\n\n- ${mentionMarkdown("a1", "Pandas again")}`;
    expect(md).toContain("[@Giant Panda Base](idea:a1)");
    expect(guideMentions(md)).toEqual(["a1", "b2"]);
    expect(guidePlainText("**Bold** [site](https://x.y)")).toBe("Bold site");
    expect(guideExcerpt(md, 20)).toBe("Giant Panda Base…");
    expect(guideExcerpt("Short.")).toBe("Short.");
  });
});
