import type { City, SeedPlace, SeedResult } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { ideasFrom, seedBodyFor, seedIdeasLine, seedPlacesLine, seedPrefill } from "./seed";

const city = (code: string, name: string): City => ({ code, name, lat: 0, lon: 0, countryIso: "CN", countryName: "China" });
const place = (name: string, cityCode: string | null): SeedPlace => ({ name, cityCode, cityName: null, url: null, note: null, tags: [] });
const seed = (over: Partial<SeedResult> = {}): SeedResult => ({
  title: "Chengdu food trip",
  country: { iso: "CN", name: "China" },
  cities: [city("CTU", "Chengdu")],
  suggestedDays: 4,
  notes: "Hot pot and pandas.",
  places: [place("Shu Jiu Xiang Hotpot", "CTU"), place("Somewhere else", "XIY")],
  more: [],
  url: "https://www.tiktok.com/@a/video/1",
  message: null,
  ...over,
});

describe("what goes to POST /seed", () => {
  it("sends a lone link as the link, and anything else as text", () => {
    expect(seedBodyFor({ text: " https://www.instagram.com/p/x/ " })).toEqual({ url: "https://www.instagram.com/p/x/" });
    expect(seedBodyFor({ text: "Hot pot in Chengdu https://vt.tiktok.com/a/" })).toEqual({ text: "Hot pot in Chengdu https://vt.tiktok.com/a/" });
    expect(seedBodyFor({ text: "Caption", url: "https://youtu.be/x" })).toEqual({ url: "https://youtu.be/x", text: "Caption" });
    expect(seedBodyFor({ text: "   " })).toBeNull();
    expect(seedBodyFor({})).toBeNull();
  });
});

describe("filling in the wizard from a seed", () => {
  it("takes the title, cities, notes and the places in the trip's cities as must-do rows", () => {
    const p = seedPrefill(seed());
    expect(p.name).toBe("Chengdu food trip");
    expect(p.cities.map((c) => c.code)).toEqual(["CTU"]);
    expect(p.notes).toBe("Hot pot and pandas. About 4 days.");
    expect(p.mustDos).toEqual([{ city: city("CTU", "Chengdu"), title: "Shu Jiu Xiang Hotpot" }]);
  });

  it("names the trip after its cities or country when the post had no title", () => {
    expect(seedPrefill(seed({ title: null, cities: [city("CTU", "Chengdu"), city("CKG", "Chongqing"), city("XIY", "Xi'an")] })).name).toBe("Chengdu and Chongqing trip");
    expect(seedPrefill(seed({ title: null, cities: [] })).name).toBe("China trip");
    expect(seedPrefill(seed({ title: null, cities: [], country: null })).name).toBe("");
    expect(seedPrefill(seed({ notes: null, suggestedDays: 1 })).notes).toBe("About 1 day.");
  });
});

describe("the places from a seed", () => {
  it("are kept only when there are some", () => {
    expect(ideasFrom(seed({ places: [], more: [] }))).toBeNull();
    expect(ideasFrom(seed())).toMatchObject({ url: "https://www.tiktok.com/@a/video/1" });
  });

  it("are counted in plain words", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => place(`P${i}`, "CTU"));
    expect(seedPlacesLine({ places: many(1), more: [] })).toBe("1 place will become an idea on the trip.");
    expect(seedPlacesLine({ places: many(10), more: many(5) })).toBe("10 places will become ideas on the trip, and 5 more will wait in the inbox.");
    expect(seedIdeasLine({ added: 3, waiting: 0 })).toBe("Added 3 ideas from your link.");
    expect(seedIdeasLine({ added: 1, waiting: 2 })).toBe("Added 1 idea from your link. 2 places are waiting in the inbox.");
    expect(seedIdeasLine({ added: 0, waiting: 1 })).toBe("No new ideas from your link. 1 place is waiting in the inbox.");
  });
});
