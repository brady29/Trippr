import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ActivityPage, City, Hub, LibraryActivity, RouteView, TownResult } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadWorld } from "../src/db/world";
import { CATEGORY_TAG, WIKIDATA_CLASSES } from "../src/services/ideas/classes";
import { liveIdeaId, sightRows } from "../src/services/ideas/service";
import { parseSights, pickSights, radiusFor, sightsQuery, type Sight } from "../src/services/ideas/wikidata";
import type { Geocoder } from "../src/services/places/geocoder";
import { SEED_DIR, signIn, startHarness, type Harness } from "./harness";

const ROOT = resolve(import.meta.dirname, "../../..");
const TRIP = "asia-2027";

/** Answers like the Wikidata query service: three sights in Lima, one of them listed under two classes. */
function fakeWikidata() {
  const calls: string[] = [];
  const row = (qid: string, label: string, cls: string, links: number, extra: Record<string, string> = {}) => ({
    item: { value: `http://www.wikidata.org/entity/${qid}` },
    itemLabel: { value: label },
    itemDescription: { value: `${label.toLowerCase()} in Lima, Peru` },
    class: { value: `http://www.wikidata.org/entity/${cls}` },
    coord: { value: "Point(-77.0282 -12.0464)" },
    links: { value: String(links) },
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, { value: v }])),
  });
  const fetchImpl = (async (input: string | URL) => {
    calls.push(String(input));
    const lima = decodeURIComponent(String(input)).includes("Point(-77.");
    // Lima gets its real sights; any other city a place of its own, so each city's ideas are told apart.
    const bindings = lima
      ? [
          row("Q1", "Plaza Mayor", "Q570116", 40),
          row("Q2", "Museo Larco", "Q33506", 30, { website: "https://museolarco.org" }),
          row("Q2", "Museo Larco", "Q570116", 30),
          row("Q3", "Parque del Amor", "Q22698", 12, { article: "https://en.wikipedia.org/wiki/Parque_del_Amor" }),
          row("Q4", "Q4", "Q22698", 9),
        ]
      : [row(`Q9${calls.length}`, `Old Town ${calls.length}`, "Q570116", 20)];
    const body = { results: { bindings } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/sparql-results+json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe("the world data files", () => {
  const read = (f: string) => JSON.parse(readFileSync(resolve(SEED_DIR, "world", f), "utf8"));
  const seedCities: { code: string }[] = JSON.parse(readFileSync(resolve(SEED_DIR, "cities.json"), "utf8"));
  const seedCountries: { iso: string }[] = JSON.parse(readFileSync(resolve(SEED_DIR, "countries.json"), "utf8"));

  it("has unique three-letter codes that don't clash with the trip's cities", () => {
    const cities: { code: string; country: string; lat: number; lon: number }[] = read("cities.json").cities;
    expect(cities.length).toBeGreaterThan(5000);
    const codes = new Set(cities.map((c) => c.code));
    expect(codes.size).toBe(cities.length);
    expect(cities.every((c) => /^[A-Z]{3}$/.test(c.code))).toBe(true);
    expect(seedCities.some((s) => codes.has(s.code))).toBe(false);
    const isos = new Set([...read("countries.json").countries.map((c: { iso: string }) => c.iso), ...seedCountries.map((c) => c.iso)]);
    expect(cities.every((c) => isos.has(c.country) && Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180)).toBe(true);
  });

  it("finds the big cities under the codes people know, in the world list or promoted to full cities", () => {
    const all: { name: string; country: string; code: string }[] = [...read("cities.json").cities, ...(seedCities as { name: string; country: string; code: string }[])];
    const byName = new Map(all.map((c) => [`${c.country}:${c.name}`, c.code]));
    expect(byName.get("GB:London")).toBe("LON");
    expect(byName.get("FR:Paris")).toBe("PAR");
    expect(byName.get("US:New York City")).toBe("NYC");
    expect(byName.get("CA:Toronto")).toBe("YTO");
    expect(byName.get("PE:Cusco")).toBe("CUZ");
  });

  it("keeps each promoted city out of the world list and its population for search", () => {
    const world = read("cities.json");
    const worldCountries = new Set(read("countries.json").countries.map((c: { iso: string }) => c.iso));
    for (const code of ["PAR", "LON", "ROM", "BCN", "NYC", "YTO", "MEX", "CUN"]) {
      expect(seedCities.some((s) => s.code === code), code).toBe(true);
      expect(world.seedPopulation[code], code).toBeGreaterThan(10_000);
    }
    expect(seedCountries.some((k) => worldCountries.has(k.iso))).toBe(false);
  });

  it("serves every airport to a city that exists", () => {
    const codes = new Set([...read("cities.json").cities.map((c: { code: string }) => c.code), ...seedCities.map((c) => c.code)]);
    const airports: { code: string; cityCode: string }[] = read("airports.json").airports;
    expect(airports.length).toBeGreaterThan(1000);
    expect(airports.every((a) => codes.has(a.cityCode))).toBe(true);
  });

  it("keeps the API's copy of the Wikidata classes in step with the pipeline's", () => {
    const csv = readFileSync(resolve(ROOT, "pipelines/config/category_map_wikidata.csv"), "utf8")
      .split("\n")
      .filter((l) => l && !l.startsWith("#") && !l.startsWith("source_category"))
      .map((l) => l.split(","))
      .filter(([, cat]) => cat !== "exclude")
      .map(([qid, cat]) => [qid, cat]);
    expect(WIKIDATA_CLASSES).toEqual(csv);
    expect(WIKIDATA_CLASSES.every(([, cat]) => CATEGORY_TAG[cat])).toBe(true);
  });
});

describe("reading sights from Wikidata", () => {
  it("builds a query around the point for the listed classes", () => {
    const q = sightsQuery(-12.05, -77.04, 20, 4, null);
    expect(q).toContain('"Point(-77.04000 -12.05000)"');
    expect(q).toContain('wikibase:radius "20"');
    expect(q).toContain("wd:Q33506");
    expect(q).toContain("FILTER(?links >= 4)");
    expect(radiusFor(9_000_000)).toBe(30);
    expect(radiusFor(null)).toBe(8);
  });

  it("keeps one row per place, under its most specific class, and drops unlabelled ones", async () => {
    const res = await fakeWikidata().fetchImpl("https://query.wikidata.org/sparql?query=Point(-77.03 -12.05)");
    const sights = parseSights(await res.json());
    expect(sights.map((s) => s.qid)).toEqual(["Q1", "Q2", "Q3"]);
    expect(sights[1]).toMatchObject({ category: "museum", tag: "culture", website: "https://museolarco.org", description: "Museo larco in Lima, Peru" });
    expect(sights[0]).toMatchObject({ lat: -12.0464, lon: -77.0282 });
  });

  it("keeps a mix: no more than a few of one kind", () => {
    const churches: Sight[] = Array.from({ length: 10 }, (_, i) => ({ qid: `Q${i}`, title: `Church ${i}`, description: null, category: "place_of_worship", tag: "culture", lat: 0, lon: 0, sitelinks: 100 - i, website: null, article: null }));
    const park: Sight = { ...churches[0]!, qid: "Q99", title: "Park", category: "park_garden", tag: "nature", sitelinks: 1 };
    const picked = pickSights([...churches, park], 30, 4);
    expect(picked.filter((s) => s.category === "place_of_worship")).toHaveLength(4);
    expect(picked.at(-1)?.title).toBe("Park");
  });

  it("turns sights into ranked catalogue rows that belong to one trip", () => {
    const city = { code: "LIM", name: "Lima", lat: -12.04, lon: -77.03, population: 7_000_000, countryIso: "PE", ideas: 0 };
    const sights = parseSights({ results: { bindings: [] } });
    expect(sightRows("t1", city, sights, "2026-11-30T00:00:00Z")).toEqual([]);
    expect(liveIdeaId("t1", "Q1")).not.toBe(liveIdeaId("t2", "Q1"));
    expect(liveIdeaId("t1", "Q1")).toMatch(/^cat-wd-Q1-/);
  });
});

/** A geocoder that knows two towns: Hallstatt (new to Gadaboo) and a second Lima (already a city). */
const fakeTowns: Geocoder = {
  name: "fake",
  search: async () => null,
  towns: async (text) =>
    text.toLowerCase().startsWith("hallst")
      ? [{ name: "Hallstatt", lat: 47.5622, lon: 13.6493, countryIso: "AT", region: "Upper Austria", population: 750, osmId: "node/1" }]
      : text.toLowerCase() === "lima"
        ? [{ name: "Lima", lat: -12.0464, lon: -77.0428, countryIso: "PE", region: "Lima", population: null, osmId: "relation/2" }]
        : [],
};

describe("a trip going anywhere", () => {
  let h: Harness;
  let api: Awaited<ReturnType<typeof signIn>>["api"];
  const wiki = fakeWikidata();

  beforeAll(async () => {
    h = await startHarness({ env: { IDEAS: "on" }, ideasFetch: wiki.fetchImpl, world: true, geocoder: fakeTowns });
    const owner = await signIn(h.app, "World Owner");
    api = owner.api;
    await api.post(`/invites/${h.ownerInvite}/accept`);
  });
  afterAll(async () => h?.close());

  it("loads the world once, and skips it when the same files are already in", async () => {
    expect(h.seed.world).toMatchObject({ loaded: true });
    expect(h.seed.world!.cities).toBeGreaterThan(5000);
    const again = await loadWorld(h.db, { seedDir: SEED_DIR });
    expect(again.loaded).toBe(false);
  });

  it("finds cities anywhere, biggest and closest match first, without accents", async () => {
    const find = async (q: string) => (await api.get<City[]>(`/cities?q=${encodeURIComponent(q)}`)).body;
    expect((await find("sao paulo"))[0]).toMatchObject({ code: "SAO", countryIso: "BR" });
    expect((await find("zurich"))[0]?.name).toBe("Zürich");
    expect((await find("kyo"))[0]?.code).toBe("UKY");
    expect((await find("lon"))[0]?.code).toBe("LON");
    expect((await find("Peru")).map((c) => c.code)).toContain("LIM");
  });

  it("looks up a town too small for the list, and adds it once", async () => {
    const found = await api.get<TownResult[]>("/cities/towns?q=hallstatt");
    expect(found.body).toEqual([expect.objectContaining({ name: "Hallstatt", countryName: "Austria", region: "Upper Austria", cityCode: null })]);
    expect((await api.get<TownResult[]>("/cities/towns?q=lima")).body[0]?.cityCode).toBe("LIM");

    const created = await api.post<City>("/cities", { name: "Hallstatt", lat: 47.5622, lon: 13.6493, countryIso: "AT", population: 750, osmId: "node/1" });
    expect(created.status).toBe(201);
    // HAL is taken by a city in the world list, so it gets the next free code made from its name.
    expect(created.body).toMatchObject({ name: "Hallstatt", countryIso: "AT" });
    const code = created.body.code;
    expect(code).toMatch(/^H[A-Z]{2}$/);
    expect(code).not.toBe("HAL");
    // Asking again returns the same city; so does a town a few hundred metres away.
    expect((await api.post<City>("/cities", { name: "Hallstatt", lat: 47.562, lon: 13.649, countryIso: "AT" })).body.code).toBe(code);
    expect((await api.get<City[]>("/cities?q=hallstatt")).body[0]?.code).toBe(code);
    expect((await api.post("/cities", { name: "Nowhere", lat: 0, lon: 0, countryIso: "ZZ" })).status).toBe(400);
  });

  it("lists a city's airports for the leg form", async () => {
    const res = await api.get<Hub[]>(`/hubs?city=LIM&kind=airport`);
    expect(res.status).toBe(200);
    expect(res.body.map((a) => a.code)).toContain("LIM");
  });

  it("adds ideas the first time a route goes to a city with hardly any", async () => {
    // Opening the route looks up its thin cities; let that settle first, then count from there.
    const route = (await api.get<RouteView>("/routes/route-main")).body;
    await new Promise((r) => setTimeout(r, 300));
    const before = wiki.calls.length;
    const added = await api.post<RouteView>("/routes/route-main/stops", { cityCode: "LIM", nights: 3, version: route.route.version });
    expect(added.status).toBe(201);

    // The swipe deck's view of the library (catalogue places included).
    const deck = async () => (await api.get<ActivityPage>(`/trips/${TRIP}/activities/page?scope=catalogue&city=LIM`)).body.items;
    let ideas: LibraryActivity[] = [];
    for (let i = 0; i < 40 && ideas.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      ideas = await deck();
    }
    expect(ideas.map((a) => a.title)).toEqual(["Plaza Mayor", "Museo Larco", "Parque del Amor"]);
    expect(wiki.calls.length).toBe(before + 1);
    expect(decodeURIComponent(wiki.calls.at(-1)!)).toContain("Point(-77.");
    const museum = ideas.find((a) => a.title === "Museo Larco")!;
    expect(museum).toMatchObject({ catalogue: true, category: "museum", website: "https://museolarco.org", lat: -12.0464 });
    expect(museum.sources).toEqual([{ source: "wikidata", sourceId: "Q2", licence: "CC0-1.0" }]);
    expect(museum.enrichment?.summary).toBe("Museo larco in Lima, Peru");
    expect(museum.enrichment?.summaryAi).toBe(false);

    // Once per trip and city: opening the route again doesn't ask again.
    const after = wiki.calls.length;
    await api.get("/routes/route-main");
    await new Promise((r) => setTimeout(r, 200));
    expect(wiki.calls.length).toBe(after);
  });

  it("leaves cities that already have ideas alone", () => {
    // Tokyo has five ideas in the seed: never looked up.
    expect(wiki.calls.some((u) => decodeURIComponent(u).includes("Point(139.7"))).toBe(false);
  });
});
