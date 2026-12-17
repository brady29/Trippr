import { describe, expect, it } from "vitest";
import { tripContext } from "./routes";
import { copiedTimes, defaultStart, galleryFilter, galleryHref, planWhen, roughDollars, stopDays, stripTones, tripLength } from "./share-format";
import { previewMap } from "./share-map";

describe("shared trip words", () => {
  it("says how long a trip is", () => {
    expect(tripLength({ days: 12, cityCount: 5 })).toBe("12 days · 5 cities");
    expect(tripLength({ days: 1, cityCount: 1 })).toBe("1 day · 1 city");
  });

  it("counts copies, and says nothing before the first", () => {
    expect(copiedTimes(0)).toBeNull();
    expect(copiedTimes(1)).toBe("Copied once");
    expect(copiedTimes(14)).toBe("Copied 14 times");
  });

  it("says when a planned activity is", () => {
    expect(planWhen({ day: 2, startTime: "18:30" })).toBe("Day 2 · 18:30");
    expect(planWhen({ day: 1, startTime: null })).toBe("Day 1");
    expect(planWhen({ day: null, startTime: null })).toBeNull();
  });

  it("gives a stop's days counted from day 1", () => {
    expect(stopDays({ dayOffset: 0, nights: 4 })).toBe("Days 1 to 5");
    expect(stopDays({ dayOffset: 4, nights: 0 })).toBe("Day 5");
  });

  it("rounds a rough cost", () => {
    expect(roughDollars(4234)).toBe("$4,200");
    expect(roughDollars(436)).toBe("$440");
    expect(roughDollars(0)).toBe("$0");
  });

  it("colours each country once, in the order they come", () => {
    const tones = stripTones(["JP", "JP", "CN", "VN", "CN"]);
    expect([...tones.keys()]).toEqual(["JP", "CN", "VN"]);
    expect(new Set(tones.values()).size).toBe(3);
  });

  it("starts a copy two months out by default", () => {
    expect(defaultStart(new Date(2027, 0, 31))).toBe("2027-04-01");
    expect(defaultStart(new Date(2027, 11, 15), 0)).toBe("2027-12-15");
  });
});

describe("the gallery's filters", () => {
  it("reads only real filters from the address", () => {
    expect(galleryFilter({ country: "jp", length: "short" })).toEqual({ country: "JP", length: "short" });
    expect(galleryFilter({ country: "Japan", length: "forever" })).toEqual({ country: null, length: null });
    expect(galleryFilter({ country: ["vn", "jp"] })).toEqual({ country: "VN", length: null });
    expect(galleryFilter({})).toEqual({ country: null, length: null });
  });

  it("links to a filter, leaving out the ones not set", () => {
    expect(galleryHref({})).toBe("/trips/popular");
    expect(galleryHref({ country: "JP" })).toBe("/trips/popular?country=JP");
    expect(galleryHref({ country: "JP", length: "long" })).toBe("/trips/popular?country=JP&length=long");
  });

  it("is not read as a trip by the menu", () => {
    expect(tripContext("/trips/popular")).toEqual({});
    expect(tripContext("/trips/trip_abc/routes/route_1")).toEqual({ tripId: "trip_abc", routeId: "route_1" });
  });
});

describe("the link preview's map", () => {
  const stops = [
    { name: "Tokyo", lat: 35.68, lon: 139.69, arriveMode: "flight" },
    { name: "Osaka", lat: 34.69, lon: 135.5, arriveMode: "hsr" },
    { name: "Hanoi", lat: 21.03, lon: 105.85, arriveMode: "flight" },
  ];

  it("puts every stop inside the picture, with a leg between each pair", () => {
    const map = previewMap(stops, 560, 630);
    expect(map.points).toHaveLength(3);
    for (const p of map.points) {
      expect(p.x).toBeGreaterThan(0);
      expect(p.x).toBeLessThan(560);
      expect(p.y).toBeGreaterThan(0);
      expect(p.y).toBeLessThan(630);
    }
    expect(map.paths).toHaveLength(2);
    expect(map.paths[0]).toMatch(/^M[\d.]+ [\d.]+ Q/);
    expect(map.dots.length).toBeGreaterThan(50);
  });

  it("draws nothing to join for one stop, and copes with none", () => {
    expect(previewMap(stops.slice(0, 1), 560, 630).paths).toEqual([]);
    expect(previewMap([], 560, 630).points).toEqual([]);
  });
});
