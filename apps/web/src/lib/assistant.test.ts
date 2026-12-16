import { describe, expect, it } from "vitest";
import { diffKind } from "./assistant";

describe("diffKind", () => {
  it("tells a before/after line's change", () => {
    expect(diffKind({ before: "Tokyo · 4 nights", after: "Tokyo · 4 nights" })).toBe("same");
    expect(diffKind({ before: null, after: "Kyoto · 2 nights" })).toBe("added");
    expect(diffKind({ before: "Osaka · 3 nights", after: null })).toBe("removed");
    expect(diffKind({ before: "Tokyo · 4 nights", after: "Tokyo · 5 nights" })).toBe("changed");
  });
});
