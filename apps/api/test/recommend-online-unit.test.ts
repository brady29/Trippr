import { describe, expect, it } from "vitest";
import type { ShownOutcome, SwipeOutcome } from "../src/repositories/recommend";
import { onlineMetrics, positionBucket, swipeMetrics } from "../src/services/recommend/online";

const row = (over: Partial<ShownOutcome>): ShownOutcome => ({
  because: "similar",
  basis: "group_taste",
  ranker: "model",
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
        row({ vote: -1, votedAt: "2027-01-12T00:00:00Z", because: "tag", position: 9, ranker: "rules" }),
      ],
      "2026-07-01",
    );
    expect(m).toMatchObject({ shown: 4, taken: 2, turnedDown: 1, takenRate: 0.5, enough: false, since: "2026-07-01" });
    expect(m.byReason.find((r) => r.because === "similar")).toMatchObject({ shown: 2, taken: 1 });
    expect(m.byPosition.map((p) => p.position)).toEqual([1, 2, 3, 6]);
    expect(m.byRanker).toEqual([
      { ranker: "model", shown: 3, taken: 2, turnedDown: 0, takenRate: 0.667 },
      { ranker: "rules", shown: 1, taken: 0, turnedDown: 1, takenRate: 0 },
    ]);
  });

  it("is empty but well formed with nothing shown", () => {
    expect(onlineMetrics([], "2026-07-01")).toMatchObject({ shown: 0, takenRate: null, byReason: [], byPosition: [], byRanker: [], swipes: { swipes: 0, yesRate: null, enough: false } });
  });
});

describe("swipeMetrics", () => {
  const swipe = (dir: string, over: Partial<SwipeOutcome> = {}): SwipeOutcome => ({ dir, position: 1, source: "model", ranker: "model", ...over });

  it("counts yes and must do as yes, leaves skips out of the rate, and groups by ranker, source and position", () => {
    const m = swipeMetrics(
      [
        swipe("yes"),
        swipe("must", { position: 4 }),
        swipe("no", { position: 7, source: "explore" }),
        swipe("skip", { position: 12 }),
        swipe("no", { position: 30, source: "rules", ranker: "rules" }),
        swipe("yes", { position: null, source: "unknown", ranker: "unknown" }),
      ],
      "2026-07-01",
    );
    expect(m).toMatchObject({ swipes: 6, yes: 3, no: 2, skip: 1, yesRate: 0.6, enough: false });
    expect(m.byRanker.find((g) => g.key === "model")).toMatchObject({ swipes: 4, yes: 2, no: 1, skip: 1, yesRate: 0.667 });
    expect(m.bySource.find((g) => g.key === "explore")).toMatchObject({ swipes: 1, yesRate: 0 });
    expect(m.byPosition.map((g) => g.key)).toEqual(["1-5", "6-10", "11-20", "21+", "unknown"]);
    expect(m.byPosition.find((g) => g.key === "11-20")).toMatchObject({ skip: 1, yesRate: null });
  });

  it("buckets positions", () => {
    expect([1, 5, 6, 10, 11, 20, 21, null].map(positionBucket)).toEqual(["1-5", "1-5", "6-10", "6-10", "11-20", "11-20", "21+", "unknown"]);
  });
});
