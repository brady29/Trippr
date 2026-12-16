/**
 * Starting a trip from a link or a screenshot (feature 5), as pure functions: no database, no network.
 */
import { SEED_MAX_CITIES, SEED_MAX_MORE, SEED_MAX_PLACES, seedResultSchema, type City } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { basicSeedReader, EMPTY_SEED, urlRead, type SeedFound } from "../src/services/seed/reader";
import {
  buildSeedResult,
  INSTAGRAM_MESSAGE,
  isInstagram,
  NOTHING_FOUND_MESSAGE,
  pickCity,
  seedItems,
  UNREADABLE_LINK_MESSAGE,
  type CityResolver,
} from "../src/services/seed/service";

const city = (code: string, name: string, countryIso: string, countryName: string): City => ({ code, name, countryIso, countryName, lat: 0, lon: 0 });
const CITIES = [
  city("CTU", "Chengdu", "CN", "China"),
  city("CKG", "Chongqing", "CN", "China"),
  city("SEL", "Seoul", "KR", "South Korea"),
  city("PUS", "Busan", "KR", "South Korea"),
  city("TYO", "Tokyo", "JP", "Japan"),
  city("OSA", "Osaka", "JP", "Japan"),
  city("KYO", "Kyoto", "JP", "Japan"),
  city("SPR", "Springfield", "US", "United States"),
];

/** Resolves against CITIES, like the graph resolver does against the database. */
const resolver: CityResolver = {
  async byCode(code) {
    return CITIES.find((c) => c.code === code.trim().toUpperCase()) ?? null;
  },
  async byName(name, iso) {
    return pickCity(CITIES, name, iso);
  },
  async countryName(iso) {
    return CITIES.find((c) => c.countryIso === iso)?.countryName ?? null;
  },
};

const found = (over: Partial<SeedFound>): SeedFound => ({ ...EMPTY_SEED, ...over });
const place = (name: string, over: Partial<SeedFound["places"][number]> = {}) => ({ name, cityName: null, cityCode: null, url: null, note: null, tags: [], ...over });
const noFile = { url: null, file: null };

describe("buildSeedResult", () => {
  it("matches cities to cities Gadaboo knows, by code or by name, once each and in order", async () => {
    const result = await buildSeedResult(
      found({
        country: "cn",
        cities: [
          { name: "Chengdu", cityCode: "CTU", countryIso: "CN" },
          { name: "chongqing", cityCode: null, countryIso: null },
          { name: "Chengdu", cityCode: null, countryIso: "CN" },
          { name: "Atlantis", cityCode: null, countryIso: "CN" },
        ],
      }),
      noFile,
      resolver,
    );
    expect(result.cities.map((c) => c.code)).toEqual(["CTU", "CKG"]);
    expect(result.country).toEqual({ iso: "CN", name: "China" });
    expect(result.message).toBeNull();
    expect(seedResultSchema.safeParse(result).success).toBe(true);
  });

  it("caps cities, and keeps the country from the first city when the reader gave none", async () => {
    const result = await buildSeedResult(
      found({ cities: CITIES.slice(0, 7).map((c) => ({ name: c.name, cityCode: c.code, countryIso: c.countryIso })) }),
      noFile,
      resolver,
    );
    expect(result.cities).toHaveLength(SEED_MAX_CITIES);
    expect(result.country?.iso).toBe("CN");
  });

  it("keeps the first 10 places as ideas and the rest of a long list for a person, dropping repeats", async () => {
    const names = Array.from({ length: 40 }, (_, i) => `Place ${i + 1}`);
    const result = await buildSeedResult(
      found({ cities: [{ name: "Seoul", cityCode: "SEL", countryIso: "KR" }], places: [place("Place 1"), ...names.map((n) => place(n))] }),
      noFile,
      resolver,
    );
    expect(result.places).toHaveLength(SEED_MAX_PLACES);
    expect(result.places.map((p) => p.name)).toEqual(names.slice(0, 10));
    expect(result.more).toHaveLength(SEED_MAX_MORE);
    expect(result.more[0]!.name).toBe("Place 11");
    // A post about one city puts its places there.
    expect(result.places.every((p) => p.cityCode === "SEL" && p.cityName === "Seoul")).toBe(true);
    expect(seedResultSchema.safeParse(result).success).toBe(true);
  });

  it("places each idea in its own city, adding that city to the trip", async () => {
    const result = await buildSeedResult(
      found({
        cities: [{ name: "Tokyo", cityCode: "TYO", countryIso: "JP" }],
        places: [place("Fushimi Inari", { cityName: "Kyoto" }), place("Dotonbori", { cityCode: "osa" }), place("Somewhere", { cityName: "Nowhere" })],
      }),
      noFile,
      resolver,
    );
    expect(result.places.map((p) => p.cityCode)).toEqual(["KYO", "OSA", null]);
    expect(result.places[2]!.cityName).toBe("Nowhere");
    expect(result.cities.map((c) => c.code)).toEqual(["TYO", "KYO", "OSA"]);
  });

  it("cleans what the model wrote: lengths, tags, links, days", async () => {
    const result = await buildSeedResult(
      found({
        title: `  ${"Long title ".repeat(20)}`,
        suggestedDays: 400,
        notes: "x".repeat(900),
        cities: [{ name: "Chengdu", cityCode: "CTU", countryIso: "CN" }],
        places: [
          place("Hotpot", { url: "javascript:alert(1)", tags: ["Food", "food", "#yum", "spicy", "late night", "extra"], note: "  Very   good. " }),
          place("Panda base", { url: "https://www.panda.org.cn/en/" }),
        ],
      }),
      { url: "https://www.tiktok.com/@eats/video/1", file: null },
      resolver,
    );
    expect(result.title!.length).toBeLessThanOrEqual(80);
    expect(result.suggestedDays).toBe(60);
    expect(result.notes!.length).toBe(500);
    // A bad link falls back to the post the seed came from.
    expect(result.places[0]).toMatchObject({ url: "https://www.tiktok.com/@eats/video/1", tags: ["food", "spicy", "late night"], note: "Very good." });
    expect(result.places[1]!.url).toBe("https://www.panda.org.cn/en/");
    expect(result.url).toBe("https://www.tiktok.com/@eats/video/1");
    expect(seedResultSchema.safeParse(result).success).toBe(true);
  });

  it("ignores a length that isn't a number of days", async () => {
    expect((await buildSeedResult(found({ suggestedDays: 0 }), noFile, resolver)).suggestedDays).toBeNull();
    expect((await buildSeedResult(found({ suggestedDays: 4.6 }), noFile, resolver)).suggestedDays).toBe(5);
  });
});

