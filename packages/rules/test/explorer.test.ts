import { describe, expect, it } from "vitest";
import { computeBudget, effectiveStopCosts, perPersonNightly, runChecks, type RuleStop } from "../src";

const stop = (id: string, cityName: string, nights: number, extra: Partial<RuleStop> = {}): RuleStop => ({
  id,
  cityName,
  nights,
  countryIso: "JP",
  countryName: "Japan",
  ...extra,
});

describe("hotel and leg costs", () => {
  it("splits a room price between the people who share it", () => {
    expect(perPersonNightly(180, "room", 2)).toBe(90);
    expect(perPersonNightly(100, "room", 3)).toBe(33.33);
    expect(perPersonNightly(70, "person", 2)).toBe(70);
    expect(perPersonNightly(null, "room", 2)).toBeNull();
    expect(perPersonNightly(120, "room", 0)).toBe(120);
  });

  it("uses a chosen or booked hotel over the stay estimate, and ignores shortlisted ones", () => {
    expect(
      effectiveStopCosts({ stayCadPerNight: 40, stays: [{ status: "shortlist", perPersonCadPerNight: 99 }] }),
    ).toMatchObject({ stayCadPerNight: 40, staySource: "estimate" });
    expect(
      effectiveStopCosts({ stayCadPerNight: 40, stays: [{ status: "chosen", perPersonCadPerNight: 75 }] }),
    ).toMatchObject({ stayCadPerNight: 75, staySource: "hotel" });
    expect(effectiveStopCosts({ stays: [{ status: "booked", perPersonCadPerNight: 60 }] }).stayCadPerNight).toBe(60);
    // A chosen hotel without a price leaves the estimate in place.
    expect(effectiveStopCosts({ stayCadPerNight: 40, stays: [{ status: "chosen", perPersonCadPerNight: null }] }).stayCadPerNight).toBe(40);
  });

  it("sums priced legs over the travel estimate", () => {
    expect(effectiveStopCosts({ arriveCostCad: 50, legs: [{ priceCad: null }] })).toMatchObject({
      arriveCostCad: 50,
      travelSource: "estimate",
    });
    expect(effectiveStopCosts({ arriveCostCad: 50, legs: [{ priceCad: 120.5 }, { priceCad: 30 }, { priceCad: null }] })).toMatchObject({
      arriveCostCad: 150.5,
      travelSource: "legs",
    });
    expect(effectiveStopCosts({})).toMatchObject({ stayCadPerNight: null, arriveCostCad: null, staySource: null, travelSource: null });
  });

  it("feeds the budget", () => {
    const costs = effectiveStopCosts({ stays: [{ status: "booked", perPersonCadPerNight: 90 }], legs: [{ priceCad: 200 }] });
    const budget = computeBudget([{ id: "a", nights: 4, ...costs }], 2);
    expect(budget.perPerson).toMatchObject({ stay: 360, travel: 200, total: 560 });
    expect(budget.group.total).toBe(1120);
  });
});

describe("leg and stay checks", () => {
  it("accepts a leg departing on the arrival day or the night before", () => {
    const result = runChecks("2027-05-10", [
      stop("tyo", "Tokyo", 4, { legs: [{ id: "l1", departAt: "2027-05-09T23:40-04:00", label: "AC 1" }] }),
      stop("bjs", "Beijing", 5, { legs: [{ id: "l2", departAt: "2027-05-14T09:00+09:00" }] }),
    ]);
    expect(result.checks.filter((c) => c.kind === "leg-day")).toHaveLength(0);
  });

  it("warns when a leg departs on another day, for example after a reorder", () => {
    const result = runChecks("2027-05-10", [
      stop("tyo", "Tokyo", 4),
      stop("bjs", "Beijing", 5, { legs: [{ id: "l2", departAt: "2027-05-20T09:00+09:00", label: "Flight NH 963" }] }),
    ]);
    const check = result.checks.find((c) => c.kind === "leg-day")!;
    expect(check).toMatchObject({ level: "warn", stopId: "bjs", legId: "l2" });
    expect(check.title).toBe("Flight NH 963 into Beijing departs May 20");
    expect(result.level).toBe("warn");
  });

  it("ignores legs without a departure time", () => {
    const result = runChecks("2027-05-10", [stop("tyo", "Tokyo", 4, { legs: [{ id: "l1", departAt: null }] })]);
    expect(result.checks.some((c) => c.kind === "leg-day")).toBe(false);
  });

  it("warns when a booked hotel's dates no longer match the stop", () => {
    const booked = { hotelId: "h1", name: "Hotel Gracery", status: "booked", arrive: "2027-05-10", depart: "2027-05-14" };
    const fine = runChecks("2027-05-10", [stop("tyo", "Tokyo", 4, { stays: [booked] })]);
    expect(fine.checks.some((c) => c.kind === "stay-dates")).toBe(false);

    const moved = runChecks("2027-05-10", [stop("tyo", "Tokyo", 5, { stays: [booked] })]);
    expect(moved.checks.find((c) => c.kind === "stay-dates")).toMatchObject({
      level: "warn",
      hotelId: "h1",
      title: "Hotel Gracery is booked for other dates",
    });

    // Shortlisted and chosen hotels have no dates to clash with.
    const chosen = runChecks("2027-05-10", [stop("tyo", "Tokyo", 5, { stays: [{ ...booked, status: "chosen" }] })]);
    expect(chosen.checks.some((c) => c.kind === "stay-dates")).toBe(false);
  });
});

