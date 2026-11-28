import { describe, expect, it } from "vitest";
import type { ShownOutcome } from "../src/repositories/recommend";
import { onlineMetrics } from "../src/services/recommend/online";

const row = (over: Partial<ShownOutcome>): ShownOutcome => ({
  because: "similar",
  basis: "group_taste",
  position: 1,
  shownAt: "2027-01-10T10:00:00Z",
  vote: null,
  votedAt: null,
  planned: false,
  ...over,
});

describe("onlineMetrics", () => {
  it("counts a vote up after showing, or a plan, as taken, and a vote down as turned down", () => {
    const m = onlineMetrics(
      [
        row({ vote: 1, votedAt: "2027-01-11T00:00:00Z" }),
        // A vote from before it was shown doesn't count for the suggestion.
        row({ vote: 1, votedAt: "2027-01-01T00:00:00Z", position: 2 }),
        row({ planned: true, because: "rank", position: 3 }),
        row({ vote: -1, votedAt: "2027-01-12T00:00:00Z", because: "tag", position: 9 }),
      ],
      "2026-07-01",
    );
    expect(m).toMatchObject({ shown: 4, taken: 2, turnedDown: 1, takenRate: 0.5, enough: false, since: "2026-07-01" });
    expect(m.byReason.find((r) => r.because === "similar")).toMatchObject({ shown: 2, taken: 1 });
    expect(m.byPosition.map((p) => p.position)).toEqual([1, 2, 3, 6]);
  });

  it("is empty but well formed with nothing shown", () => {
    expect(onlineMetrics([], "2026-07-01")).toMatchObject({ shown: 0, takenRate: null, byReason: [], byPosition: [] });
  });
});
