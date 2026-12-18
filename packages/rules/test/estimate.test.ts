import { describe, expect, it } from "vitest";
import {
  CITY_STAY_FACTORS,
  CITY_STAY_MAX,
  CITY_STAY_MIN,
  DEFAULT_BUDGET_STYLE,
  PRICE_LEVELS,
  STYLE_LABELS,
  cityStayFactor,
  dailyEstimateCad,
  effectiveStopCosts,
  estimateFlows,
  estimateNightly,
  estimateRoute,
  estimateTrip,
  homePoint,
  normalizeStyle,
  overBudgetFixes,
  priceLevel,
  tripStyle,
  type EstimateStop,
} from "../src";

const TORONTO = { lat: 43.68, lon: -79.63 };
const tokyo: EstimateStop = { id: "tyo", nights: 4, countryIso: "JP", lat: 35.68, lon: 139.69, arriveMode: "flight" };
const beijing: EstimateStop = { id: "bjs", nights: 5, countryIso: "CN", lat: 39.9, lon: 116.4, arriveMode: "flight" };
const xian: EstimateStop = { id: "sia", nights: 3, countryIso: "CN", lat: 34.34, lon: 108.94, arriveMode: "hsr" };
const hanoi: EstimateStop = { id: "han", nights: 4, countryIso: "VN", lat: 21.03, lon: 105.85, arriveMode: "flight" };
const stops = [tokyo, beijing, xian, hanoi];
const all = (level: number) => ({ stay: level, food: level, activities: level });
const dayTotal = (iso: string, level: number) => {
  const d = dailyEstimateCad(iso, all(level));
  return d.stay + d.food + d.activities + d.local;
};

describe("price levels", () => {
  it("has the World Bank's figure for the countries the trip visits, against the United States at 1", () => {
    expect(PRICE_LEVELS.US).toBe(1);
    for (const iso of ["JP", "CN", "HK", "VN", "ID", "KR", "TH", "CA"]) {
      expect(PRICE_LEVELS[iso], iso).toBeGreaterThan(0.1);
      expect(PRICE_LEVELS[iso], iso).toBeLessThan(1.5);
    }
    expect(PRICE_LEVELS.VN!).toBeLessThan(PRICE_LEVELS.JP!);
  });

  it("says when a country's level is an assumption", () => {
    expect(priceLevel("jp")).toEqual({ level: PRICE_LEVELS.JP, assumed: false });
    expect(priceLevel("TW").assumed).toBe(true);
    expect(priceLevel("ZZ")).toEqual({ level: 0.45, assumed: true });
  });
});

describe("the daily estimate", () => {
  it("costs more at each level, in every kind of spending", () => {
    for (const iso of ["JP", "VN", "US"]) {
      for (let level = 1; level < 5; level++) {
        const a = dailyEstimateCad(iso, all(level));
        const b = dailyEstimateCad(iso, all(level + 1));
        for (const k of ["stay", "food", "activities", "local"] as const) expect(b[k], `${iso} ${k} ${level}`).toBeGreaterThan(a[k]);
      }
    }
  });

  it("lands inside the daily budgets travel guides give (CAD per person, without flights)", () => {
    // 2026 guides, converted at about 1.4 CAD to the US dollar: Japan 70-170 / 180-380 / 450-900,
    // Vietnam 25-70 / 70-110 / 210-420, China 35-80 / 100-280 / 280-450.
    expect(dayTotal("JP", 1)).toBeGreaterThan(70);
    expect(dayTotal("JP", 1)).toBeLessThan(170);
    expect(dayTotal("JP", 3)).toBeGreaterThan(180);
    expect(dayTotal("JP", 3)).toBeLessThan(380);
    expect(dayTotal("JP", 5)).toBeGreaterThan(450);
    expect(dayTotal("JP", 5)).toBeLessThan(900);
    expect(dayTotal("VN", 1)).toBeGreaterThan(25);
    expect(dayTotal("VN", 1)).toBeLessThan(70);
    expect(dayTotal("VN", 3)).toBeGreaterThan(70);
    expect(dayTotal("VN", 3)).toBeLessThan(110);
    expect(dayTotal("VN", 5)).toBeGreaterThan(210);
    expect(dayTotal("VN", 5)).toBeLessThan(420);
    expect(dayTotal("CN", 3)).toBeGreaterThan(100);
    expect(dayTotal("CN", 3)).toBeLessThan(280);
  });

  it("changes only the kind of spending whose slider moved", () => {
    const base = dailyEstimateCad("JP", DEFAULT_BUDGET_STYLE);
    const fancyFood = dailyEstimateCad("JP", { ...DEFAULT_BUDGET_STYLE, activities: 5 });
    expect(fancyFood.activities).toBeGreaterThan(base.activities);
    expect(fancyFood).toMatchObject({ stay: base.stay, food: base.food, local: base.local });
  });

  it("treats a missing or odd style as the middle, and keeps levels between 1 and 5", () => {
    expect(normalizeStyle(null)).toEqual({ stay: 3, food: 3, activities: 3, flight: 1 });
    expect(normalizeStyle({ stay: 9, food: -2, activities: Number.NaN, flight: 7 })).toEqual({ stay: 5, food: 1, activities: 3, flight: 4 });
    expect(tripStyle({ styleStay: 2, styleFood: null, styleFlight: 3 })).toEqual({ stay: 2, food: 3, activities: 3, flight: 3 });
    for (const [key, labels] of Object.entries(STYLE_LABELS)) expect(labels).toHaveLength(key === "flight" ? 4 : 5);
  });
});

