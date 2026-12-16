import type { City, RouteView } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signIn, startHarness, type Harness } from "./harness";

/** Feature 14: a trip to Paris, London, Rome and Barcelona, with the Schengen check and the coverage label. */
describe("a trip through Europe", () => {
  let h: Harness;
  let api: Awaited<ReturnType<typeof signIn>>["api"];
  let routeId: string;
  let view: RouteView;

  const add = async (cityCode: string, nights: number) => {
    const res = await api.post<RouteView>(`/routes/${routeId}/stops`, { cityCode, nights, version: view.route.version });
    expect(res.status, res.text).toBe(201);
    view = res.body;
  };

  beforeAll(async () => {
    h = await startHarness();
    api = (await signIn(h.app, "Europe Owner")).api;
    const made = await api.post<{ id: string; routeId: string }>("/trips", { name: "Europe", startDate: "2027-05-10" });
    routeId = made.body.routeId;
    view = (await api.get<RouteView>(`/routes/${routeId}`)).body;
    await add("PAR", 4);
    await add("LON", 3);
    await add("ROM", 4);
    await add("BCN", 3);
  });
  afterAll(async () => h?.close());

  it("counts Schengen days across France, Italy and Spain, and the UK's on their own", () => {
    const area = view.checks.visa.find((v) => v.countryIso === "SCHENGEN")!;
    expect(area).toMatchObject({ countryName: "Schengen area", zone: "schengen", limitDays: 90, windowDays: 180, kind: "visa-free", passport: "CA" });
    expect(area.members).toEqual(["FR", "IT", "ES"]);
    // Paris, then London, then Rome and Barcelona in a row: two entries, the second counting the first's days too.
    expect(area.entries.map((e) => [e.cities, e.days, e.usedDays])).toEqual([
      [["Paris"], 5, 5],
      [["Rome", "Barcelona"], 8, 13],
    ]);
    expect(view.checks.visa.find((v) => v.countryIso === "GB")).toMatchObject({ kind: "eta", limitDays: 180 });
    expect(view.checks.checks.find((c) => c.id === "visa-days-SCHENGEN-2")).toMatchObject({ level: "ok", title: "Schengen area entry 2: 13 of 90 days in 180" });
  });

  it("flags a stay over 90 days in the area, though no one country is over", async () => {
    const rome = view.stops.find((s) => s.city.code === "ROM")!;
    // Rome 85 nights: 89 days on the second entry alone, under 90, but 94 with Paris's 5.
    const res = await api.put<RouteView>(`/routes/${routeId}/nights`, { nights: [{ stopId: rome.id, nights: 85 }], version: view.route.version });
    expect(res.status, res.text).toBe(200);
    view = res.body;
    expect(view.checks.checks.find((c) => c.id === "visa-days-SCHENGEN-2")).toMatchObject({ level: "error", title: "Schengen area entry 2: 94 of 90 days in 180" });
    expect(view.checks.checks.find((c) => c.id === "visa-days-SCHENGEN-1")).toMatchObject({ level: "ok" });
  });

  it("labels a city Full guide once the pipeline has curated places there, and Basic before", async () => {
    expect(view.stops.map((s) => s.city.guide)).toEqual(["basic", "basic", "basic", "basic"]);
    await h.db.query(
      "MATCH (c:City {code: 'PAR'}), (t:Trip {id: 'asia-2027'}) CREATE (a:Activity {id: 'cat-test-louvre', title: 'Louvre', catalogue: true, listed: true})-[:IN]->(c), (a)-[:FOR]->(t)",
    );
    // A place looked up live on Wikidata doesn't make a full guide.
    await h.db.query(
      "MATCH (c:City {code: 'LON'}), (t:Trip {id: 'asia-2027'}) CREATE (a:Activity {id: 'cat-wd-test', title: 'Tower', catalogue: true, listed: true, liveSource: 'wikidata'})-[:IN]->(c), (a)-[:FOR]->(t)",
    );
    const again = (await api.get<RouteView>(`/routes/${routeId}`)).body;
    expect(again.stops.map((s) => [s.city.code, s.city.guide])).toEqual([
      ["PAR", "full"],
      ["LON", "basic"],
      ["ROM", "basic"],
      ["BCN", "basic"],
    ]);
    const found = (await api.get<City[]>("/cities?q=paris")).body;
    expect(found[0]).toMatchObject({ code: "PAR", countryName: "France", guide: "full" });
    expect((await api.get<City[]>("/cities?q=london")).body[0]).toMatchObject({ code: "LON", guide: "basic" });
  });
});