describe("a ticket that no longer matches the order of stops", () => {
  // Rough positions: enough to tell one city from another.
  const SGN = { lat: 10.82, lon: 106.63 };
  const DPS = { lat: -8.65, lon: 115.22 };
  const tanSonNhat = { name: "Tan Son Nhat", cityName: "Ho Chi Minh City", lat: 10.82, lon: 106.65 };
  const komodo = { name: "Komodo Airport", cityName: "Labuan Bajo", lat: -8.49, lon: 119.89 };
  const ngurahRai = { name: "Ngurah Rai", cityName: "Bali", lat: -8.75, lon: 115.17 };
  const places = (c: { kind: string }) => c.kind === "leg-place";

  it("warns when the ticket into a stop starts somewhere other than the stop before", () => {
    // Bali used to follow Labuan Bajo; the stops were reordered and the old flight stayed on Bali.
    const result = runChecks("2027-05-10", [
      stop("sgn", "Ho Chi Minh City", 3, SGN),
      stop("dps", "Bali", 4, { ...DPS, legs: [{ id: "l1", label: "Flight", from: komodo, to: ngurahRai }] }),
    ]);
    const check = result.checks.find(places)!;
    expect(check).toMatchObject({ level: "warn", stopId: "dps", legId: "l1" });
    expect(check.title).toBe("Flight into Bali starts in Labuan Bajo");
    expect(check.detail).toContain("The stop before Bali is Ho Chi Minh City");
    expect(result.level).toBe("warn");
  });

  it("is quiet when the ticket runs from the stop before to this one", () => {
    const result = runChecks("2027-05-10", [
      stop("sgn", "Ho Chi Minh City", 3, SGN),
      stop("dps", "Bali", 4, { ...DPS, legs: [{ id: "l1", from: tanSonNhat, to: ngurahRai }] }),
    ]);
    expect(result.checks.some(places)).toBe(false);
  });

  it("allows an airport a long way out of town", () => {
    // Narita is about 60 km from the centre of Tokyo, and Kansai about 75 km from Kyoto.
    const narita = { name: "Narita", cityName: "Narita", lat: 35.77, lon: 140.39 };
    const kansai = { name: "Kansai", cityName: "Osaka", lat: 34.43, lon: 135.24 };
    const result = runChecks("2027-05-10", [
      stop("tyo", "Tokyo", 3, { lat: 35.68, lon: 139.77 }),
      stop("uky", "Kyoto", 4, { lat: 35.01, lon: 135.77, legs: [{ id: "l1", from: narita, to: kansai }] }),
    ]);
    expect(result.checks.some(places)).toBe(false);
  });

  it("warns when the last ticket into a stop ends in another city", () => {
    const result = runChecks("2027-05-10", [
      stop("sgn", "Ho Chi Minh City", 3, SGN),
      stop("dps", "Bali", 4, { ...DPS, legs: [{ id: "l1", label: "Flight VJ 893", from: tanSonNhat, to: komodo }] }),
    ]);
    expect(result.checks.find(places)).toMatchObject({ legId: "l1", title: "Flight VJ 893 into Bali ends in Labuan Bajo" });
  });

  it("checks only the ends of a journey with a change on the way", () => {
    // Ho Chi Minh City to Bali by way of Singapore: the middle airport belongs to neither stop, and that's fine.
    const changi = { name: "Changi", cityName: "Singapore", lat: 1.36, lon: 103.99 };
    const result = runChecks("2027-05-10", [
      stop("sgn", "Ho Chi Minh City", 3, SGN),
      stop("dps", "Bali", 4, { ...DPS, legs: [{ id: "l1", from: tanSonNhat, to: changi }, { id: "l2", from: changi, to: ngurahRai }] }),
    ]);
    expect(result.checks.some(places)).toBe(false);
  });

  it("says nothing when it doesn't know where things are, or for the first stop", () => {
    // The first stop's ticket starts at home, wherever that is: only where it ends is checked.
    const first = runChecks("2027-05-10", [stop("sgn", "Ho Chi Minh City", 3, { ...SGN, legs: [{ id: "l0", from: komodo, to: tanSonNhat }] })]);
    expect(first.checks.some(places)).toBe(false);
    // Stops with no position, and a ticket with no stations.
    const unknown = runChecks("2027-05-10", [
      stop("sgn", "Ho Chi Minh City", 3),
      stop("dps", "Bali", 4, { legs: [{ id: "l1", from: komodo, to: komodo }] }),
      stop("lbj", "Labuan Bajo", 2, { lat: -8.49, lon: 119.89, legs: [{ id: "l2" }] }),
    ]);
    expect(unknown.checks.some(places)).toBe(false);
  });
});