describe("estimateTrip", () => {
  it("adds every kind of spending for every night, the tickets between stops and the flights from and to home", () => {
    const e = estimateTrip(stops, { travellers: 6, home: TORONTO });
    expect(e.perPerson.total).toBeCloseTo(e.perPerson.stay + e.perPerson.food + e.perPerson.activities + e.perPerson.local + e.perPerson.travel, 1);
    for (const k of ["stay", "food", "activities", "local", "travel"] as const) expect(e.perPerson[k], k).toBeGreaterThan(0);
    // 16 nights in Asia from Toronto at mid-range: a few thousand dollars, most of it not flights.
    expect(e.perPerson.total).toBeGreaterThan(3500);
    expect(e.perPerson.total).toBeLessThan(7000);
    expect(e.homeTravel).toBeGreaterThan(700);
    expect(e.stops[0]!.travel).toBeGreaterThan(700);
    expect(e.notIncluded).toEqual([]);
    expect(e.known.total).toBe(0);
    expect(e.group.total).toBeCloseTo(e.perPerson.total * 6, 1);
    expect(e.travellers).toBe(6);
  });

  it("gives a range around the modelled part only", () => {
    const e = estimateTrip(stops, { home: TORONTO });
    expect(e.low).toBeCloseTo(e.perPerson.total * 0.8, 1);
    expect(e.high).toBeCloseTo(e.perPerson.total * 1.3, 1);
    const known = estimateTrip(
      stops.map((s) => ({ ...s, stayCadPerNight: 100, arriveCostCad: 300 })),
      { home: TORONTO, homeCostCad: 900 },
    );
    expect(known.known).toMatchObject({ stay: 1600, travel: 2100 });
    expect(known.perPerson.stay).toBe(1600);
    expect(known.perPerson.travel).toBe(2100);
    expect(known.high - known.low).toBeLessThan(e.high - e.low);
    expect(known.low).toBeGreaterThan(known.known.total);
    expect(known.stops.every((s) => s.stayKnown && s.travelKnown)).toBe(true);
    expect(known.homeTravelKnown).toBe(true);
  });

  it("goes up with each slider, and a known price doesn't move with them", () => {
    const at = (style: { stay: number; food: number; activities: number }) => estimateTrip([{ ...tokyo, stayCadPerNight: 200 }, beijing], { home: TORONTO, style });
    const cheap = at(all(1));
    const mid = at(all(3));
    const high = at(all(5));
    expect(cheap.perPerson.total).toBeLessThan(mid.perPerson.total);
    expect(mid.perPerson.total).toBeLessThan(high.perPerson.total);
    expect(cheap.stops[0]!.stay).toBe(800);
    expect(high.stops[0]!.stay).toBe(800);
    expect(high.stops[1]!.stay).toBeGreaterThan(cheap.stops[1]!.stay * 4);
    expect(high.perPerson.travel).toBe(cheap.perPerson.travel);
  });

  it("counts planned activities as the least a stop's activities cost", () => {
    const quiet = estimateTrip([{ ...tokyo, planned: [{ costCad: 20 }] }], { home: TORONTO });
    const busy = estimateTrip([{ ...tokyo, planned: [{ costCad: 400 }, { costCad: 250 }, {}] }], { home: TORONTO });
    expect(quiet.perPerson.activities).toBe(estimateTrip([tokyo], { home: TORONTO }).perPerson.activities);
    expect(quiet.known.activities).toBe(20);
    expect(busy.perPerson.activities).toBe(650);
    expect(busy.known.activities).toBe(650);
  });

  it("leaves out the flights from and to home when it doesn't know where home is, and says so", () => {
    const e = estimateTrip(stops);
    expect(e.notIncluded).toEqual(["from_home", "to_home"]);
    expect(e.stops[0]!.travel).toBe(0);
    expect(e.homeTravel).toBe(0);
    expect(e.stops[1]!.travel).toBeGreaterThan(0);
    // An entered price needs no home position.
    expect(estimateTrip([{ ...tokyo, arriveCostCad: 950 }], { homeCostCad: 1000 }).notIncluded).toEqual([]);
  });

  it("lists countries whose price level is assumed, and handles an empty route", () => {
    expect(estimateTrip([{ ...tokyo, countryIso: "TW" }], { home: TORONTO }).assumedCountries).toEqual(["TW"]);
    const none = estimateTrip([], { home: TORONTO });
    expect(none.perPerson.total).toBe(0);
    expect(none.notIncluded).toEqual([]);
  });
});

