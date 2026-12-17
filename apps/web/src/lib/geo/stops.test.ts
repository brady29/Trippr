import type { Hub, Leg, RouteView, StopView } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { mapHome, mapStops, stopPoints } from "./stops";

const hub = (id: string, cityCode: string, cityName: string, lat: number, lon: number, kind: Hub["kind"] = "airport"): Hub => ({ kind, id, name: `${cityName} hub`, lat, lon, cityCode, cityName });
const leg = (from: Hub, to: Hub, mode: Leg["mode"] = "flight") => ({ id: `${from.id}-${to.id}`, seq: 0, mode, from, to, status: "idea" }) as Leg;
const stop = (code: string, legs: Leg[]) => ({ id: code, city: { code, name: code, lat: 35.7, lon: 139.7 }, legs }) as unknown as StopView;
const view = (stops: StopView[], homeLegs: Leg[] = []) => ({ stops, homeLegs }) as Pick<RouteView, "stops" | "homeLegs">;

const YYZ = hub("YYZ", "YTO", "Toronto", 43.68, -79.63);
const HND = hub("HND", "TYO", "Tokyo", 35.55, 139.78);
const DPS = hub("DPS", "DPS", "Bali", -8.75, 115.17);

describe("where the map's opening scene starts", () => {
  it("is where the first ticket into the first stop leaves from", () => {
    expect(mapHome(view([stop("TYO", [leg(YYZ, HND)])]))).toEqual({ code: "YYZ", name: "Toronto", lat: 43.68, lon: -79.63, mode: "flight" });
  });

  it("is where the last ticket home lands, when there is no ticket out", () => {
    expect(mapHome(view([stop("TYO", []), stop("DPS", [])], [leg(DPS, YYZ)]))).toEqual({ code: "YYZ", name: "Toronto", lat: 43.68, lon: -79.63, mode: "flight" });
  });

  it("is unknown without either, or when the first ticket starts in the first stop's own city", () => {
    expect(mapHome(view([stop("TYO", [])]))).toBeNull();
    expect(mapHome(view([]))).toBeNull();
    const NRT = hub("NRT", "TYO", "Tokyo", 35.77, 140.39);
    expect(mapHome(view([stop("TYO", [leg(NRT, HND, "train")])]))).toBeNull();
  });

  it("names a station by its own code, when it has one", () => {
    const station = { ...hub("stn-union", "YTO", "Toronto", 43.64, -79.38, "station"), code: "TUS" };
    expect(mapHome(view([stop("MTL", [leg(station, hub("stn-mtl", "MTL", "Montreal", 45.5, -73.57, "station"), "train")])]))?.code).toBe("TUS");
  });
});

describe("stops never drop off the map", () => {
  it("puts a stop whose city has no coordinates between its neighbours, marked approximate", () => {
    const points = stopPoints([{ lat: 10, lon: 100 }, { lat: null, lon: null }, { lat: 20, lon: 110 }]);
    expect(points[1]).toEqual({ lat: 15, lon: 105, approximate: true });
    expect(points[0]).toEqual({ lat: 10, lon: 100, approximate: false });
  });

  it("treats 0, 0 as no coordinates, and puts a stop at an end beside its nearest neighbour", () => {
    const points = stopPoints([{ lat: 0, lon: 0 }, { lat: 10, lon: 100 }]);
    expect(points[0]).toMatchObject({ lat: 10, approximate: true });
    expect(points[0]!.lon).toBeCloseTo(99.75);
    expect(stopPoints([{ lat: null, lon: null }])).toEqual([null]);
  });

  it("keeps every stop on the night map", () => {
    const missing = { id: "X", city: { code: "XXX", name: "Nowhere", lat: 0, lon: 0 }, legs: [], arriveMode: "flight" } as unknown as StopView;
    const out = mapStops([stop("TYO", []), missing, { ...stop("OSA", []), city: { code: "OSA", name: "OSA", lat: 34.7, lon: 135.5 } } as StopView]);
    expect(out.map((s) => s.code)).toEqual(["TYO", "XXX", "OSA"]);
    expect(out[1]!.lat).toBeCloseTo(35.2);
  });
});