describe("what the seed says when it found nothing", () => {
  it("asks for a screenshot of an Instagram post it couldn't read", async () => {
    const result = await buildSeedResult(found({ readable: false }), { url: "https://www.instagram.com/p/abc123/", file: null }, resolver);
    expect(result.message).toBe(INSTAGRAM_MESSAGE);
    expect(result.message).toMatch(/screenshot/);
    // Even when the model says it read it, an Instagram link with nothing in it asks for a screenshot.
    expect((await buildSeedResult(found({}), { url: "https://instagram.com/reel/xyz", file: null }, resolver)).message).toBe(INSTAGRAM_MESSAGE);
  });

  it("says so when another link couldn't be opened", async () => {
    const result = await buildSeedResult(found({ readable: false }), { url: "https://example.com/post", file: null }, resolver);
    expect(result.message).toBe(UNREADABLE_LINK_MESSAGE);
  });

  it("says nothing was found in a screenshot without places", async () => {
    const result = await buildSeedResult(found({}), { url: null, file: { name: "s.jpg", mimeType: "image/jpeg", base64: "" } }, resolver);
    expect(result.message).toBe(NOTHING_FOUND_MESSAGE);
  });

  it("has no message when an Instagram caption named a place", async () => {
    const result = await buildSeedResult(found({ readable: false, places: [place("Gamcheon Culture Village", { cityName: "Busan" })] }), { url: "https://www.instagram.com/p/abc/", file: null }, resolver);
    expect(result.message).toBeNull();
    expect(result.places[0]!.cityCode).toBe("PUS");
  });

  it("knows Instagram links", () => {
    expect(isInstagram("https://www.instagram.com/p/x/")).toBe(true);
    expect(isInstagram("https://m.instagram.com/reel/x")).toBe(true);
    expect(isInstagram("https://instagr.am/p/x")).toBe(true);
    expect(isInstagram("https://notinstagram.com/p/x")).toBe(false);
    expect(isInstagram(null)).toBe(false);
  });
});

describe("pickCity", () => {
  it("prefers the same name in the right country", () => {
    const list = [city("SPX", "Springfield", "CA", "Canada"), CITIES[7]!];
    expect(pickCity(list, "Springfield", "US")!.code).toBe("SPR");
    expect(pickCity(list, "springfield", null)!.code).toBe("SPX");
    expect(pickCity(list, "Springfield", "FR")).toBeNull();
  });
});

describe("urlRead", () => {
  it("reads URL context's status for the link", () => {
    expect(urlRead({ urlContextMetadata: { urlMetadata: [{ retrievedUrl: "https://instagram.com/p/x", urlRetrievalStatus: "URL_RETRIEVAL_STATUS_ERROR" as never }] } })).toBe(false);
    expect(urlRead({ urlContextMetadata: { urlMetadata: [{ retrievedUrl: "https://a.example", urlRetrievalStatus: "URL_RETRIEVAL_STATUS_SUCCESS" as never }] } })).toBe(true);
    expect(urlRead({})).toBeNull();
    expect(urlRead(undefined)).toBeNull();
  });
});

describe("seedItems", () => {
  it("turns places into the inbox reader's activity items", () => {
    const items = seedItems([{ name: "Hotpot", cityCode: "CTU", cityName: "Chengdu", url: null, note: "Numbing.", tags: ["food"] }], "https://www.tiktok.com/@a/video/1");
    expect(items).toEqual([
      {
        kind: "activity",
        summary: "Hotpot, Chengdu (from the link the trip started with)",
        leg: null,
        stay: null,
        expense: null,
        activity: { title: "Hotpot", cityCode: "CTU", url: "https://www.tiktok.com/@a/video/1", tags: ["food"], costCad: null, note: "Numbing." },
      },
    ]);
  });
});

describe("basicSeedReader", () => {
  const ctx = { cities: CITIES.map((c) => ({ code: c.code, name: c.name, countryName: c.countryName })), today: "2027-01-01" };

  it("finds the cities pasted text names", async () => {
    const result = await basicSeedReader.read({ url: null, text: "Two days in Seoul then the beach in Busan", links: [], file: null }, ctx);
    expect(result.cities.map((c) => c.cityCode).sort()).toEqual(["PUS", "SEL"]);
    expect(result.readable).toBe(true);
  });

  it("can't read a bare link", async () => {
    const result = await basicSeedReader.read({ url: "https://www.instagram.com/p/x/", text: "https://www.instagram.com/p/x/", links: [], file: null }, ctx);
    expect(result).toMatchObject({ readable: false, cities: [], places: [] });
  });
});