describe("estimateRoute", () => {
  const hub = (cityCode: string, lat: number, lon: number) => ({ cityCode, lat, lon });
  const view = {
    trip: { travellers: 2, styleStay: 2, styleFood: 4, styleActivities: null },
    stops: [
      {
        id: "tyo",
        nights: 4,
        arriveMode: "flight" as const,
        city: { code: "TYO", countryIso: "JP", lat: 35.68, lon: 139.69 },
        planned: [],
        legs: [{ priceCad: null, from: hub("YTO", 43.68, -79.63) }],
        stays: [{ status: "chosen", perPersonCadPerNight: 120 }],
      },
      {
        id: "osa",
        nights: 3,
        arriveMode: "hsr" as const,
        city: { code: "OSA", countryIso: "JP", lat: 34.69, lon: 135.5 },
        planned: [],
        legs: [{ priceCad: 140, from: hub("TYO", 35.68, 139.77) }],
        stays: [],
      },
    ],
    homeLegs: [],
  };

  it("reads home off the first ticket, the trip's saved style, a chosen hotel and priced tickets", () => {
    expect(homePoint(view)).toEqual({ lat: 43.68, lon: -79.63 });
    const e = estimateRoute(view);
    expect(e.style).toEqual({ stay: 2, food: 4, activities: 3, flight: 1 });
    expect(e.travellers).toBe(2);
    expect(e.stops[0]).toMatchObject({ stay: 480, stayKnown: true, travelKnown: false });
    expect(e.stops[1]).toMatchObject({ travel: 140, travelKnown: true, stayKnown: false });
    expect(e.known).toMatchObject({ stay: 480, travel: 140 });
    expect(e.homeTravel).toBeGreaterThan(700);
    expect(e.notIncluded).toEqual([]);
  });

  it("uses the sliders' style over the saved one, and the last ticket home when there is no ticket out", () => {
    expect(estimateRoute(view, all(5)).perPerson.total).toBeGreaterThan(estimateRoute(view).perPerson.total);
    const noOut = { ...view, stops: view.stops.map((s) => ({ ...s, legs: [] })), homeLegs: [{ priceCad: 800, to: hub("YTO", 43.68, -79.63) }] };
    expect(homePoint(noOut)).toEqual({ lat: 43.68, lon: -79.63 });
    expect(estimateRoute(noOut)).toMatchObject({ homeTravel: 800, homeTravelKnown: true, notIncluded: [] });
    expect(homePoint({ ...view, stops: view.stops.map((s) => ({ ...s, legs: [] })) })).toBeNull();
    // A first ticket that starts in the stop's own city is not the way from home.
    expect(homePoint({ ...view, stops: [{ ...view.stops[0]!, legs: [{ from: hub("TYO", 35.5, 139.7) }] }] })).toBeNull();
  });
});

