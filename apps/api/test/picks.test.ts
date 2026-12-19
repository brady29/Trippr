import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActivityPage, DataSourcesResponse, RouteView } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadPicks, pickActivityId, pickRows, PICKS_AI_LABEL, samePlace, type Pick } from "../src/services/ideas/picks";
import { loadKnownAreas } from "../src/services/setup/tools";
import { SEED_DIR, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";

const pick = (over: Partial<Pick> = {}): Pick => ({
  id: "pick-lis-belem-tower",
  title: "Belém Tower",
  nameLocal: "Torre de Belém",
  category: "historic_site",
  summary: "A 16th-century fortress on the Tagus, carved with ropes and armillary spheres.",
  durationMin: 60,
  bestTime: "morning",
  indoor: false,
  priceLevel: "$",
  goodFor: ["views"],
  costCad: 15,
  mapsQuery: "Torre de Belém, Lisbon",
  lat: 38.6916,
  lon: -9.216,
  ...over,
});

/** A seed folder holding only picks: Lisbon (two) and Tokyo (one new, one the seed already has as an activity). */
function picksFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "gadaboo-picks-"));
  mkdirSync(join(dir, "picks"));
  const write = (city: string, picks: Pick[]) => writeFileSync(join(dir, "picks", `${city}.json`), JSON.stringify({ city, writtenOn: "2026-12-19", picks }));
  write("LIS", [
    pick({ verified: { source: "overture", id: "ov-belem", name: "Torre de Belém", distanceM: 12, score: 0.97 } }),
    pick({
      id: "pick-lis-time-out-market",
      title: "Mercado da Ribeira",
      nameLocal: undefined,
      category: "market",
      summary: "The old riverside market hall, half produce stalls and half a food hall with Lisbon's well-known cooks.",
      durationMin: 75,
      bestTime: "afternoon",
      indoor: true,
      priceLevel: "$$",
      goodFor: ["rain"],
      costCad: undefined,
      mapsQuery: "Mercado da Ribeira, Lisbon",
      lat: 38.7069,
      lon: -9.1459,
    }),
  ]);
  write("TYO", [
    pick({ id: "pick-tyo-teamlab", title: "teamLab Planets TOKYO", nameLocal: undefined, category: "gallery", mapsQuery: "teamLab Planets TOKYO", lat: 35.649, lon: 139.789 }),
    pick({ id: "pick-tyo-sensoji", title: "Sensō-ji", nameLocal: "浅草寺", category: "temple_shrine", mapsQuery: "Senso-ji, Asakusa, Tokyo", lat: 35.7148, lon: 139.7967 }),
  ]);
  writeFileSync(join(dir, "picks", "BAD.json"), "{ not json");
  return dir;
}

describe("picks, without a graph", () => {
  it("reads each city's file once, skipping one that is broken", () => {
    const picks = loadPicks(picksFixture());
    expect(picks("LIS").map((p) => p.id)).toEqual(["pick-lis-belem-tower", "pick-lis-time-out-market"]);
    expect(picks("lis")).toHaveLength(2);
    expect(picks("BAD")).toEqual([]);
    expect(loadPicks(null)("LIS")).toEqual([]);
    expect(loadPicks("/nowhere")("LIS")).toEqual([]);
  });

  it("gives the planners the neighbourhoods written with the picks, for cities outside areas.json too", () => {
    const dir = picksFixture();
    writeFileSync(
      join(dir, "picks", "LIM.json"),
      JSON.stringify({ city: "LIM", writtenOn: "2026-12-19", picks: [], areas: [{ id: "area-lim-miraflores", name: "Miraflores", vibes: ["central", "food"], lat: -12.12, lon: -77.03 }] }),
    );
    expect(loadKnownAreas(dir)("LIM")).toEqual([expect.objectContaining({ city: "LIM", name: "Miraflores", vibes: ["central", "food"] })]);
    // The real seed: areas.json's and the picks' together, each name once.
    const tokyo = loadKnownAreas(SEED_DIR)("TYO").map((a) => a.name);
    expect(tokyo).toContain("Shibuya");
    expect(new Set(tokyo).size).toBe(tokyo.length);
  });

  it("knows a place the trip has under another name or id", () => {
    const p = pick();
    expect(samePlace(p, { title: "Torre de Belem", mapsQuery: null, lat: null, lon: null })).toBe(true);
    expect(samePlace(p, { title: "Tower", mapsQuery: "Torre de Belém, Lisbon", lat: null, lon: null })).toBe(true);
    expect(samePlace(p, { title: "Something", mapsQuery: null, lat: 38.6917, lon: -9.2161 })).toBe(true);
    expect(samePlace(p, { title: "Jerónimos Monastery", mapsQuery: null, lat: 38.6979, lon: -9.2068 })).toBe(false);
  });

  it("makes catalogue rows labelled as written by AI, citing Overture when the pin came from there", () => {
    const [row] = pickRows("trip-1", "LIS", [pick({ verified: { source: "overture", id: "ov-1" } })], "2026-12-19T00:00:00.000Z");
    expect(row).toMatchObject({
      id: pickActivityId("trip-1", "pick-lis-belem-tower"),
      tag: "culture",
      summaryAi: true,
      aiLabel: PICKS_AI_LABEL,
      durationMin: 60,
      bestTime: "morning",
      priceLevel: "$",
      goodFor: ["views"],
      rank: 1,
      nSources: 2,
    });
    expect(JSON.parse(row!.sources)).toEqual([
      { source: "picks", sourceId: "pick-lis-belem-tower", licence: "MIT" },
      { source: "overture", sourceId: "ov-1", licence: "CDLA-Permissive-2.0" },
    ]);
    expect(pickActivityId("trip-1", "x")).not.toBe(pickActivityId("trip-2", "x"));
  });

  it("loads every real picks file in seed/picks", () => {
    const picks = loadPicks(SEED_DIR);
    // Holds whether or not the folder has files yet: each pick that loads has a pin and a summary.
    for (const code of ["TYO", "LIS", "NYC"]) for (const p of picks(code)) expect(p.summary.length).toBeGreaterThan(20);
  });
});

