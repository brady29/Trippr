import { describe, expect, it } from "vitest";
import { SEED_MAX_MORE, SEED_MAX_PLACES, seedBody, seedIdeasBody, seedPlaceSchema, seedResultSchema } from "../src";

const place = (name: string) => ({ name, cityCode: "ctu", cityName: "Chengdu", url: null, note: null, tags: ["Food"] });
const result = (over: object = {}) => ({
  title: "Chengdu food trip",
  country: { iso: "CN", name: "China" },
  cities: [{ code: "CTU", name: "Chengdu", lat: 30.66, lon: 104.06, countryIso: "CN", countryName: "China" }],
  suggestedDays: 4,
  notes: null,
  places: [place("Hotpot")],
  more: [],
  url: null,
  message: null,
  ...over,
});

describe("seed contracts", () => {
  it("takes a link, some text, or both, and nothing else", () => {
    expect(seedBody.safeParse({ url: "https://www.tiktok.com/@a/video/1" }).success).toBe(true);
    expect(seedBody.safeParse({ text: "10 things to eat in Seoul" }).success).toBe(true);
    expect(seedBody.safeParse({}).success).toBe(false);
    expect(seedBody.safeParse({ text: "   " }).success).toBe(false);
    expect(seedBody.safeParse({ url: "not a link" }).success).toBe(false);
    expect(seedBody.safeParse({ text: "x".repeat(4001) }).success).toBe(false);
  });

  it("normalises a place's city code and tags", () => {
    expect(seedPlaceSchema.parse(place("Hotpot"))).toMatchObject({ cityCode: "CTU", tags: ["food"] });
    expect(seedPlaceSchema.safeParse({ ...place("Hotpot"), tags: ["a", "b", "c", "d"] }).success).toBe(false);
    expect(seedPlaceSchema.safeParse({ ...place(""), name: " " }).success).toBe(false);
  });

  it("caps a result at 10 places, with up to 20 more waiting", () => {
    expect(seedResultSchema.safeParse(result()).success).toBe(true);
    const many = (n: number) => Array.from({ length: n }, (_, i) => place(`Place ${i}`));
    expect(seedResultSchema.safeParse(result({ places: many(SEED_MAX_PLACES) })).success).toBe(true);
    expect(seedResultSchema.safeParse(result({ places: many(SEED_MAX_PLACES + 1) })).success).toBe(false);
    expect(seedResultSchema.safeParse(result({ more: many(SEED_MAX_MORE) })).success).toBe(true);
    expect(seedResultSchema.safeParse(result({ more: many(SEED_MAX_MORE + 1) })).success).toBe(false);
  });

  it("keeps a suggested length between 1 and 60 days", () => {
    expect(seedResultSchema.safeParse(result({ suggestedDays: null })).success).toBe(true);
    expect(seedResultSchema.safeParse(result({ suggestedDays: 0 })).success).toBe(false);
    expect(seedResultSchema.safeParse(result({ suggestedDays: 61 })).success).toBe(false);
    expect(seedResultSchema.safeParse(result({ suggestedDays: 2.5 })).success).toBe(false);
  });

  it("adds at most 10 ideas at once from a seed", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => place(`Place ${i}`));
    expect(seedIdeasBody.parse({ places: many(3) }).more).toEqual([]);
    expect(seedIdeasBody.safeParse({ places: many(SEED_MAX_PLACES + 1) }).success).toBe(false);
    expect(seedIdeasBody.safeParse({ places: many(2), more: many(SEED_MAX_MORE + 1) }).success).toBe(false);
  });
});
