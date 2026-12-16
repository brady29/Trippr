import { describe, expect, it } from "vitest";
import { distanceKm, flightClassFactor, quoteLeg, ticketTotal, type LegContext, type LegEvidence, type LegPlace } from "../src";

const place = (code: string, countryIso: string, lat: number, lon: number, has: Partial<Pick<LegPlace, "airport" | "hsr" | "rail">> = {}): LegPlace => ({
  code,
  name: code,
  countryIso,
  lat,
  lon,
  airport: has.airport ?? true,
  hsr: has.hsr ?? false,
  rail: has.rail ?? has.hsr ?? false,
});

// Two airports 2,000 km apart along the equator, on different landmasses: only a flight connects them.
const KM_2000 = (2000 / 6371) * (180 / Math.PI);
const A = place("AAA", "ZZ", 0, 0);
const B = place("BBB", "ZZ", 0, KM_2000);

const CKG = place("CKG", "CN", 29.563, 106.5516, { hsr: true });
const CAN = place("CAN", "CN", 23.1291, 113.2644, { hsr: true });
const SZX = place("SZX", "CN", 22.5431, 114.0579, { hsr: true });
const TYO = place("TYO", "JP", 35.6812, 139.7671, { hsr: true });
const OSA = place("OSA", "JP", 34.6937, 135.5023, { hsr: true });
const BJS = place("BJS", "CN", 39.9042, 116.4074, { hsr: true });
const DPS = place("DPS", "ID", -8.65, 115.2167);
const LOP = place("LOP", "ID", -8.5833, 116.1167);
const CNX = place("CNX", "TH", 18.7883, 98.9853, { rail: true });
const CEI = place("CEI", "TH", 19.9105, 99.8406);

const ctx = (evidence: LegEvidence = {}, more: Partial<LegContext> = {}): LegContext => ({ travellers: 1, cabin: 1, evidence, ...more });
const flight = (evidence: LegEvidence = {}, more: Partial<LegContext> = {}) => quoteLeg(A, B, ctx(evidence, more)).as("flight");

describe("the formula", () => {
  it("prices a 2,000 km economy flight at the tapered rate, door to door with airport time", () => {
    expect(distanceKm(A, B)).toBeCloseTo(2000, 3);
    const q = quoteLeg(A, B, ctx());
    expect(q.km).toBe(2000);
    expect(q.options.map((o) => o.mode)).toEqual(["flight"]);
    // 40 + 0.1 × 1500 + 0.085 × 500 = 232.50, rounded to 235. 25 min taxiing + 160 min in the air + 150 min at airports.
    expect(q.best).toMatchObject({
      mode: "flight",
      arriveMode: "flight",
      perPersonCad: 235,
      groupCad: 235,
      minutes: 335,
      rideMinutes: 185,
      cost: { source: "formula", known: false },
      time: { source: "formula" },
      possible: true,
      recommended: true,
    });
  });

  it("scales a modelled flight by the cabin", () => {
    expect(flight({}, { cabin: 3 }).perPersonCad).toBe(885); // 232.50 × 3.8 = 883.50
    expect(flightClassFactor(3)).toBe(3.8);
    expect(flight({}, { travellers: 4 }).groupCad).toBe(940);
  });

  it("prices a long flight in the range of a real economy fare, and a short one far lower", () => {
    const toronto = place("YTO", "CA", 43.68, -79.63);
    const toTokyo = quoteLeg(toronto, TYO, ctx()).as("flight").perPersonCad;
    expect(toTokyo).toBeGreaterThan(700);
    expect(toTokyo).toBeLessThan(1300);
    expect(quoteLeg(place("HAN", "VN", 21.03, 105.85), place("SGN", "VN", 10.82, 106.63), ctx()).as("flight").perPersonCad).toBeLessThan(200);
  });

  it("prices ground travel by the country you arrive in", () => {
    const hsr = (a: LegPlace, b: LegPlace) => quoteLeg(a, b, ctx()).as("hsr").perPersonCad;
    expect(hsr(CKG, CAN)).toBeGreaterThan(80);
    expect(hsr(CKG, CAN)).toBeLessThan(160);
    // About the same distance: Japan costs more than China.
    const jp = hsr(TYO, OSA);
    const cn = hsr(BJS, { ...BJS, code: "TSN", lat: 39.9042 - 3.6, lon: 116.4074 });
    expect(jp).toBeGreaterThan(cn);
    expect(quoteLeg(CKG, CAN, ctx()).as("train").perPersonCad).toBeLessThan(hsr(CKG, CAN));
  });
});

