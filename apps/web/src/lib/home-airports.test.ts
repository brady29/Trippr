import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, with no types of its own
import { build, serialise } from "../../../../scripts/home-airports.mjs";
import { airportForTimeZone, airportLabel, cityOf, kmBetween, MAIN_AIRPORTS, nearestAirports, readBook, searchAirports, searchPlaces, type HomeAirportFile } from "./home-airports";

const path = fileURLToPath(new URL("../../public/data/home-airports.json", import.meta.url));
const raw = readFileSync(path, "utf8");
const book = readBook(JSON.parse(raw) as HomeAirportFile);
const codes = (text: string, limit?: number) => searchAirports(book, text, limit).map((m) => m.airport.code);

describe("the welcome page's airport list", () => {
  it("is in step with the seed files (run node scripts/home-airports.mjs)", () => {
    // Line endings aside: a Windows checkout may write CRLF.
    expect(raw.replace(/\r\n/g, "\n")).toBe(serialise(build()));
  });

  it("names a main airport that exists for each city that has several", () => {
    for (const [city, airport] of Object.entries(MAIN_AIRPORTS)) {
      expect(book.byCity.get(city)?.[0]?.code, city).toBe(airport);
    }
  });
});

describe("searchAirports", () => {
  it("finds an airport by its code", () => {
    expect(codes("yyz")[0]).toBe("YYZ");
    expect(codes("LHR")[0]).toBe("LHR");
  });

  it("finds a city's airports, the main one first", () => {
    expect(codes("toronto").slice(0, 2)).toEqual(["YYZ", "YTZ"]);
    expect(codes("london")[0]).toBe("LHR");
    expect(codes("Tokyo").slice(0, 2)).toEqual(["HND", "NRT"]);
  });

  it("finds names as they are typed, accents or not", () => {
    expect(codes("toro")[0]).toBe("YYZ");
    expect(codes("sao paulo")[0]).toBe("GRU");
    expect(codes("heathrow")).toContain("LHR");
  });

  it("offers the nearest airports for a town that has none", () => {
    const [first, second] = searchAirports(book, "Guelph");
    // The big airport of the biggest city nearby, then the ones that are closer.
    expect(first?.airport.code).toBe("YYZ");
    expect(first?.near).toMatchObject({ name: "Guelph" });
    expect(first?.near?.km).toBeLessThan(120);
    expect(second?.near?.km).toBeLessThan(first!.near!.km);
  });

  it("lists a country's main airports, biggest city first", () => {
    const found = searchAirports(book, "Canada");
    expect(found[0]?.airport.code).toBe("YYZ");
    expect(new Set(found.map((m) => m.airport.city.code)).size).toBe(found.length);
    expect(found.every((m) => m.airport.city.countryIso === "CA")).toBe(true);
  });

  it("answers nothing for nothing, and keeps to the limit", () => {
    expect(searchAirports(book, "  ")).toEqual([]);
    expect(searchAirports(book, "zzzzqq")).toEqual([]);
    expect(codes("san", 5)).toHaveLength(5);
    expect(new Set(codes("s", 7)).size).toBe(7);
  });
});

describe("home from the airport", () => {
  it("guesses the main airport of the time zone's biggest city", () => {
    expect(airportForTimeZone(book, "America/Toronto")?.code).toBe("YYZ");
    expect(airportForTimeZone(book, "Europe/London")?.code).toBe("LHR");
    expect(airportForTimeZone(book, "Mars/Olympus")).toBeNull();
    expect(airportForTimeZone(book, null)).toBeNull();
  });

  it("gives the city the new-trip form flies from", () => {
    const yyz = book.byCode.get("YYZ")!;
    expect(cityOf(yyz)).toMatchObject({ code: "YTO", name: "Toronto", countryIso: "CA", countryName: "Canada" });
    expect(airportLabel(yyz)).toBe("Toronto Pearson (YYZ)");
  });

  it("measures distance over the globe", () => {
    const yyz = book.byCode.get("YYZ")!;
    const lhr = book.byCode.get("LHR")!;
    expect(Math.round(kmBetween(yyz, lhr) / 100)).toBe(57);
    expect(nearestAirports(book, yyz, 1)[0]?.airport.code).toBe("YYZ");
  });
});

describe("searchPlaces", () => {
  it("finds a country before its cities, and cities biggest first", () => {
    const found = searchPlaces(book, "japan");
    expect(found[0]).toMatchObject({ kind: "country", country: { iso: "JP", name: "Japan" } });
    const kyo = searchPlaces(book, "kyo").flatMap((p) => (p.kind === "city" ? [p.city.name] : []));
    expect(kyo[0]).toBe("Kyoto");
    expect(searchPlaces(book, "lisbon")[0]).toMatchObject({ kind: "city", city: { name: "Lisbon", countryIso: "PT" } });
    expect(searchPlaces(book, "")).toEqual([]);
  });
});
