import { describe, expect, it } from "vitest";
import { addDays, budgetPerPerson, daysBetween, estimateTrip, fitRoute, flightClassFactor, mustDoDay, normalizeStyle, orderByNearest, shareNights } from "../src";

const TYO = { cityCode: "TYO", lat: 35.68, lon: 139.69 };
const UKY = { cityCode: "UKY", lat: 35.01, lon: 135.77 };
const OSA = { cityCode: "OSA", lat: 34.69, lon: 135.5 };
const SEL = { cityCode: "SEL", lat: 37.57, lon: 126.98 };
const HIJ = { cityCode: "HIJ", lat: 34.39, lon: 132.46 };
const YTO = { lat: 43.65, lon: -79.38 };

/** Where each must-do falls: the stop's arrival and departure dates. */
function windows(start: string, stops: { cityCode: string; nights: number }[]) {
  let at = start;
  return stops.map((s) => {
    const w = { cityCode: s.cityCode, arrive: at, leave: addDays(at, s.nights) };
    at = w.leave;
    return w;
  });
}

describe("budgetPerPerson", () => {
  it("reads an amount per person or for the group", () => {
    expect(budgetPerPerson({ mode: "set", amountCad: 4000, per: "person" }, 4)).toBe(4000);
    expect(budgetPerPerson({ mode: "set", amountCad: 10000, per: "group" }, 4)).toBe(2500);
  });
  it("is null when flexible or not known", () => {
    expect(budgetPerPerson({ mode: "flexible", amountCad: 4000 }, 2)).toBeNull();
    expect(budgetPerPerson({ mode: "unknown" }, 2)).toBeNull();
    expect(budgetPerPerson(null, 2)).toBeNull();
  });
});

describe("shareNights", () => {
  it("adds up to the total and follows the weights", () => {
    const n = shareNights(14, [4, 3, 3]);
    expect(n.reduce((a, b) => a + b, 0)).toBe(14);
    expect(n[0]).toBeGreaterThanOrEqual(n[1]!);
  });
  it("keeps everyone at the minimum when it can", () => {
    expect(shareNights(6, [10, 1, 1], 2)).toEqual([2, 2, 2]);
  });
});

describe("orderByNearest", () => {
  it("starts from home and hops to the nearest", () => {
    expect(orderByNearest([SEL, OSA, TYO, UKY], YTO).map((c) => c.cityCode)).toEqual(["TYO", "UKY", "OSA", "SEL"]);
  });
});