describe("Live fares in the estimate", () => {
  const legs = [{ mode: "flight", status: "idea", priceCad: 900, priceSource: "travelpayouts" }];

  it("uses a Live fare on a Leg as a better guess, scaled by the cabin, and never as known money", () => {
    const economy = estimateTrip([{ ...tokyo, legs }], { home: TORONTO });
    expect(economy.stops[0]).toMatchObject({ travel: 900, travelKnown: false });
    expect(economy.known.travel).toBe(0);
    const business = estimateTrip([{ ...tokyo, legs }], { home: TORONTO, style: { flight: 3 } });
    expect(business.stops[0]!.travel).toBe(3420);
    // A booked ticket is known, and exact.
    const booked = estimateTrip([{ ...tokyo, legs: [{ ...legs[0]!, status: "booked" }] }], { home: TORONTO, style: { flight: 3 } });
    expect(booked.stops[0]).toMatchObject({ travel: 900, travelKnown: true });
  });

  it("keeps a Live fare out of the Budget's known travel", () => {
    expect(effectiveStopCosts({ arriveCostCad: null, legs })).toMatchObject({ arriveCostCad: null, travelSource: null });
    expect(effectiveStopCosts({ arriveCostCad: 120, legs })).toMatchObject({ arriveCostCad: 120, travelSource: "estimate" });
  });
});

describe("the estimate as a flow, and ways back under a budget", () => {
  const named = [
    { id: "tyo", cityName: "Tokyo", stayBooked: true },
    { id: "bjs", cityName: "Beijing" },
    { id: "sia", cityName: "Xi'an" },
    { id: "han", cityName: "Hanoi" },
  ];

  it("splits the estimate's total into five kinds and into the cities, with the way home", () => {
    const e = estimateTrip(stops, { home: TORONTO });
    const f = estimateFlows(e, named);
    expect(f.total).toBeCloseTo(e.perPerson.total, 1);
    expect(f.nodes.filter((n) => n.column === 1).map((n) => n.id)).toEqual(["stay", "food", "activities", "local", "travel"]);
    expect(f.nodes.filter((n) => n.column === 2).map((n) => n.label)).toEqual(["Tokyo", "Beijing", "Xi'an", "Hanoi", "Way home"]);
    expect(f.links.find((l) => l.source === "stay" && l.target === "tyo")?.booked).toBe(true);
    expect(f.links.find((l) => l.source === "stay" && l.target === "bjs")?.booked).toBe(false);
    expect(f.links.find((l) => l.source === "travel" && l.target === "home")?.value).toBe(e.homeTravel);
    const cities = f.nodes.filter((n) => n.column === 2).reduce((n, c) => n + c.value, 0);
    expect(cities).toBeCloseTo(f.total, 1);
  });

  it("folds everything spent per night into one nightly figure, so fewer nights save what a night really costs", () => {
    const withPlans = stops.map((s) => ({ ...s, planned: s.id === "tyo" ? [{ id: "act-1", title: "Sumo", costCad: 60 }] : [] }));
    const e = estimateTrip(withPlans, { home: TORONTO });
    const nightly = estimateNightly(e, withPlans);
    const again = withPlans.reduce((n, s, i) => n + nightly[i]!.stayCadPerNight * s.nights + nightly[i]!.arriveCostCad + s.planned.reduce((m, a) => m + (a.costCad ?? 0), 0), 0);
    expect(again + e.homeTravel).toBeCloseTo(e.perPerson.total, 0);

    const rules = withPlans.map((s, i) => ({ id: s.id, nights: s.nights, cityName: s.id, countryIso: s.countryIso, countryName: s.countryIso, ...nightly[i]!, planned: s.planned }));
    const target = e.perPerson.total - 150;
    const fixes = overBudgetFixes("2027-05-10", rules, target - e.homeTravel);
    expect(fixes.length).toBeGreaterThan(0);
    expect(fixes[0]!.saves).toBeGreaterThanOrEqual(150);
  });
});