describe("evidence", () => {
  const link = { mode: "flight", minutes: 120, costCad: 300, source: "planner research", note: "Direct, twice a day." };
  const fare = { priceCad: 260, asOf: "2026-12-10", sample: false };

  it("climbs the ladder one layer at a time: link, fare, entered, booked", () => {
    const viaLink = flight({ links: [link] });
    expect(viaLink).toMatchObject({ perPersonCad: 300, minutes: 295, cost: { source: "link", known: false }, time: { source: "link" } });
    expect(viaLink.note).toContain("Direct, twice a day. (plus airport time)");

    const viaFare = flight({ links: [link], fare });
    expect(viaFare).toMatchObject({ perPersonCad: 260, minutes: 295, cost: { source: "fare", known: false } });

    const entered = flight({ links: [link], fare, enteredCad: 412.5, mode: "flight" });
    expect(entered).toMatchObject({ perPersonCad: 412.5, cost: { source: "entered", known: true } });

    const typed = flight({ links: [link], fare, enteredCad: 412.5, mode: "flight", legs: [{ mode: "flight", status: "idea", priceCad: 333.33 }] });
    expect(typed).toMatchObject({ perPersonCad: 333.33, cost: { source: "entered", known: true } });

    const booked = flight({ links: [link], fare, enteredCad: 412.5, mode: "flight", legs: [{ mode: "flight", status: "booked", priceCad: 612.34, durationMin: 200 }] });
    expect(booked).toMatchObject({ perPersonCad: 612.34, cost: { source: "booked", known: true } });
    // Time: the Leg's duration (air time) beats the link, plus taxiing and airport time.
    expect(booked).toMatchObject({ minutes: 375, rideMinutes: 225, time: { source: "leg" } });
  });

  it("never scales a ticket by the cabin, but scales a link and a live fare", () => {
    const legs = [{ mode: "flight", status: "booked", priceCad: 612.34 }];
    expect(flight({ legs }, { cabin: 4 }).perPersonCad).toBe(612.34);
    expect(flight({ enteredCad: 500, mode: "flight" }, { cabin: 4 }).perPersonCad).toBe(500);
    expect(flight({ links: [link] }, { cabin: 3 }).perPersonCad).toBe(1140);
    expect(flight({ fare }, { cabin: 2 }).perPersonCad).toBe(440); // 260 × 1.7 = 442
  });

  it("treats a Live fare on a Leg as a fare, not as known money", () => {
    const legs = [{ mode: "flight", status: "idea", priceCad: 250, priceSource: "travelpayouts" }];
    expect(flight({ legs, mode: "flight" })).toMatchObject({ perPersonCad: 250, cost: { source: "fare", known: false } });
    expect(flight({ legs, mode: "flight" }, { cabin: 3 }).perPersonCad).toBe(950);
    // The Stop's entered figure beats it.
    expect(flight({ legs, mode: "flight", enteredCad: 180 })).toMatchObject({ perPersonCad: 180, cost: { source: "entered", known: true } });
    // Booked keeps a price the snapshot put there.
    expect(flight({ legs: [{ ...legs[0]!, status: "booked" }] }).cost).toEqual({ source: "booked", known: true });
    expect(ticketTotal(legs)).toBeNull();
  });

  it("ignores a sample fare", () => {
    expect(flight({ fare: { ...fare, sample: true } }).cost.source).toBe("formula");
    expect(flight({ fare: { ...fare, sample: true }, links: [link] }).cost.source).toBe("link");
  });

  it("adds the tickets of a connection, and only applies them to the mode they describe", () => {
    const legs = [
      { mode: "train", status: "booked", priceCad: 40 },
      { mode: "flight", status: "booked", priceCad: 300.1 },
    ];
    expect(ticketTotal(legs)).toEqual({ cad: 340.1, source: "booked" });
    const q = quoteLeg(CKG, CAN, ctx({ legs, mode: "flight" }, { travellers: 2 }));
    expect(q.as("flight")).toMatchObject({ perPersonCad: 340.1, groupCad: 680.2 });
    expect(q.as("hsr").cost.source).toBe("formula");
  });

  it("uses stored research over estimates, adding station or airport time", () => {
    const q = quoteLeg(CKG, CAN, ctx({
      links: [
        { mode: "hsr", minutes: 345, costCad: 90, source: "planner research" },
        { mode: "flight", minutes: 135, costCad: 120, source: "planner research" },
      ],
    }));
    expect(q.as("hsr")).toMatchObject({ cost: { source: "link" }, perPersonCad: 90, minutes: 395 });
    expect(q.as("flight")).toMatchObject({ cost: { source: "link" }, perPersonCad: 120, minutes: 310 });
  });

  it("lets a link show a way the places' hubs don't", () => {
    const q = quoteLeg(DPS, LOP, ctx({ links: [{ mode: "boat", minutes: 240, costCad: 25 }] }));
    expect(q.as("boat")).toMatchObject({ possible: true, perPersonCad: 25, minutes: 285 });
    expect(q.options.map((o) => o.mode)).toContain("boat");
  });
});