describe("fitRoute", () => {
  it("gives each city its pace's nights with no home-by date", () => {
    const fit = fitRoute({ startDate: "2027-05-01", cities: [TYO, UKY, OSA], pace: "packed" });
    expect(fit.stops.map((s) => s.nights)).toEqual([2, 2, 2]);
    expect(fit.returnDate).toBe("2027-05-07");
  });

  it("fills the dates exactly with a home-by date", () => {
    const fit = fitRoute({ startDate: "2027-05-01", latestReturn: "2027-05-15", cities: [TYO, { ...UKY, nights: 5 }, OSA] });
    expect(fit.stops.reduce((n, s) => n + s.nights, 0)).toBe(14);
    expect(fit.returnDate).toBe("2027-05-15");
    expect(fit.stops[1]!.nights).toBeGreaterThan(fit.stops[0]!.nights);
  });

  it("drops cities when the dates are too short", () => {
    const fit = fitRoute({ startDate: "2027-05-01", latestReturn: "2027-05-05", cities: [TYO, UKY, OSA, SEL] });
    expect(fit.stops.map((s) => s.cityCode)).toEqual(["TYO", "UKY"]);
    expect(fit.dropped).toEqual(["OSA", "SEL"]);
  });

  it("keeps every must-do on its date and puts the other cities in the free time", () => {
    const mustDos = [{ cityCode: "UKY", title: "Aoi Matsuri", from: "2027-05-15", to: "2027-05-15" }];
    const fit = fitRoute({
      startDate: "2027-05-01",
      latestReturn: "2027-05-25",
      mustDos,
      mustDoPlaces: { UKY },
      cities: [TYO, UKY, OSA, HIJ],
      home: YTO,
    });
    expect(fit.dropped).toEqual([]);
    expect(fit.returnDate).toBe("2027-05-25");
    const w = windows("2027-05-01", fit.stops);
    const kyoto = w.find((s) => s.cityCode === "UKY")!;
    expect(kyoto.arrive <= "2027-05-15" && kyoto.leave > "2027-05-15").toBe(true);
    // Tokyo is on the way from Toronto to Kyoto, so it comes first.
    expect(fit.stops[0]!.cityCode).toBe("TYO");
    expect(fit.stops.find((s) => s.cityCode === "UKY")!.mustDos).toHaveLength(1);
    expect(new Set(fit.stops.map((s) => s.cityCode))).toEqual(new Set(["TYO", "UKY", "OSA", "HIJ"]));
  });

  it("extends the trip after the last must-do when there is no home-by date", () => {
    const fit = fitRoute({
      startDate: "2027-05-14",
      mustDos: [{ cityCode: "UKY", title: "Aoi Matsuri", from: "2027-05-15", to: "2027-05-15" }],
      mustDoPlaces: { UKY },
      cities: [OSA, HIJ],
      pace: "balanced",
    });
    expect(fit.stops[0]).toMatchObject({ cityCode: "UKY" });
    const kyoto = windows("2027-05-14", fit.stops)[0]!;
    expect(kyoto.leave > "2027-05-15").toBe(true);
    expect(fit.stops.slice(1).map((s) => s.nights)).toEqual([3, 3]);
    expect(daysBetween("2027-05-14", fit.returnDate)).toBe(fit.stops.reduce((n, s) => n + s.nights, 0));
  });

  it("reports must-dos outside the dates", () => {
    const fit = fitRoute({
      startDate: "2027-05-01",
      latestReturn: "2027-05-10",
      mustDos: [{ cityCode: "UKY", title: "Gion Matsuri", from: "2027-07-17", to: "2027-07-17" }],
      cities: [TYO],
    });
    expect(fit.missed).toHaveLength(1);
  });
});

describe("flight class", () => {
  it("defaults to economy", () => {
    expect(normalizeStyle({}).flight).toBe(1);
    expect(flightClassFactor(1)).toBe(1);
    expect(flightClassFactor(9)).toBe(6.5);
  });

  it("scales modelled flights, including the way home", () => {
    const stops = [{ id: "a", nights: 5, countryIso: "JP", ...TYO, arriveMode: "flight" as const }];
    const economy = estimateTrip(stops, { home: YTO, style: { flight: 1 } });
    const business = estimateTrip(stops, { home: YTO, style: { flight: 3 } });
    // Each way is rounded to 5 CAD after the cabin factor, so the ratio is 3.8 give or take the rounding.
    expect(business.perPerson.travel / economy.perPerson.travel).toBeCloseTo(3.8, 1);
    expect(business.perPerson.stay).toBe(economy.perPerson.stay);
  });

  it("leaves a priced ticket alone", () => {
    const stops = [{ id: "a", nights: 5, countryIso: "JP", ...TYO, arriveMode: "flight" as const, arriveCostCad: 900 }];
    expect(estimateTrip(stops, { style: { flight: 4 } }).perPerson.travel).toBe(900);
  });
});

describe("fitRoute with the planner's order", () => {
  it("keeps cities on the side of a must-do the planner put them", () => {
    const fit = fitRoute({
      startDate: "2027-05-01",
      latestReturn: "2027-05-15",
      mustDos: [{ cityCode: "UKY", title: "Aoi Matsuri", from: "2027-05-10", to: "2027-05-10" }],
      mustDoPlaces: { UKY },
      cities: [{ ...TYO, nights: 5 }, UKY, { ...OSA, nights: 4 }],
      home: { lat: 22.3, lon: 114.17 },
    });
    expect(fit.stops.map((s) => s.cityCode)).toEqual(["TYO", "UKY", "OSA"]);
    expect(fit.stops.reduce((n, s) => n + s.nights, 0)).toBe(14);
  });
});