describe("stays adjusted for the city", () => {
  const bali: EstimateStop = { id: "dps", nights: 6, countryIso: "ID", cityCode: "DPS", lat: -8.65, lon: 115.22, arriveMode: "flight" };
  const jakarta: EstimateStop = { id: "jkt", nights: 3, countryIso: "ID", cityCode: "JKT", lat: -6.2, lon: 106.85, arriveMode: "flight" };

  it("knows a factor for a few cities, each with what it rests on, inside the bounds", () => {
    expect(cityStayFactor("DPS")).toBe(1.5);
    expect(cityStayFactor("tyo")).toBe(1.2);
    expect(cityStayFactor("OSA")).toBe(0.85);
    expect(cityStayFactor("JKT")).toBe(1);
    expect(cityStayFactor("lisbon-pt")).toBe(1);
    expect(cityStayFactor(null)).toBe(1);
    for (const [code, f] of Object.entries(CITY_STAY_FACTORS)) {
      expect(f.factor, code).toBeGreaterThanOrEqual(CITY_STAY_MIN);
      expect(f.factor, code).toBeLessThanOrEqual(CITY_STAY_MAX);
      // Small differences are left alone.
      expect(Math.abs(f.factor - 1), code).toBeGreaterThanOrEqual(0.15);
      expect(f.basis.length, code).toBeGreaterThan(10);
      expect(code).toBe(code.toUpperCase());
    }
  });

  it("prices a night in Bali above a night in Jakarta, and leaves food, activities and getting around alone", () => {
    const inBali = dailyEstimateCad("ID", all(3), "DPS");
    const inJakarta = dailyEstimateCad("ID", all(3), "JKT");
    expect(inJakarta).toEqual(dailyEstimateCad("ID", all(3)));
    expect(inBali.stay).toBeCloseTo(inJakarta.stay * 1.5, 2);
    expect(inBali.food).toBe(inJakarta.food);
    expect(inBali.activities).toBe(inJakarta.activities);
    expect(inBali.local).toBe(inJakarta.local);
  });

  it("names the cities it adjusted, and never touches a stay that has a real price", () => {
    const e = estimateTrip([{ ...tokyo, cityCode: "TYO" }, jakarta, bali], { home: TORONTO });
    expect(e.stayAdjustedCities).toEqual(["TYO", "DPS"]);
    const plain = estimateTrip([tokyo, { ...jakarta, cityCode: null }, { ...bali, cityCode: null }], { home: TORONTO });
    expect(plain.stayAdjustedCities).toEqual([]);
    expect(e.stops[2]!.stay).toBeCloseTo(plain.stops[2]!.stay * 1.5, 1);
    expect(e.stops[0]!.stay).toBeCloseTo(plain.stops[0]!.stay * 1.2, 1);
    expect(e.stops[1]!.stay).toBe(plain.stops[1]!.stay);
    // A chosen hotel's price is the price: no factor, and the city is not listed.
    const booked = estimateTrip([{ ...bali, stayCadPerNight: 90 }], { home: TORONTO });
    expect(booked.stops[0]!.stay).toBe(540);
    expect(booked.stayAdjustedCities).toEqual([]);
  });

  it("reads the city off a route's stops", () => {
    const view = {
      trip: { travellers: 2 },
      stops: [{ id: "s1", nights: 2, arriveMode: "flight" as const, city: { code: "DPS", countryIso: "ID", lat: -8.65, lon: 115.22 } }],
    };
    expect(estimateRoute(view).stayAdjustedCities).toEqual(["DPS"]);
  });
});

