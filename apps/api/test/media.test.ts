import type { MediaCoverage, MediaResponse, RouteView } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lookUpCityCover, pickCityFile } from "../src/services/media/city-covers";
import { parseCommonsPages, parseWikidataFiles, toMediaItem } from "../src/services/media/commons";
import { lookUpMedia, mediaKey, ttlDaysFor } from "../src/services/media/service";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";

const info = (name: string, over: Record<string, unknown> = {}) => ({
  title: `File:${name}`,
  imageinfo: [
    {
      url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${encodeURIComponent(name)}`,
      descriptionurl: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(name)}`,
      thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${encodeURIComponent(name)}/960px-x.jpg`,
      thumbwidth: 960,
      thumbheight: 640,
      width: 4000,
      height: 2667,
      mime: name.endsWith(".webm") ? "video/webm" : "image/jpeg",
      extmetadata: { Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Kakidai">Kakidai</a>' }, LicenseShortName: { value: "CC BY-SA 4.0" }, LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" } },
      ...over,
    },
  ],
});

/** Answers like Wikidata and Commons do, and counts the calls. */
function fakeWikimedia() {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = new URL(String(input));
    calls.push(url.hostname + url.search);
    let body: unknown = {};
    if (url.hostname === "www.wikidata.org" && url.searchParams.get("action") === "wbsearchentities") {
      // Every city name finds Tokyo's item (and one far away); only a city near it may take its photo.
      body = { search: [{ id: "Q999" }, { id: "Q1490" }] };
    } else if (url.hostname === "www.wikidata.org" && url.searchParams.get("ids") === "Q999|Q1490") {
      body = {
        entities: {
          Q999: { claims: { P625: [{ mainsnak: { datavalue: { value: { latitude: 51.5, longitude: -0.12 } } } }], P18: [{ mainsnak: { datavalue: { value: "Elsewhere.jpg" } } }] } },
          Q1490: { claims: { P625: [{ mainsnak: { datavalue: { value: { latitude: 35.69, longitude: 139.69 } } } }], P18: [{ mainsnak: { datavalue: { value: "Tokyo montage.jpg" } } }] } },
        },
      };
    } else if (url.hostname === "www.wikidata.org") {
      const id = url.searchParams.get("ids")!;
      body = { entities: { [id]: { claims: { P18: [{ mainsnak: { datavalue: { value: "Tokyo Dome night.jpg" } } }], P10: [{ mainsnak: { datavalue: { value: "Tokyo Dome crowd.webm" } } }] } } } };
    } else if (url.hostname === "www.googleapis.com") {
      body = {
        items: [
          { id: { videoId: "abcdefghijk" }, snippet: { title: "Random city vlog", channelTitle: "Someone" } },
          { id: { videoId: "Dome1234567" }, snippet: { title: "Inside the Tokyo Dome! #shorts", channelTitle: "Ballpark Fan", thumbnails: { high: { url: "https://i.ytimg.com/vi/Dome1234567/hq.jpg" } } } },
          { id: { videoId: "HotPot12345" }, snippet: { title: "Chongqing hot pot &amp; chili 🔥", channelTitle: "Food Fan" } },
        ],
      };
    } else if (url.searchParams.get("generator") === "search") {
      const q = url.searchParams.get("gsrsearch") ?? "";
      body = q.toLowerCase().includes("hot pot")
        ? { query: { pages: [{ ...info("IMG 2231.jpg"), index: 2 }, { ...info("Chongqing hot pot.jpg"), index: 1 }] } }
        : { query: { pages: [{ ...info("Stadium crowd.jpg"), index: 1 }, { ...info("Tokyo Dome from above.jpg"), index: 2 }] } };
    } else if (url.searchParams.get("generator") === "geosearch") {
      body = {
        query: {
          pages: [
            { ...info("Area map.jpg"), coordinates: [{ dist: 10 }] },
            { ...info("Tokyo Dome gate 12.jpg"), coordinates: [{ dist: 120 }] },
            { ...info("Corner shop.jpg"), coordinates: [{ dist: 40 }] },
          ],
        },
      };
    } else if (url.searchParams.get("titles")) {
      body = { query: { pages: url.searchParams.get("titles")!.split("|").map((t) => info(t.replace(/^File:/, ""))) } };
    } else if (url.hostname === "www.tiktok.com") {
      body = { thumbnail_url: "https://p16.tiktokcdn.com/still.jpg" };
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe("reading Wikidata and Commons", () => {
  it("finds the photo and video files of an item", () => {
    const body = { entities: { Q1: { claims: { P18: [{ mainsnak: { datavalue: { value: "A.jpg" } } }, { mainsnak: {} }], P10: [{ mainsnak: { datavalue: { value: "B.webm" } } }] } } } };
    expect(parseWikidataFiles(body, "Q1")).toEqual({ images: ["A.jpg"], videos: ["B.webm"] });
    expect(parseWikidataFiles({}, "Q1")).toEqual({ images: [], videos: [] });
  });

  it("turns Commons pages into card items with credit, and leaves out missing pages", () => {
    const hits = parseCommonsPages({ query: { pages: [info("Senso-ji.jpg"), { title: "File:Gone.jpg", missing: true }, info("Clip.webm")] } });
    expect(hits).toHaveLength(2);
    expect(toMediaItem(hits[0]!)).toMatchObject({
      kind: "image",
      width: 960,
      credit: { author: "Kakidai", licence: "CC BY-SA 4.0", source: "Wikimedia Commons", sourceUrl: expect.stringContaining("commons.wikimedia.org/wiki/File:") },
    });
    expect(toMediaItem(hits[1]!)).toMatchObject({ kind: "video", poster: expect.stringContaining("960px") });
  });
});

describe("looking up a place", () => {
  const place = { id: "a1", title: "Tokyo Dome", url: "https://www.tiktok.com/@fan/video/7212345678901234567", lat: 35.7056, lon: 139.7519, wikidataQid: "Q1053418", category: "stadium" };

  it("puts the group's clip first, then a short video, the place's own photo and video, then photos found by name", async () => {
    const { fetchImpl, calls } = fakeWikimedia();
    const items = await lookUpMedia({ fetchImpl, userAgent: "test", youtube: { fetchImpl, apiKey: "test-key-123" } }, { ...place, cityName: "Tokyo" });
    expect(items.map((i) => i.kind)).toEqual(["embed", "embed", "image", "video", "image"]);
    expect(items[0]).toMatchObject({ provider: "tiktok", poster: "https://p16.tiktokcdn.com/still.jpg", credit: { author: "Shared by the group" } });
    // Only the video whose title names the place; one, since the group already shared a clip.
    expect(items[1]).toMatchObject({ provider: "youtube", embedUrl: expect.stringContaining("Dome1234567"), credit: { author: "Ballpark Fan", source: "YouTube" } });
    // The search's file named after the place comes first.
    expect(items[4]).toMatchObject({ kind: "image", credit: { sourceUrl: expect.stringContaining("Tokyo%20Dome%20from%20above") } });
    expect(calls.some((c) => c.includes("geosearch"))).toBe(false);
    expect(ttlDaysFor(items)).toBe(2);
  });

  it("shows hot pot for hot pot: no photos of whatever was near the restaurant", async () => {
    const { fetchImpl, calls } = fakeWikimedia();
    const hotpot = { id: "a2", title: "Chongqing hot pot", url: null, lat: 29.56, lon: 106.55, wikidataQid: null, category: "restaurant", cityName: "Chongqing" };
    const items = await lookUpMedia({ fetchImpl, userAgent: "test", youtube: { fetchImpl, apiKey: "test-key-123" } }, hotpot);
    expect(items.map((i) => (i.kind === "embed" ? i.embedUrl.match(/embed\/(\w+)/)?.[1] : i.credit.sourceUrl.split("File:")[1]))).toEqual([
      "HotPot12345",
      "Chongqing%20hot%20pot.jpg",
      "IMG%202231.jpg",
    ]);
    expect(items[0]).toMatchObject({ kind: "embed", credit: { author: "Food Fan" } });
    expect(calls.some((c) => c.includes("geosearch"))).toBe(false);
    expect(calls.find((c) => c.startsWith("www.googleapis.com"))).toContain("q=Chongqing+hot+pot+%23shorts");
  });

  it("uses photos taken near a sight only when their names say what they show", async () => {
    const { fetchImpl, calls } = fakeWikimedia();
    const sight = { id: "a3", title: "Tokyo Dome", url: null, lat: 35.7056, lon: 139.7519, wikidataQid: null, category: "sports_venue", cityName: "Tokyo" };
    // Without search results to fill it, the nearby photos are asked for; only "Tokyo Dome gate 12" names the place.
    const noSearch = (async (input: string | URL) =>
      String(input).includes("generator=search") ? new Response(JSON.stringify({ query: { pages: [] } })) : fetchImpl(input)) as unknown as typeof fetch;
    const items = await lookUpMedia({ fetchImpl: noSearch, userAgent: "test" }, sight);
    expect(items.map((i) => (i.kind === "image" ? decodeURIComponent(i.credit.sourceUrl.split("File:")[1]!) : i.kind))).toEqual(["Tokyo Dome gate 12.jpg"]);
    expect(calls.some((c) => c.includes("geosearch"))).toBe(true);
  });

  it("still shows the shared clip when nothing else can be reached", async () => {
    const down = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const items = await lookUpMedia({ fetchImpl: down, userAgent: "test" }, { ...place, url: "https://youtu.be/dQw4w9WgXcQ" });
    expect(items).toEqual([expect.objectContaining({ kind: "embed", provider: "youtube", poster: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" })]);
    expect(ttlDaysFor([])).toBe(7);
    expect(mediaKey(place)).not.toBe(mediaKey({ ...place, lat: 35.7 }));
    // Turning YouTube on looks every place up again.
    expect(mediaKey(place)).not.toBe(mediaKey(place, true));
  });
});

describe("city covers", () => {
  const near = (lat: number, lon: number, extra: Record<string, unknown> = {}) => ({ claims: { P625: [{ mainsnak: { datavalue: { value: { latitude: lat, longitude: lon } } } }], ...extra } });
  const file = (name: string) => [{ mainsnak: { datavalue: { value: name } } }];

  it("takes the first item near the city, its photo first and else its Wikivoyage banner", () => {
    const body = { entities: { Q1: near(51.5, -0.1, { P18: file("London.jpg") }), Q2: near(35.7, 139.7, { P948: file("Tokyo banner.jpg") }), Q3: near(35.7, 139.7, { P18: file("Tokyo.jpg") }) } };
    expect(pickCityFile(body, ["Q1", "Q2", "Q3"], { lat: 35.68, lon: 139.77 })).toEqual({ qid: "Q2", file: "Tokyo banner.jpg", property: "P948" });
    expect(pickCityFile(body, ["Q3", "Q2"], { lat: 35.68, lon: 139.77 })).toEqual({ qid: "Q3", file: "Tokyo.jpg", property: "P18" });
    expect(pickCityFile(body, ["Q1"], { lat: 35.68, lon: 139.77 })).toBeNull();
  });

  it("looks a city up on Wikidata and Commons and keeps the credit", async () => {
    const wiki = fakeWikimedia();
    const cover = await lookUpCityCover({ fetchImpl: wiki.fetchImpl, userAgent: "test" }, { code: "TYO", name: "Tokyo", lat: 35.68, lon: 139.77 });
    expect(cover).toEqual({
      file: "Tokyo montage.jpg",
      url: null,
      width: 4000,
      height: 2667,
      credit: { author: "Kakidai", licence: "CC BY-SA 4.0", licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0", sourceUrl: expect.stringContaining("commons.wikimedia.org/wiki/File:"), source: "Wikimedia Commons" },
    });
    expect(await lookUpCityCover({ fetchImpl: wiki.fetchImpl, userAgent: "test" }, { code: "LON", name: "London", lat: 51.5, lon: -0.12 })).toMatchObject({ file: "Elsewhere.jpg" });
  });
});

describe("GET /trips/:id/media", () => {
  let h: Harness;
  let api: Awaited<ReturnType<typeof signIn>>["api"];
  const wiki = fakeWikimedia();
  let ids: string[] = [];

  beforeAll(async () => {
    h = await startHarness({ env: { MEDIA: "on" }, mediaFetch: wiki.fetchImpl });
    const owner = await signIn(h.app, "Media Owner");
    api = owner.api;
    await api.post(`/invites/${h.ownerInvite}/accept`);
    const rows = await h.db.query<{ id: string }>("MATCH (a:Activity)-[:FOR]->(:Trip {id: $trip}) RETURN a.id AS id ORDER BY id LIMIT 2", { trip: TRIP });
    ids = rows.map((r) => r.id);
    await h.db.query("MATCH (a:Activity {id: $id}) SET a.wikidataQid = 'Q1053418', a.lat = 35.7056, a.lon = 139.7519", { id: ids[0] });
  });
  afterAll(async () => h?.close());

  it("returns photos for the cards asked for, and caches them", async () => {
    const res = await api.get<MediaResponse>(`/trips/${TRIP}/media?ids=${ids.join(",")},not-in-this-trip`);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toContain("private");
    expect(Object.keys(res.body.items).sort()).toEqual([...ids].sort());
    expect(res.body.items[ids[0]!]!.length).toBeGreaterThan(1);
    expect(res.body.items[ids[0]!]![0]).toMatchObject({ kind: "image", credit: { licence: "CC BY-SA 4.0" } });

    const before = wiki.calls.length;
    await api.get(`/trips/${TRIP}/media?ids=${ids[0]}`);
    expect(wiki.calls.length).toBe(before);

    // A new pin is a different place to look: it's looked up again.
    await h.db.query("MATCH (a:Activity {id: $id}) SET a.lat = 35.71", { id: ids[0] });
    await api.get(`/trips/${TRIP}/media?ids=${ids[0]}`);
    expect(wiki.calls.length).toBeGreaterThan(before);
  });

  it("only asks Openverse for a card that was looked up before Openverse was a source", async () => {
    await api.get(`/trips/${TRIP}/media?ids=${ids[1]}`);
    const key = async () => (await h.db.query<{ key: string }>("MATCH (m:MediaCache {id: $id}) RETURN m.key AS key", { id: ids[1] }))[0]!.key;
    const full = await key();
    expect(full.endsWith("|ov")).toBe(true);
    await h.db.query("MATCH (m:MediaCache {id: $id}) SET m.key = $key", { id: ids[1], key: full.slice(0, -3) });
    const before = wiki.calls.length;
    const res = await api.get<MediaResponse>(`/trips/${TRIP}/media?ids=${ids[1]}`);
    const asked = wiki.calls.slice(before);
    expect(asked.length).toBe(1);
    expect(asked[0]).toContain("api.openverse.org");
    expect(asked[0]).toContain("excluded_source=wikimedia");
    // What it had is kept, and it is marked as asked so the next request costs nothing.
    expect(res.body.items[ids[1]!]!.length).toBeGreaterThan(0);
    expect(await key()).toBe(full);
    await api.get(`/trips/${TRIP}/media?ids=${ids[1]}`);
    expect(wiki.calls.length).toBe(before + 1);
  });

  it("counts, for the Data page, how many looked-up ideas have something to show", async () => {
    await h.db.query("MERGE (m:MediaCache {id: 'cover-empty'}) SET m.items = '[]', m.key = 'k', m.ttlDays = 7, m.fetchedAt = '2026-12-01T00:00:00.000Z'");
    const res = await client(h.app).get<MediaCoverage>("/data/media");
    expect(res.status).toBe(200);
    expect(res.body.lookedUp).toBeGreaterThanOrEqual(3);
    expect(res.body.withMedia).toBeGreaterThanOrEqual(1);
    expect(res.body.withMedia).toBeLessThan(res.body.lookedUp);
    expect(res.body.withPhoto).toBeGreaterThanOrEqual(1);
    expect(res.body.withFlickr).toBe(0);
  });

  it("checks the request and the caller", async () => {
    expect((await api.get(`/trips/${TRIP}/media?ids=`)).status).toBe(400);
    expect((await api.get(`/trips/${TRIP}/media?ids=${Array.from({ length: 21 }, (_, i) => `a${i}`).join(",")}`)).status).toBe(400);
    const stranger = await signIn(h.app, "Media Stranger");
    expect((await stranger.api.get(`/trips/${TRIP}/media?ids=${ids[0]}`)).status).toBe(404);
    expect((await client(h.app).get(`/trips/${TRIP}/media?ids=${ids[0]}`)).status).toBe(401);
  });

  it("gives a route's cities a cover the first time the route is read, once", async () => {
    const tokyo = async () => (await api.get<RouteView>("/routes/route-main")).body.stops.find((s) => s.city.code === "TYO")!;
    expect((await tokyo()).city.cover ?? null).toBeNull();
    let cover = null;
    for (let i = 0; i < 50 && !cover; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const [row] = await h.db.query<{ cover: string | null }>("MATCH (c:City {code: 'TYO'}) RETURN c.cover AS cover");
      cover = row?.cover ?? null;
    }
    expect(cover).not.toBeNull();
    expect((await tokyo()).city.cover).toMatchObject({ file: "Tokyo montage.jpg", credit: { licence: "CC BY-SA 4.0" } });
    const before = wiki.calls.filter((c) => c.includes("wbsearchentities")).length;
    await api.get("/routes/route-main");
    await new Promise((r) => setTimeout(r, 200));
    expect(wiki.calls.filter((c) => c.includes("wbsearchentities")).length).toBe(before);
  });
});
