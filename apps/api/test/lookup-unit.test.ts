/**
 * The lookup's safety checks as pure functions: no database, no network.
 */
import type { Candidate } from "@google/genai";
import { describe, expect, it } from "vitest";
import { checkLookup, collectGroundingUrls, findPlace, type FinderDeps, type LookupInput, type LookupResult } from "../src/services/inbox/lookup";

const raw = (over: Partial<LookupResult> = {}): LookupResult => ({
  placeName: "teamLab Planets TOKYO",
  address: "6-1-16 Toyosu, Koto City, Tokyo",
  cityCode: "TYO",
  website: null,
  ticketUrl: null,
  reserveUrl: null,
  eventDate: null,
  confidence: "high",
  evidence: [],
  seenUrls: [],
  ...over,
});

const known = new Set(["TYO", "OSA"]);

describe("collectGroundingUrls", () => {
  it("reads URLs from search results, pages URL context read and Maps places, and nothing the model wrote", () => {
    const candidate = {
      content: { role: "model", parts: [{ text: '{"website":"https://made-up.example.com/"}' }] },
      groundingMetadata: {
        groundingChunks: [
          { web: { uri: "https://www.klook.com/activity/1/", title: "Klook", domain: "klook.com" } },
          // Vertex AI gives a redirect for search results: the result's home page is kept from its domain instead.
          { web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc", title: "teamlab.art", domain: "teamlab.art" } },
          { web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/def", title: "wikipedia.org" } },
          { web: { uri: "http://plain.example.com/", title: "Not https" } },
          { maps: { uri: "https://maps.google.com/?cid=42", title: "teamLab Planets TOKYO", placeId: "places/xyz" } },
        ],
      },
      urlContextMetadata: {
        urlMetadata: [
          { retrievedUrl: "https://ticket.teamlab.art/planets/", urlRetrievalStatus: "URL_RETRIEVAL_STATUS_SUCCESS" },
          { retrievedUrl: "https://paywalled.example.com/", urlRetrievalStatus: "URL_RETRIEVAL_STATUS_PAYWALL" },
        ],
      },
    } as unknown as Candidate;
    const { urls, maps } = collectGroundingUrls(candidate);
    expect(urls.sort()).toEqual(
      [
        "https://klook.com/",
        "https://maps.google.com/?cid=42",
        "https://teamlab.art/",
        "https://ticket.teamlab.art/planets/",
        "https://wikipedia.org/",
        "https://www.klook.com/activity/1/",
      ].sort(),
    );
    expect(maps).toEqual([{ title: "teamLab Planets TOKYO", uri: "https://maps.google.com/?cid=42" }]);
  });
});

describe("checkLookup", () => {
  it("keeps links seen in tool results or in the message", () => {
    const checked = checkLookup(
      raw({
        website: "https://www.teamlab.art/",
        ticketUrl: "https://ticket.teamlab.art/planets/",
        reserveUrl: "https://www.tablecheck.com/shops/x/reserve",
        seenUrls: ["https://www.teamlab.art/e/planets/", "https://ticket.teamlab.art/planets/"],
      }),
      { messageUrls: ["https://www.tablecheck.com/shops/x/reserve"], knownCities: known },
    );
    expect(checked).toMatchObject({
      website: "https://www.teamlab.art/",
      ticketUrl: "https://ticket.teamlab.art/planets/",
      reserveUrl: "https://www.tablecheck.com/shops/x/reserve",
      dropped: [],
    });
  });

  it("drops links nobody saw, non-https links and private hosts", () => {
    const checked = checkLookup(
      raw({
        website: "https://teamlab-official.example.com/",
        ticketUrl: "http://ticket.teamlab.art/planets/",
        reserveUrl: "https://192.168.0.10/reserve",
        seenUrls: ["http://ticket.teamlab.art/planets/", "https://192.168.0.10/reserve"],
      }),
      { messageUrls: [], knownCities: known },
    );
    expect(checked).toMatchObject({ website: null, ticketUrl: null, reserveUrl: null });
    expect(checked.dropped).toHaveLength(3);
  });

  it("checks city codes, dates, lengths and confidence, and ignores fields it doesn't know", () => {
    const checked = checkLookup(
      { ...raw({ cityCode: "zzz", eventDate: "2027-02-30", placeName: `  ${"x".repeat(300)}\u0000 `, evidence: ["a", "", "b"] }), lat: 1, lon: 2 } as LookupResult,
      { messageUrls: [], knownCities: known },
    );
    expect(checked.cityCode).toBeNull();
    expect(checked.eventDate).toBeNull();
    expect(checked.placeName).toHaveLength(120);
    expect(checked.evidence).toEqual(["a", "b"]);
    expect(checked).not.toHaveProperty("lat");
    expect(checkLookup(raw({ cityCode: "osa", eventDate: "2027-05-15" }), { messageUrls: [], knownCities: known })).toMatchObject({
      cityCode: "OSA",
      eventDate: "2027-05-15",
    });
    expect(checkLookup(raw({ placeName: null, confidence: "high" }), { messageUrls: [], knownCities: known }).confidence).toBe("low");
  });
});

describe("findPlace", () => {
  const tokyo = { code: "TYO", name: "Tokyo", lat: 35.6812, lon: 139.7671, countryIso: "JP", countryName: "Japan" };
  const input: LookupInput = {
    kind: "activity",
    title: "teamLab Planets",
    city: { code: "TYO", name: "Tokyo", countryName: "Japan" },
    routeCities: [],
    link: { url: "https://www.tiktok.com/@a/video/1", kind: "social", title: null, author: null },
    note: null,
    message: "",
  };
  const deps = (answer: LookupResult | null, point: { lat: number; lon: number; address: string } | null) => {
    const asked: string[] = [];
    const d = {
      lookup: { name: "fake", lookup: async () => answer },
      places: {
        enabled: true,
        find: async (text: string) => {
          asked.push(text);
          return point ? { ...point, osmId: null } : null;
        },
      },
      repos: { cities: { get: async (code: string) => (code === "TYO" ? tokyo : null) } },
    } as unknown as FinderDeps;
    return { d, asked };
  };

  it("pins from the geocoder, never from the model, and only 'placed' when confident", async () => {
    const answer = { ...raw(), lat: 1, lon: 2 } as LookupResult;
    const { d, asked } = deps(answer, { lat: 35.649, lon: 139.79, address: "teamLab Planets TOKYO, Toyosu, Tokyo" });
    const out = await findPlace(d, input, { messageUrls: [], knownCities: known });
    expect(out).toMatchObject({ state: "done", cityCode: "TYO", place: { lat: 35.649, lon: 139.79, placeStatus: "placed" } });
    expect(asked[0]).toBe("teamLab Planets TOKYO, 6-1-16 Toyosu, Koto City, Tokyo");

    const unsure = deps(raw({ confidence: "medium" }), { lat: 35.649, lon: 139.79, address: "teamLab Planets TOKYO" });
    expect((await findPlace(unsure.d, input, { messageUrls: [], knownCities: known })).place?.placeStatus).toBe("check");

    const far = deps(raw(), { lat: 34.69, lon: 135.5, address: "teamLab Planets, Osaka" });
    expect((await findPlace(far.d, input, { messageUrls: [], knownCities: known })).place?.placeStatus).toBe("not_found");
  });

  it("links the Google Maps place Gemini found under the same name, unless the message had its own Maps link", async () => {
    const maps = [
      { title: "Toyosu Market", uri: "https://maps.google.com/?cid=1" },
      { title: "teamLab Planets TOKYO", uri: "https://maps.google.com/?cid=2" },
    ];
    const { d } = deps(raw({ mapsPlaces: maps }), null);
    expect((await findPlace(d, input, { messageUrls: [], knownCities: known })).place?.mapsUrl).toBe("https://maps.google.com/?cid=2");
    const own = await findPlace(d, { ...input, link: { url: "https://maps.app.goo.gl/abc", kind: "google-maps", title: null, author: null } }, { messageUrls: [], knownCities: known });
    expect(own.place?.mapsUrl).toBe("https://maps.app.goo.gl/abc");
    const none = deps(raw({ mapsPlaces: [{ title: "Somewhere else", uri: "https://maps.google.com/?cid=9" }] }), null);
    expect((await findPlace(none.d, input, { messageUrls: [], knownCities: known })).place?.mapsUrl).toBeNull();
  });

  it("fails when the place isn't identified, keeping the message's own links", async () => {
    const { d } = deps(null, null);
    const out = await findPlace(d, { ...input, link: { url: "https://maps.app.goo.gl/abc", kind: "google-maps", title: null, author: null } }, { messageUrls: [], knownCities: known });
    expect(out).toMatchObject({ state: "failed", place: { mapsUrl: "https://maps.app.goo.gl/abc" } });
  });
});