describe("picks on a trip", () => {
  let h: Harness;
  let api: Awaited<ReturnType<typeof signIn>>["api"];

  beforeAll(async () => {
    h = await startHarness({ env: { PICKS: "on", SEED_DIR: picksFixture() } });
    const owner = await signIn(h.app, "Picks Owner");
    api = owner.api;
    await api.post(`/invites/${h.ownerInvite}/accept`);
  });
  afterAll(async () => h?.close());

  const deck = async (city: string) => (await api.get<ActivityPage>(`/trips/${TRIP}/activities/page?scope=catalogue&city=${city}`)).body.items;
  const waitFor = async (city: string, n: number) => {
    let items = await deck(city);
    for (let i = 0; i < 50 && items.length < n; i++) {
      await new Promise((r) => setTimeout(r, 100));
      items = await deck(city);
    }
    return items;
  };

  it("adds a city's picks the first time a route goes there, with their details", async () => {
    const route = (await api.get<RouteView>("/routes/route-main")).body;
    const added = await api.post<RouteView>("/routes/route-main/stops", { cityCode: "LIS", nights: 3, version: route.route.version });
    expect(added.status).toBe(201);
    const ideas = await waitFor("LIS", 2);
    expect(ideas.map((a) => a.title)).toEqual(["Belém Tower", "Mercado da Ribeira"]);
    const tower = ideas[0]!;
    expect(tower).toMatchObject({ catalogue: true, category: "historic_site", lat: 38.6916, costCad: 15, mapsQuery: "Torre de Belém, Lisbon" });
    expect(tower.enrichment).toMatchObject({ summaryAi: true, aiLabel: PICKS_AI_LABEL, durationMin: 60, bestTime: "morning", priceLevel: "$" });
    expect(tower.sources?.map((s) => s.source)).toEqual(["picks", "overture"]);
  });

  it("leaves out a pick the trip already has, and adds the rest once", async () => {
    const route = (await api.get<RouteView>("/routes/route-main")).body;
    expect((await api.post("/routes/route-main/stops", { cityCode: "TYO", nights: 2, version: route.route.version })).status).toBe(201);
    let tokyo = await deck("TYO");
    for (let i = 0; i < 50 && !tokyo.some((a) => a.title === "Sensō-ji"); i++) {
      await new Promise((r) => setTimeout(r, 100));
      tokyo = await deck("TYO");
    }
    const picked = tokyo.filter((a) => a.sources?.some((s) => s.source === "picks"));
    // teamLab Planets is a seed activity already (same Maps query): only Sensō-ji is new.
    expect(picked.map((a) => a.title)).toEqual(["Sensō-ji"]);
    await api.get("/routes/route-main");
    await new Promise((r) => setTimeout(r, 300));
    expect((await deck("TYO")).filter((a) => a.sources?.some((s) => s.source === "picks"))).toHaveLength(1);
  });

  it("lists the picks as a source on the Data page", async () => {
    const res = await api.get<DataSourcesResponse>("/data/sources");
    const source = res.body.sources.find((s) => s.id === "picks");
    expect(source).toMatchObject({ name: "Gadaboo picks", licence: "MIT" });
    expect(source!.activities).toBeGreaterThanOrEqual(3);
  });
});
