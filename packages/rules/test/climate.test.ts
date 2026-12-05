import { describe, expect, it } from "vitest";
import { monthlyNormals, stayClimate, stayClimateChip, stayClimateText, stayMonthsText, type ClimateMonth, type DailyWeather } from "../src/climate";

const day = (date: string, highC: number | null, lowC: number | null, rainMm: number | null): DailyWeather => ({ date, highC, lowC, rainMm });

describe("monthlyNormals", () => {
  it("averages highs and lows, and gives the rain and rainy days of an average month", () => {
    const days = [
      // Two Mays: 3 mm over one rainy day, then 20 mm over two.
      day("2024-05-01", 20, 10, 3),
      day("2024-05-02", 22, 12, 0.4),
      day("2025-05-01", 24, 14, 15),
      day("2025-05-02", 26, 16, 5),
      day("2025-06-01", 30, 20, null),
      // A gap in the record doesn't count.
      day("2025-06-02", null, null, 9),
    ];
    expect(monthlyNormals(days)).toEqual([
      { month: 5, highC: 23, lowC: 13, rainMm: 12, rainDays: 1.5 },
      { month: 6, highC: 30, lowC: 20, rainMm: 0, rainDays: 0 },
    ]);
    expect(monthlyNormals([])).toEqual([]);
  });
});

describe("stayClimate", () => {
  const months: ClimateMonth[] = [
    { month: 5, highC: 22.5, lowC: 14.9, rainMm: 153, rainDays: 12.2 },
    { month: 6, highC: 25.7, lowC: 19.1, rainMm: 182, rainDays: 14.2 },
    { month: 8, highC: 33.4, lowC: 26, rainMm: 131, rainDays: 20 },
    { month: 1, highC: 2, lowC: -8, rainMm: 5, rainDays: 1 },
  ];

  it("says what a stay inside one month is usually like", () => {
    const c = stayClimate(months, "2027-05-10", "2027-05-14")!;
    expect(c).toEqual({ highC: 23, lowC: 15, days: 5, rainyDays: 2, months: [5], feel: null, wet: false });
    expect(stayClimateChip(c)).toBe("23° / 15° · rain 2 of 5 days");
    expect(stayClimateText(c)).toBe("Usually about 23° by day and 15° at night in May, with rain on about 2 of your 5 days.");
  });

  it("blends the months a stay crosses, day by day", () => {
    const c = stayClimate(months, "2027-05-30", "2027-06-02")!;
    expect(c.months).toEqual([5, 6]);
    expect(c.days).toBe(4);
    // Two days of May and two of June.
    expect(c.highC).toBe(24);
    expect(c.lowC).toBe(17);
    expect(stayMonthsText(c)).toBe("May and June");
  });

  it("flags heat, cold and a wet month", () => {
    expect(stayClimate(months, "2027-08-01", "2027-08-04")).toMatchObject({ feel: "hot", wet: true, rainyDays: 3 });
    expect(stayClimate(months, "2027-01-05", "2027-01-05")).toMatchObject({ feel: "cold", wet: false, days: 1, rainyDays: 0 });
    expect(stayClimateChip(stayClimate(months, "2027-01-05", "2027-01-05")!)).toBe("2° / -8° · rain 0 of 1 day");
  });

  it("has nothing to say when a month of the stay has no figures", () => {
    expect(stayClimate(months, "2027-06-29", "2027-07-02")).toBeNull();
    expect(stayClimate([], "2027-05-10", "2027-05-14")).toBeNull();
  });
});
