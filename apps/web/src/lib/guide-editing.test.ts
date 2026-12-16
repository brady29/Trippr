import { describe, expect, it } from "vitest";
import { mentionQuery, prefixLines, wrapSelection } from "./guide-editing";

describe("guide editing", () => {
  it("finds the @words being typed before the caret", () => {
    expect(mentionQuery("Try @pan", 8)).toEqual({ start: 4, end: 8, q: "pan" });
    expect(mentionQuery("@", 1)).toEqual({ start: 0, end: 1, q: "" });
    expect(mentionQuery("Try @Giant Panda", 16)).toEqual({ start: 4, end: 16, q: "Giant Panda" });
    // An email address, a finished mention and text after the caret don't count.
    expect(mentionQuery("me@example.com", 14)).toBeNull();
    expect(mentionQuery("[@Pandas](idea:a1) ", 19)).toBeNull();
    expect(mentionQuery("@pan then more", 4)).toEqual({ start: 0, end: 4, q: "pan" });
  });

  it("wraps the selection, or a placeholder, and unwraps it again", () => {
    expect(wrapSelection("a big day", { start: 2, end: 5 }, "**", "**", "bold")).toEqual({ text: "a **big** day", selectionStart: 4, selectionEnd: 7 });
    expect(wrapSelection("a **big** day", { start: 4, end: 7 }, "**", "**", "bold")).toEqual({ text: "a big day", selectionStart: 2, selectionEnd: 5 });
    expect(wrapSelection("", { start: 0, end: 0 }, "[", "](https://)", "link text")).toEqual({ text: "[link text](https://)", selectionStart: 1, selectionEnd: 10 });
  });

  it("starts the selected lines with a prefix, or takes it off", () => {
    const listed = prefixLines("one\ntwo\nthree", { start: 1, end: 5 }, "- ");
    expect(listed.text).toBe("- one\n- two\nthree");
    expect(prefixLines(listed.text, { start: 2, end: 9 }, "- ").text).toBe("one\ntwo\nthree");
    expect(prefixLines("Title", { start: 0, end: 0 }, "## ").text).toBe("## Title");
  });
});