describe("Europe and North America", () => {
  // Every country Gadaboo has a full city in (seed/countries.json): a World Bank level, or a stated assumption.
  const seedCountries = ["FR", "GB", "IT", "ES", "PT", "NL", "BE", "DE", "AT", "CH", "CZ", "HU", "PL", "GR", "HR", "IE", "DK", "SE", "NO", "FI", "IS", "EE", "TR", "MT", "US", "CA", "MX", "PR", "DO", "CU", "JM", "BS", "AW", "BB", "CW"];

  it("has a price level for each new country, Cuba's assumed", () => {
    for (const iso of seedCountries) expect(priceLevel(iso).level, iso).not.toBe(0.45);
    expect(priceLevel("CU")).toEqual({ level: 0.6, assumed: true });
    expect(priceLevel("FR").assumed).toBe(false);
  });

  it("prices a night in Paris above Lyon, and Naples below Rome", () => {
    expect(dailyEstimateCad("FR", all(3), "PAR").stay).toBeGreaterThan(dailyEstimateCad("FR", all(3), "LYO").stay);
    expect(cityStayFactor("NPS")).toBeLessThan(cityStayFactor("ROM"));
    expect(cityStayFactor("LYO")).toBe(1);
    for (const f of Object.values(CITY_STAY_FACTORS)) expect(Math.round(f.factor * 20) / 20).toBeCloseTo(f.factor, 10);
  });
});

describe("the estimate for a stay or a day trip", () => {
  // Toronto to Niagara Falls, about 110 km.
  const niagara: EstimateStop = { id: "nia", nights: 0, countryIso: "CA", cityCode: "XLV", lat: 43.09, lon: -79.08, arriveMode: "road" };

  it("counts a day trip with no nights as one day of food, getting around and things to do", () => {
    const e = estimateTrip([niagara], { home: TORONTO, shape: "day" });
    const daily = dailyEstimateCad("CA", DEFAULT_BUDGET_STYLE, "XLV");
    expect(e.perPerson.stay).toBe(0);
    expect(e.perPerson.food).toBeCloseTo(daily.food, 0);
    expect(e.perPerson.local).toBeCloseTo(daily.local, 0);
    expect(e.perPerson.activities).toBeCloseTo(daily.activities, 0);
  });

  it("goes home the way the group came, in its own car: fuel, not a rental or a flight", () => {
    const day = estimateTrip([niagara], { home: TORONTO, shape: "day", travellers: 4 });
    // About 110 km each way by road at 0.14 a km for one car, shared by four: a few dollars each.
    expect(day.homeTravel).toBeLessThan(15);
    expect(day.stops[0]!.travel).toBeLessThan(15);
    const tour = estimateTrip([niagara], { home: TORONTO, travellers: 4 });
    // A tour still assumes a flight home and a rented car there.
    expect(tour.homeTravel).toBeGreaterThan(day.homeTravel);
    expect(tour.stops[0]!.travel).toBeGreaterThan(day.stops[0]!.travel);
  });

  it("flies home from a stay that grew more stops, as a tour does", () => {
    const far: EstimateStop = { id: "van", nights: 3, countryIso: "CA", cityCode: "YVR", lat: 49.28, lon: -123.12, arriveMode: "flight" };
    const stay = estimateTrip([{ ...niagara, nights: 3 }, far], { home: TORONTO, shape: "stay", travellers: 4 });
    const tour = estimateTrip([{ ...niagara, nights: 3 }, far], { home: TORONTO, travellers: 4 });
    expect(stay.homeTravel).toBe(tour.homeTravel);
  });

  it("goes home by tickets when there are some", () => {
    const e = estimateTrip([{ ...niagara, nights: 3 }], { home: TORONTO, shape: "stay", homeLegs: [{ mode: "train", priceCad: 40, status: "booked" }] });
    expect(e.homeTravel).toBe(40);
    expect(e.homeTravelKnown).toBe(true);
  });

  it("is unchanged for a tour", () => {
    expect(estimateTrip(stops, { home: TORONTO })).toEqual(estimateTrip(stops, { home: TORONTO, shape: "tour" }));
  });
});
