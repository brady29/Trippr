import { describe, expect, it } from "vitest";
import type { AssistantThread } from "@gadaboo/contracts";
import { changeToastText, diffKind, undoneLine, withChangeUndone } from "./assistant";

describe("diffKind", () => {
  it("tells a before/after line's change", () => {
    expect(diffKind({ before: "Tokyo · 4 nights", after: "Tokyo · 4 nights" })).toBe("same");
    expect(diffKind({ before: null, after: "Kyoto · 2 nights" })).toBe("added");
    expect(diffKind({ before: "Osaka · 3 nights", after: null })).toBe("removed");
    expect(diffKind({ before: "Tokyo · 4 nights", after: "Tokyo · 5 nights" })).toBe("changed");
  });
});

describe("agent changes", () => {
  const card = { changeSetId: "cs_1", routeId: "r", summary: "Added Chengdu for 2 nights after Chongqing.", lines: [], diffs: [], status: "applied" as const, via: "agent" as const };
  const thread = {
    enabled: true,
    reason: null,
    dailyLimit: 30,
    usedToday: 1,
    canPropose: true,
    turns: [{ role: "assistant" as const, text: "Done.", at: "", changes: [card] }],
  } as AssistantThread;

  it("marks a change card undone after Undo", () => {
    const next = withChangeUndone(thread, "cs_1", "2027-01-01T00:00:00Z");
    expect(next!.turns[0]!.changes![0]).toMatchObject({ status: "undone", undoneAt: "2027-01-01T00:00:00Z" });
    expect(withChangeUndone(thread, "cs_other", "x")!.turns[0]!.changes![0]!.status).toBe("applied");
  });

  it("words the toast for someone else's change", () => {
    expect(changeToastText("Added Chengdu for 2 nights after Chongqing. You're now home on Jun 14, 2 days later.", "Sam", false)).toBe(
      "Gadaboo added Chengdu for 2 nights after Chongqing for Sam",
    );
    expect(changeToastText("Added Chengdu.", "Sam", true)).toBe("Sam undid a change: Added Chengdu.");
  });

  it("says who undid a change", () => {
    expect(undoneLine({ undoneAt: null, undoneBy: null })).toBeNull();
    expect(undoneLine({ undoneAt: "x", undoneBy: { id: "u", name: "Kim" } })).toBe("Undone by Kim");
  });
});
