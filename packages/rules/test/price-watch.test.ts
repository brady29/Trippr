import { describe, expect, it } from "vitest";
import { watchAlert, watchAlertText } from "../src";

describe("watchAlert: drops against the price when the watch started", () => {
  const watch = { thresholdPct: 15, baselineCad: 200 };

  it("says nothing for a small drop, a rise or no price", () => {
    expect(watchAlert(watch, 180)).toBeNull(); // 10%
    expect(watchAlert(watch, 230)).toBeNull();
    expect(watchAlert(watch, null)).toBeNull();
    expect(watchAlert(watch, 0)).toBeNull();
  });

  it("tells a drop at or past the threshold, with how far it fell", () => {
    expect(watchAlert(watch, 170)).toEqual({ reason: "drop", priceCad: 170, downCad: 30, downPct: 15 });
    expect(watchAlert(watch, 142)).toEqual({ reason: "drop", priceCad: 142, downCad: 58, downPct: 29 });
  });

  it("uses each watch's own threshold", () => {
    expect(watchAlert({ thresholdPct: 5, baselineCad: 200 }, 188)).toMatchObject({ reason: "drop", downPct: 6 });
    expect(watchAlert({ thresholdPct: 40, baselineCad: 200 }, 142)).toBeNull();
  });

  it("can't tell a drop before the first price is known", () => {
    expect(watchAlert({ thresholdPct: 15, baselineCad: null }, 50)).toBeNull();
  });
});

describe("watchAlert: targets", () => {
  it("tells a price at or under the target even when the drop is small", () => {
    expect(watchAlert({ thresholdPct: 15, baselineCad: 200, targetCad: 190 }, 190)).toEqual({ reason: "target", priceCad: 190, downCad: 10, downPct: 5 });
  });

  it("tells a target hit with no starting price, or above it", () => {
    expect(watchAlert({ thresholdPct: 15, baselineCad: null, targetCad: 300 }, 250)).toMatchObject({ reason: "target", downCad: 0 });
    expect(watchAlert({ thresholdPct: 15, baselineCad: 200, targetCad: 300 }, 250)).toMatchObject({ reason: "target", downCad: 0, downPct: 0 });
  });

  it("says nothing above the target unless the drop is past the threshold", () => {
    expect(watchAlert({ thresholdPct: 15, baselineCad: 200, targetCad: 150 }, 180)).toBeNull();
    expect(watchAlert({ thresholdPct: 15, baselineCad: 200, targetCad: 100 }, 160)).toMatchObject({ reason: "drop" });
  });
});

describe("watchAlert: one notice per low", () => {
  it("stays quiet while the price is no lower than the last notice, and speaks when it falls further", () => {
    const watch = { thresholdPct: 15, baselineCad: 200, lastAlertCad: 160 };
    expect(watchAlert(watch, 160)).toBeNull();
    expect(watchAlert(watch, 165)).toBeNull();
    expect(watchAlert(watch, 150)).toMatchObject({ reason: "drop", downCad: 50 });
  });
});

describe("watchAlertText", () => {
  it("reads like the spec", () => {
    expect(watchAlertText("Chengdu to Xi'an", { reason: "drop", priceCad: 142, downCad: 38, downPct: 21 })).toBe(
      "Chengdu to Xi'an is $142, down $38 since you started watching. Book or keep waiting.",
    );
  });

  it("names the target when the price didn't fall, and a unit for stays", () => {
    expect(watchAlertText("Toronto to Tokyo", { reason: "target", priceCad: 900, downCad: 0, downPct: 0 }, { targetCad: 950 })).toBe(
      "Toronto to Tokyo is $900, at or under your target of $950. Book or keep waiting.",
    );
    expect(watchAlertText("The typical price in Shinjuku", { reason: "drop", priceCad: 1200, downCad: 300, downPct: 20 }, { unit: "a night" })).toBe(
      "The typical price in Shinjuku is $1,200 a night, down $300 since you started watching. Book or keep waiting.",
    );
  });
});
