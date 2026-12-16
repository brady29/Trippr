import { describe, expect, it } from "vitest";
import { othersWatching, watchSummary } from "./watch";

describe("watchSummary", () => {
  it("says what the watch waits for", () => {
    expect(watchSummary({ thresholdPct: 15, targetCad: null, baselineCad: 1000 })).toBe("You'll hear if it drops 15% below $1,000.");
    expect(watchSummary({ thresholdPct: 20, targetCad: 900, baselineCad: 1000 })).toBe("You'll hear if it drops 20% below $1,000, or reaches $900.");
    expect(watchSummary({ thresholdPct: 15, targetCad: 150, baselineCad: 200 }, "a night")).toBe("You'll hear if it drops 15% below $200 a night, or reaches $150 a night.");
  });

  it("explains a watch with no price yet", () => {
    expect(watchSummary({ thresholdPct: 15, targetCad: null, baselineCad: null })).toBe("You'll hear if it drops 15% from the first price found.");
  });
});

describe("othersWatching", () => {
  it("names the others by first name", () => {
    expect(othersWatching([])).toBe("");
    expect(othersWatching([{ name: "Ana Li", mine: true }])).toBe("");
    expect(othersWatching([{ name: "Sam Park", mine: false }])).toBe("Sam watches this.");
    expect(othersWatching([{ name: "Ana", mine: true }, { name: "Sam Park", mine: false }])).toBe("Sam also watches this.");
    expect(othersWatching([{ name: "Sam", mine: false }, { name: "Rae", mine: false }, { name: "Jo", mine: false }])).toBe("Sam, Rae and Jo watch this.");
  });
});
