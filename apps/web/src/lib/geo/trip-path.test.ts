import type { Leg, RouteView, StopView } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { legMode, tripPath } from "./trip-path";

const hub = (code: string, cityCode: string, cityName: string, lat: number, lon: number) =>
  ({
    kind: "airport",
    id: code,
    code,
    name: code,
    lat,
    lon,
    cityCode,
    cityName,
  }) as Leg["from"];
const leg = (mode: Leg["mode"], status: Leg["status"], from = hub("YYZ", "YTO", "Toronto", 43.68, -79.63), to = hub("HND", "TYO", "Tokyo", 35.55, 139.78)) =>
  ({ id: `${mode}-${status}`, seq: 0, mode, status, from, to }) as Leg;
const stop = (code: string, name: string, lat: number, lon: number, legs: Leg[] = [], arriveMode: StopView["arriveMode"] = "flight") =>
  ({
    id: code,
    order: 0,
    nights: 3,
    arriveMode,
    arrive: "2027-05-10",
    depart: "2027-05-13",
    city: { code, name, lat, lon, countryIso: "JP", countryName: "Japan" },
    country: { iso: "JP", name: "Japan" },
    planned: [],
    legs,
    stays: [],
  }) as StopView;
const view = (stops: StopView[], trip: Partial<RouteView["trip"]> = {}, homeLegs: Leg[] = []) =>
  ({
    trip: { id: "t", name: "T", startDate: "2027-05-09", ...trip },
    stops,
    homeLegs,
    checks: { returnDate: "2027-06-16" },
  }) as unknown as RouteView;

describe("tripPath", () => {
  it("goes from home round the stops and home again, placing home from the first ticket", () => {
    const path = tripPath(
      view([stop("TYO", "Tokyo", 35.68, 139.69, [leg("flight", "booked")]), stop("KYO", "Kyoto", 35.01, 135.77, [], "hsr")], { homeCity: "Toronto" }),
    );
    expect(path.points.map((p) => p.code)).toEqual(["YTO", "TYO", "KYO", "YTO"]);
    expect(path.points[0]).toMatchObject({
      kind: "home",
      at: "start",
      lat: 43.68,
      lon: -79.63,
      date: "2027-05-09",
    });
    expect(path.points[3]).toMatchObject({
      kind: "home",
      at: "end",
      date: "2027-06-16",
    });
    expect(path.modes).toEqual([undefined, "flight", "hsr", "flight"]);
    expect(path.booked).toEqual([false, true, false, false]);
    expect(path.legKm).toHaveLength(3);
    expect(path.legKm[0]).toBeGreaterThan(10_000);
  });

  it("prefers the home picked in trip setup", () => {
    const path = tripPath(
      view([stop("TYO", "Tokyo", 35.68, 139.69)], {
        homeCity: "Vancouver",
        homeCityCode: "YVR",
        homeLat: 49.28,
        homeLon: -123.12,
      }),
    );
    expect(path.points[0]).toMatchObject({
      code: "YVR",
      name: "Vancouver",
      lat: 49.28,
      lon: -123.12,
    });
  });

  it("names home after the ticket it's placed from, not a saved city somewhere else", () => {
    const out = leg("flight", "booked", hub("YUL", "YMQ", "Montreal", 45.47, -73.74));
    const path = tripPath(view([stop("TYO", "Tokyo", 35.68, 139.69, [out])], { homeCity: "Toronto", homeCityCode: "YTO" }));
    expect(path.points[0]).toMatchObject({ code: "YMQ", name: "Montreal", lat: 45.47, lon: -73.74 });
  });

  it("leaves home out when the trip has no idea where it is", () => {
    const path = tripPath(view([stop("TYO", "Tokyo", 35.68, 139.69), stop("KYO", "Kyoto", 35.01, 135.77)]));
    expect(path.points.map((p) => p.code)).toEqual(["TYO", "KYO"]);
    expect(path.legKm).toHaveLength(1);
  });
});

describe("legMode", () => {
  it("draws a leg as a flight if any ticket flies, else as rail, else the first ticket", () => {
    expect(legMode([leg("road", "idea"), leg("flight", "idea")], "boat")).toBe("flight");
    expect(legMode([leg("road", "idea"), leg("hsr", "idea")], "boat")).toBe("hsr");
    expect(legMode([leg("boat", "idea")], "flight")).toBe("boat");
    expect(legMode([], "train")).toBe("train");
  });
});