describe("options", () => {
  it("recommends the train for a short hop and only flights between Japan and China", () => {
    const short = quoteLeg(CAN, SZX, ctx());
    expect(short.best.mode).not.toBe("flight");
    const intl = quoteLeg(TYO, BJS, ctx());
    expect(intl.options.map((o) => o.mode)).toEqual(["flight"]);
    expect(intl.best.recommended).toBe(true);
  });

  it("never drives or buses between islands", () => {
    const modes = quoteLeg(DPS, LOP, ctx()).options.map((o) => o.mode);
    expect(modes).not.toContain("car");
    expect(modes).not.toContain("bus");
  });

  it("splits a rental car across the group", () => {
    const solo = quoteLeg(CNX, CEI, ctx({}, { travellers: 1 })).as("car");
    const six = quoteLeg(CNX, CEI, ctx({}, { travellers: 6 })).as("car");
    expect(six.note).toContain("2 cars for 6");
    expect(six.perPersonCad).toBeLessThan(solo.perPersonCad);
    expect(six.groupCad).toBeGreaterThan(solo.groupCad);
  });

  it("changes the recommendation with the priority", () => {
    const fastest = quoteLeg(CKG, CAN, ctx({}, { priority: "fastest" })).best;
    const cheapest = quoteLeg(CKG, CAN, ctx({}, { priority: "cheapest" })).best;
    expect(fastest.mode).toBe("flight");
    expect(["bus", "train"]).toContain(cheapest.mode);
    expect(cheapest.perPersonCad).toBeLessThan(fastest.perPersonCad);
  });

  it("marks exactly one option as recommended, the best", () => {
    const q = quoteLeg(CKG, CAN, ctx({}, { travellers: 6 }));
    expect(q.options.filter((o) => o.recommended)).toHaveLength(1);
    expect(q.best).toBe(q.options[0]);
  });

  it("flies from a nearby airport, two hours more, when nothing is on record", () => {
    const a = place("AAA", "MV", 0, 0, { airport: false });
    const b = place("BBB", "LK", 0, KM_2000, { airport: false });
    const q = quoteLeg(a, b, ctx());
    expect(q.options).toHaveLength(1);
    expect(q.best).toMatchObject({ mode: "flight", minutes: 455, perPersonCad: 235, cost: { source: "distance", known: false }, time: { source: "distance" } });
    expect(q.as("flight")).toBe(q.best);
  });

  it("costs nothing to stay in the same place", () => {
    const q = quoteLeg(TYO, { ...TYO, lat: TYO.lat + 0.001 }, ctx({}, { travellers: 3 }));
    expect(q.options).toHaveLength(1);
    expect(q.best).toMatchObject({ arriveMode: "road", minutes: 0, perPersonCad: 0, groupCad: 0 });
  });

  it("answers for an impossible mode, marked as impossible", () => {
    const q = quoteLeg(TYO, BJS, ctx());
    expect(q.as("hsr")).toMatchObject({ mode: "hsr", possible: false });
    expect(q.as("hsr").perPersonCad).toBeGreaterThan(0);
    expect(q.as("road")).toMatchObject({ arriveMode: "road", possible: false });
  });

  it("refuses numbers that aren't numbers", () => {
    expect(() => quoteLeg({ ...A, lat: Number.NaN }, B, ctx())).toThrow(RangeError);
    expect(() => quoteLeg(A, B, ctx({}, { travellers: Number.POSITIVE_INFINITY }))).toThrow(RangeError);
    expect(() => quoteLeg(A, B, ctx({}, { cabin: Number.NaN }))).toThrow(RangeError);
  });
});