describe("mustDoDay", () => {
  it("puts a dated must-do on its day of the stop, or nowhere when it falls outside", () => {
    expect(mustDoDay("2027-04-01", 3, "2027-04-01")).toBe(1);
    expect(mustDoDay("2027-04-01", 3, "2027-04-03")).toBe(3);
    expect(mustDoDay("2027-04-01", 3, "2027-04-05")).toBeNull();
    expect(mustDoDay("2027-04-01", 0, "2027-04-01")).toBe(1);
  });
});

describe("fitRoute for a day trip", () => {
  const day = "2027-06-12";
  const place = (cityCode: string, lat: number, lon: number) => ({ cityCode, lat, lon });

  it("puts each place on the same day with no nights, up to three of them", () => {
    const fit = fitRoute({ startDate: day, latestReturn: day, cities: [place("AAA", 43, -79), place("BBB", 43.1, -79.1), place("CCC", 43.2, -79.2), place("DDD", 43.3, -79.3)] });
    expect(fit.stops).toEqual([
      { cityCode: "AAA", nights: 0, mustDos: [] },
      { cityCode: "BBB", nights: 0, mustDos: [] },
      { cityCode: "CCC", nights: 0, mustDos: [] },
    ]);
    expect(fit.returnDate).toBe(day);
    expect(fit.dropped).toEqual(["DDD"]);
  });

  it("goes to that day's must-dos first and misses the ones on other days", () => {
    const today = { cityCode: "BBB", title: "Show", from: day, to: day };
    const later = { cityCode: "CCC", title: "Game", from: "2027-06-20", to: "2027-06-20" };
    const fit = fitRoute({ startDate: day, latestReturn: day, mustDos: [today, later], cities: [place("AAA", 43, -79)] });
    expect(fit.stops.map((s) => s.cityCode)).toEqual(["BBB", "AAA"]);
    expect(fit.stops[0]!.mustDos).toEqual([today]);
    expect(fit.missed).toEqual([later]);
  });

  it("drops places too far for a day out and goes to the nearest first", () => {
    const osaka = { lat: 34.69, lon: 135.5 };
    const fit = fitRoute({
      startDate: day,
      latestReturn: day,
      shape: "day",
      home: osaka,
      cities: [place("TYO", 35.68, 139.69), place("NRA", 34.68, 135.8), place("UKY", 35.01, 135.77)],
    });
    expect(fit.stops.map((s) => s.cityCode)).toEqual(["NRA", "UKY"]);
    expect(fit.dropped).toEqual(["TYO"]);
  });

  it("goes by the shape, not the dates: a tour home the day it starts is not a day trip", () => {
    const cities = [place("AAA", 43, -79), place("BBB", 44, -80)];
    const tour = fitRoute({ startDate: day, latestReturn: day, cities, shape: "tour" });
    expect(tour.stops.every((s) => s.nights > 0)).toBe(true);
    const out = fitRoute({ startDate: day, latestReturn: "2027-06-15", cities, shape: "day" });
    expect(out.stops.every((s) => s.nights === 0)).toBe(true);
    expect(out.returnDate).toBe(day);
  });
});

describe("fitRoute for a stay", () => {
  const place = (cityCode: string, lat: number, lon: number) => ({ cityCode, lat, lon });

  it("keeps one place and lists the planner's others as dropped", () => {
    const fit = fitRoute({ startDate: "2027-06-01", latestReturn: "2027-06-08", shape: "stay", cities: [place("CUN", 21.16, -86.85), place("TQO", 20.21, -87.46)] });
    expect(fit.stops).toEqual([{ cityCode: "CUN", nights: 7, mustDos: [] }]);
    expect(fit.dropped).toEqual(["TQO"]);
  });
});
