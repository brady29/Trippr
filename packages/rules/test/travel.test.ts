import { describe, expect, it } from "vitest";
import { distanceKm, formatDuration, landmassOf, possibleModes, railConnected, type PlaceFacts } from "../src/travel";

const place = (code: string, countryIso: string, lat: number, lon: number, has: Partial<Pick<PlaceFacts, "airport" | "hsr" | "rail">> = {}): PlaceFacts => ({
  code,
  name: code,
  countryIso,
  lat,
  lon,
  airport: has.airport ?? true,
  hsr: has.hsr ?? false,
  rail: has.rail ?? has.hsr ?? false,
});

const CKG = place("CKG", "CN", 29.563, 106.5516, { hsr: true });
const CAN = place("CAN", "CN", 23.1291, 113.2644, { hsr: true });
const CAN_SZX = place("SZX", "CN", 22.5431, 114.0579, { hsr: true });
const TYO = place("TYO", "JP", 35.6812, 139.7671, { hsr: true });
const BJS = place("BJS", "CN", 39.9042, 116.4074, { hsr: true });
const DPS = place("DPS", "ID", -8.65, 115.2167);
const LOP = place("LOP", "ID", -8.5833, 116.1167);
const CNX = place("CNX", "TH", 18.7883, 98.9853, { rail: true });

describe("distances and geography", () => {
  it("measures great-circle distance", () => {
    expect(Math.round(distanceKm(CKG, CAN))).toBeGreaterThan(950);
    expect(Math.round(distanceKm(CKG, CAN))).toBeLessThan(1050);
  });

  it("keeps islands apart and mainland Asia together", () => {
    expect(landmassOf(DPS)).not.toBe(landmassOf(LOP));
    expect(landmassOf(CNX)).toBe(landmassOf(CKG));
    expect(landmassOf(TYO)).not.toBe(landmassOf(BJS));
  });

  it("knows which rail networks connect", () => {
    expect(railConnected(CKG, CAN)).toBe(true);
    expect(railConnected(TYO, BJS)).toBe(false);
  });

  it("offers flight, high-speed rail and bus, not a long drive, on the Chinese mainland", () => {
    const modes = possibleModes(CKG, CAN, distanceKm(CKG, CAN));
    expect(modes).toEqual(expect.arrayContaining(["flight", "hsr", "bus"]));
    // ~1,300 km of road is too far to recommend driving.
    expect(modes).not.toContain("car");
    // No flight for a short hop.
    expect(possibleModes(CAN, CAN_SZX, distanceKm(CAN, CAN_SZX))).not.toContain("flight");
  });

  it("formats durations", () => {
    expect(formatDuration(65)).toBe("1 h 5 min");
    expect(formatDuration(120)).toBe("2 h");
    expect(formatDuration(45)).toBe("45 min");
  });
});

describe("road travel outside Asia", () => {
  const YTO = place("YTO", "CA", 43.65, -79.38);
  const IAG = place("IAG", "US", 43.09, -79.06);
  const HNL = place("HNL", "US", 21.31, -157.86);
  const PAR = place("PAR", "FR", 48.86, 2.35);
  const BRU = place("BRU", "BE", 50.85, 4.35);
  const LON = place("LON", "GB", 51.51, -0.13);

  it("drives within North America and mainland Europe", () => {
    expect(possibleModes(YTO, IAG, distanceKm(YTO, IAG))).toContain("car");
    expect(possibleModes(PAR, BRU, distanceKm(PAR, BRU))).toContain("car");
  });

  it("never drives to an island", () => {
    expect(landmassOf(HNL)).not.toBe(landmassOf(IAG));
    expect(possibleModes(PAR, LON, distanceKm(PAR, LON))).not.toContain("car");
  });
});
