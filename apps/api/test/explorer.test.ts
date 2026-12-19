import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Area, BookingsResult, GraphJSON, Hotel, Hub, LegPrivate, RouteView } from "@gadaboo/contracts";
import { addDays } from "@gadaboo/rules";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateGraphExplorer } from "../src/db/explorer-migration";
import { createRepositories } from "../src/repositories";
import { buildGraph } from "../src/services/graph";
import { client, SEED_DIR, signIn, startHarness, type Harness } from "./harness";

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let demo: ReturnType<typeof client>;

const TRIP = "asia-2027";
const MAIN = "route-main";
const SHANGHAI = "route-with-shanghai";
const SECRET_REF = "PNR-ZX81QK";

const count = async (cypher: string) => Number(((await h.db.query<{ n: number }>(cypher))[0] ?? { n: 0 }).n);
const counts = async () => ({
  hubs: await count("MATCH (n:Hub) RETURN count(n) AS n"),
  areas: await count("MATCH (n:Area) RETURN count(n) AS n"),
  legs: await count("MATCH (n:Leg) RETURN count(n) AS n"),
  hubLinks: await count("MATCH (:Hub)-[l:LINK]->(:Hub) RETURN count(l) AS n"),
  serves: await count("MATCH (:Hub)-[s:SERVES]->(:City) RETURN count(s) AS n"),
});

const stopIn = (view: RouteView, city: string) => view.stops.find((s) => s.city.code === city)!;

beforeAll(async () => {
  h = await startHarness();
  owner = await signIn(h.app, "Trip Owner");
  editor = await signIn(h.app, "Editor Friend");
  viewer = await signIn(h.app, "Viewer Friend");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  const e = await owner.api.post(`/trips/${TRIP}/invites`, { role: "editor" });
  await editor.api.post(`/invites/${e.body.token}/accept`);
  const v = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
  await viewer.api.post(`/invites/${v.body.token}/accept`);
  demo = client(h.app, (await client(h.app).post("/auth/demo")).body.token);
});

afterAll(async () => {
  await h?.close();
});

describe("migration", () => {
  it("adds hubs, areas and one idea leg per stop where a hub exists", async () => {
    const seedFile = (f: string) => JSON.parse(readFileSync(join(SEED_DIR, f), "utf8"));
    expect(h.explorer).toMatchObject({ ran: true, hubs: seedFile("hubs.json").hubs.length, areas: seedFile("areas.json").areas.length });
    const main = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const sel = stopIn(main, "SEL");
    expect(sel.legs).toEqual([
      expect.objectContaining({ mode: "flight", status: "idea", from: expect.objectContaining({ id: "YYZ", kind: "airport" }), to: expect.objectContaining({ id: "ICN" }) }),
    ]);
    expect(stopIn(main, "PUS").legs[0]).toMatchObject({ mode: "hsr", from: { id: "stn-seoul" }, to: { id: "stn-busan" } });
    expect(stopIn(main, "SZX").legs[0]).toMatchObject({ mode: "train", from: { id: "stn-west-kowloon" }, to: { id: "stn-futian" } });
    // The slow boat into Luang Prabang has no hub, so no leg.
    const indochina = (await owner.api.get<RouteView>(`/routes/route-indochina`)).body;
    expect(stopIn(indochina, "LPQ").legs).toEqual([]);
    // Shanghai's hubs are Pudong airport and Hongqiao station, not the retired city nodes.
    const shanghai = (await owner.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    expect(stopIn(shanghai, "SHA").legs[0]).toMatchObject({ to: { id: "PVG" } });
    expect(stopIn(shanghai, "NKG").legs[0]).toMatchObject({ mode: "hsr", from: { id: "stn-shanghai-hongqiao" }, to: { id: "stn-nanjing-south" } });
  });

  it("retires the Pudong and Longyang Road city nodes and links the hubs instead", async () => {
    expect(await count("MATCH (c:City) WHERE c.code IN ['PVG', 'LYD'] RETURN count(c) AS n")).toBe(0);
    expect(await count("MATCH (:Hub {hubId: 'PVG'})-[l:LINK {mode: 'maglev'}]->(:Hub {hubId: 'stn-longyang-road'}) RETURN count(l) AS n")).toBe(1);
    // City-level rail links are copied to the default stations.
    expect(await count("MATCH (:Hub {hubId: 'stn-xian-north'})-[l:LINK {mode: 'hsr'}]->(:Hub {hubId: 'stn-chongqing-west'}) RETURN count(l) AS n")).toBe(1);
  });

  it("is idempotent: running it again, even forced, changes nothing", async () => {
    const before = await counts();
    expect(await migrateGraphExplorer(h.db, { seedDir: SEED_DIR })).toMatchObject({ ran: false });
    expect(await migrateGraphExplorer(h.db, { seedDir: SEED_DIR, force: true })).toMatchObject({ ran: true, legsCreated: 0 });
    expect(await counts()).toEqual(before);
  });
});

describe("hubs", () => {
  it("searches stations and airports by name, code and city", async () => {
    const ckg = (await viewer.api.get<Hub[]>("/hubs?city=CKG")).body;
    expect(ckg.map((x) => x.id).sort()).toEqual(["stn-chongqing-north", "stn-chongqing-west"]);
    const hkg = (await viewer.api.get<Hub[]>("/hubs?q=hkg&kind=airport")).body;
    expect(hkg[0]).toMatchObject({ id: "HKG", kind: "airport", cityCode: "HKG" });
    // Labuan Bajo's airport also serves Komodo.
    expect((await viewer.api.get<Hub[]>("/hubs?city=KOM")).body.map((x) => x.id)).toEqual(["LBJ"]);
  });
});

describe("legs", () => {
  let legId = "";

  it("adds a leg with a booking reference and returns the route", async () => {
    const view = (await editor.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    const bkk = stopIn(view, "BKK");
    const res = await editor.api.post<RouteView>(`/stops/${bkk.id}/legs`, {
      mode: "flight",
      from: { kind: "airport", id: "PEK" },
      to: { kind: "airport", id: "BKK" },
      operator: "Air China",
      number: "CA 999",
      departAt: `${bkk.arrive}T08:05+08:00`,
      priceCad: 240,
      status: "booked",
      bookingRef: SECRET_REF,
      seat: "12A",
      version: view.route.version,
    });
    expect(res.status).toBe(201);
    expect(res.body.route.version).toBe(view.route.version + 1);
    const legs = stopIn(res.body, "BKK").legs;
    const added = legs.find((l) => l.number === "CA 999")!;
    legId = added.id;
    expect(added).toMatchObject({ status: "booked", priceCad: 240, from: { id: "PEK" }, to: { id: "BKK" } });
    expect(JSON.stringify(res.body)).not.toContain(SECRET_REF);
    // Priced legs replace the stop's travel estimate in the budget.
    expect(res.body.budget.perPerson.travel - view.budget.perPerson.travel).toBe(240);
  });

  it("keeps booking references and seats away from viewers and the demo", async () => {
    const asViewer = await viewer.api.get(`/routes/${SHANGHAI}`);
    expect(asViewer.text).not.toContain(SECRET_REF);
    expect(asViewer.text).not.toContain("12A");
    expect((await viewer.api.get(`/legs/${legId}/private`)).status).toBe(403);
    expect((await demo.get(`/legs/${legId}/private`)).status).toBe(404); // the demo only opens its made-up sample trip
    const graph = await viewer.api.get(`/trips/${TRIP}/graph`);
    expect(graph.text).not.toContain(SECRET_REF);
    expect((await demo.get(`/trips/${TRIP}/graph`)).text).not.toContain(SECRET_REF);
    const priv = await editor.api.get<LegPrivate>(`/legs/${legId}/private`);
    expect(priv.body).toEqual({ id: legId, bookingRef: SECRET_REF, seat: "12A" });
  });

  it("edits a leg, re-points its hubs, and refuses a stale version", async () => {
    const view = (await editor.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    const res = await editor.api.patch<RouteView>(`/legs/${legId}`, {
      from: { kind: "airport", id: "PVG" },
      priceCad: 180,
      seat: null,
      version: view.route.version,
    });
    expect(res.status).toBe(200);
    const leg = stopIn(res.body, "BKK").legs.find((l) => l.id === legId)!;
    expect(leg).toMatchObject({ priceCad: 180, from: { id: "PVG" }, operator: "Air China" });
    expect((await editor.api.get<LegPrivate>(`/legs/${legId}/private`)).body.seat).toBeNull();
    const stale = await editor.api.patch(`/legs/${legId}`, { priceCad: 1, version: view.route.version });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("version_conflict");
    expect((await editor.api.patch(`/legs/${legId}`, { from: { kind: "station", id: "nowhere" }, version: res.body.route.version })).status).toBe(400);
  });

  it("warns when a ticket departs on the wrong day", async () => {
    const view = (await editor.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    const res = await editor.api.patch<RouteView>(`/legs/${legId}`, { departAt: "2027-01-01T08:00+07:00", version: view.route.version });
    expect(res.body.checks.checks.find((c) => c.kind === "leg-day")).toMatchObject({ level: "warn", legId });
  });

  it("deletes a leg with ?version= (editors only)", async () => {
    const view = (await editor.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    expect((await viewer.api.del(`/legs/${legId}?version=${view.route.version}`)).status).toBe(403);
    expect((await editor.api.del(`/legs/${legId}?version=${view.route.version - 1}`)).status).toBe(409);
    const res = await editor.api.del<RouteView>(`/legs/${legId}?version=${view.route.version}`);
    expect(res.status).toBe(200);
    expect(stopIn(res.body, "BKK").legs.map((l) => l.id)).not.toContain(legId);
  });
});

describe("areas and hotels", () => {
  let areaId = "";
  let hotelA = "";
  let hotelB = "";

  it("lists the suggested areas for a city and adds a new one", async () => {
    const hongKong = (await viewer.api.get<Area[]>(`/cities/HKG/areas?tripId=${TRIP}`)).body;
    // The two first suggested, and the neighbourhoods written with the picks (seed/picks/HKG.json).
    expect(hongKong.map((a) => a.name)).toEqual(expect.arrayContaining(["Sheung Wan", "Tsim Sha Tsui", "Central"]));
    expect((await viewer.api.post("/areas", { tripId: TRIP, cityCode: "HKG", name: "Central" })).status).toBe(403);
    const created = await editor.api.post<Area>("/areas", {
      tripId: TRIP,
      cityCode: "HKG",
      name: "Jordan",
      vibes: ["budget", "transit"],
      lat: 22.319,
      lon: 114.169,
    });
    expect(created.status).toBe(201);
    areaId = created.body.id;
    expect(created.body).toMatchObject({ name: "Jordan", vibes: ["budget", "transit"], hotelCount: 0, cityCode: "HKG" });
    const patched = await editor.api.patch<Area>(`/areas/${areaId}`, { note: "Near the markets", lat: null });
    expect(patched.body).toMatchObject({ note: "Near the markets", lat: null, lon: 114.169 });
    const voted = await viewer.api.put<Area>(`/areas/${areaId}/vote`, { value: 1 });
    expect(voted.body).toMatchObject({ votes: 1, myVote: 1 });
  });

  it("adds hotels to an area and lists them", async () => {
    const a = await editor.api.post<Hotel>("/hotels", {
      tripId: TRIP,
      areaId,
      name: "Mong Kok Capsule & Rooms",
      priceCadPerNight: 200,
      lat: 22.318,
      lon: 114.17,
    });
    expect(a.status).toBe(201);
    hotelA = a.body.id;
    expect(a.body).toMatchObject({ priceBasis: "room", sleeps: 2, areaName: "Jordan", cityCode: "HKG", stays: [] });
    const b = await editor.api.post<Hotel>("/hotels", { tripId: TRIP, areaId, name: "Hostel Mong Kok", priceCadPerNight: 45, priceBasis: "person" });
    hotelB = b.body.id;
    const list = (await viewer.api.get<Hotel[]>(`/trips/${TRIP}/hotels?city=HKG`)).body;
    expect(list.map((x) => x.id).sort()).toEqual([hotelA, hotelB].sort());
    expect((await viewer.api.put<Hotel>(`/hotels/${hotelA}/vote`, { value: -1 })).body).toMatchObject({ votes: -1, myVote: -1 });
    // An area with hotels cannot be deleted.
    expect((await editor.api.del(`/areas/${areaId}`)).status).toBe(400);
  });

  it("chooses one hotel per stop, and the budget uses its per-person price", async () => {
    let view = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const hkg = stopIn(view, "HKG");
    let res = await editor.api.put<RouteView>(`/stops/${hkg.id}/stays/${hotelA}`, { status: "chosen", version: view.route.version });
    expect(res.status).toBe(200);
    view = res.body;
    expect(stopIn(view, "HKG").stays).toEqual([
      expect.objectContaining({ status: "chosen", perPersonCadPerNight: 100, hotel: expect.objectContaining({ id: hotelA }) }),
    ]);
    expect(view.budget.perPerson.stay).toBe(300); // 3 nights × $100
    // Choosing the other hotel demotes the first to the shortlist.
    res = await editor.api.put<RouteView>(`/stops/${hkg.id}/stays/${hotelB}`, { status: "chosen", version: view.route.version });
    view = res.body;
    const stays = stopIn(view, "HKG").stays;
    expect(stays.find((s) => s.hotel.id === hotelB)!.status).toBe("chosen");
    expect(stays.find((s) => s.hotel.id === hotelA)!.status).toBe("shortlist");
    expect(view.budget.perPerson.stay).toBe(135); // 3 × $45 per person
    // A stale version is refused.
    expect((await editor.api.put(`/stops/${hkg.id}/stays/${hotelA}`, { status: "chosen", version: 0 })).status).toBe(409);
  });

  it("refuses a hotel from another city", async () => {
    const view = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const bjs = stopIn(view, "BJS");
    const res = await editor.api.put(`/stops/${bjs.id}/stays/${hotelA}`, { status: "shortlist", version: view.route.version });
    expect(res.status).toBe(400);
  });

  it("records booked dates and warns when the stop moves", async () => {
    let view = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const hkg = stopIn(view, "HKG");
    view = (await editor.api.put<RouteView>(`/stops/${hkg.id}/stays/${hotelB}`, { status: "booked", rooms: 3, version: view.route.version })).body;
    expect(view.checks.checks.some((c) => c.kind === "stay-dates")).toBe(false);
    view = (await editor.api.patch<RouteView>(`/stops/${hkg.id}`, { nights: 4, version: view.route.version })).body;
    expect(view.checks.checks.find((c) => c.kind === "stay-dates")).toMatchObject({ level: "warn", hotelId: hotelB });
    view = (await editor.api.patch<RouteView>(`/stops/${hkg.id}`, { nights: 3, version: view.route.version })).body;
    expect(view.checks.checks.some((c) => c.kind === "stay-dates")).toBe(false);
  });

  it("keeps the dates a booking was made for, given or already stored", async () => {
    let view = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const hkg = stopIn(view, "HKG");
    const booked = () => stopIn(view, "HKG").stays.find((s) => s.hotel.id === hotelB)!;
    expect([booked().arrive, booked().depart]).toEqual([hkg.arrive, hkg.depart]);

    const later = { arrive: addDays(hkg.arrive, 1), depart: addDays(hkg.depart, 1) };
    view = (await editor.api.put<RouteView>(`/stops/${hkg.id}/stays/${hotelB}`, { status: "booked", ...later, version: view.route.version })).body;
    expect([booked().arrive, booked().depart]).toEqual([later.arrive, later.depart]);
    expect(view.checks.checks.find((c) => c.kind === "stay-dates")).toMatchObject({ hotelId: hotelB });

    // Marking it booked again (say, to change the rooms) keeps those dates.
    view = (await editor.api.put<RouteView>(`/stops/${hkg.id}/stays/${hotelB}`, { status: "booked", rooms: 2, version: view.route.version })).body;
    expect(booked().arrive).toBe(later.arrive);

    const bad = await editor.api.put(`/stops/${hkg.id}/stays/${hotelB}`, { status: "booked", arrive: hkg.depart, depart: hkg.arrive, version: view.route.version });
    expect(bad.status).toBe(400);

    view = (await editor.api.put<RouteView>(`/stops/${hkg.id}/stays/${hotelB}`, { status: "booked", arrive: hkg.arrive, depart: hkg.depart, version: view.route.version })).body;
    expect(view.checks.checks.some((c) => c.kind === "stay-dates")).toBe(false);
  });

  it("keeps a booking's free-cancellation date on hotels and tickets", async () => {
    let view = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const hkg = stopIn(view, "HKG");
    view = (await editor.api.put<RouteView>(`/stops/${hkg.id}/stays/${hotelB}`, { status: "booked", freeCancelUntil: "2027-04-01", version: view.route.version })).body;
    expect(stopIn(view, "HKG").stays.find((s) => s.hotel.id === hotelB)).toMatchObject({ status: "booked", freeCancelUntil: "2027-04-01" });
    // Re-marking it booked without the field keeps it; null clears it.
    view = (await editor.api.put<RouteView>(`/stops/${hkg.id}/stays/${hotelB}`, { status: "booked", rooms: 2, version: view.route.version })).body;
    expect(stopIn(view, "HKG").stays.find((s) => s.hotel.id === hotelB)!.freeCancelUntil).toBe("2027-04-01");
    view = (await editor.api.put<RouteView>(`/stops/${hkg.id}/stays/${hotelB}`, { status: "booked", freeCancelUntil: null, version: view.route.version })).body;
    expect(stopIn(view, "HKG").stays.find((s) => s.hotel.id === hotelB)!.freeCancelUntil ?? null).toBeNull();

    const leg = stopIn(view, "HKG").legs[0]!;
    view = (await editor.api.patch<RouteView>(`/legs/${leg.id}`, { freeCancelUntil: "2027-03-20", version: view.route.version })).body;
    expect(stopIn(view, "HKG").legs[0]!.freeCancelUntil).toBe("2027-03-20");
    view = (await editor.api.patch<RouteView>(`/legs/${leg.id}`, { freeCancelUntil: null, version: view.route.version })).body;
    expect(stopIn(view, "HKG").legs[0]!.freeCancelUntil ?? null).toBeNull();
  });

  it("sets several stops' nights in one versioned write", async () => {
    let view = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const [a, b] = view.stops;
    const version = view.route.version;
    const trade = [
      { stopId: a!.id, nights: a!.nights + 1 },
      { stopId: b!.id, nights: b!.nights - 1 },
    ];
    view = (await editor.api.put<RouteView>(`/routes/${MAIN}/nights`, { nights: trade, version })).body;
    expect(view.route.version).toBe(version + 1);
    expect(view.stops.slice(0, 2).map((s) => s.nights)).toEqual([a!.nights + 1, b!.nights - 1]);
    expect(view.stops[2]!.arrive).toBe(b!.depart);
    expect((await editor.api.put(`/routes/${MAIN}/nights`, { nights: trade, version })).status).toBe(409);
    expect((await editor.api.put(`/routes/${MAIN}/nights`, { nights: [{ stopId: "nope", nights: 1 }], version: view.route.version })).status).toBe(400);
    view = (
      await editor.api.put<RouteView>(`/routes/${MAIN}/nights`, {
        nights: [
          { stopId: a!.id, nights: a!.nights },
          { stopId: b!.id, nights: b!.nights },
        ],
        version: view.route.version,
      })
    ).body;
    expect(view.stops.slice(0, 2).map((s) => s.nights)).toEqual([a!.nights, b!.nights]);
  });

  it("copies legs and stays when a route is duplicated", async () => {
    const source = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const copy = (await editor.api.post<RouteView>(`/trips/${TRIP}/routes`, { fromRouteId: MAIN, name: "Main with hotels" })).body;
    expect(copy.stops.map((s) => s.legs.length)).toEqual(source.stops.map((s) => s.legs.length));
    expect(copy.stops[0]!.legs[0]!.id).not.toBe(source.stops[0]!.legs[0]!.id);
    expect(stopIn(copy, "HKG").stays.map((s) => [s.hotel.id, s.status])).toEqual(stopIn(source, "HKG").stays.map((s) => [s.hotel.id, s.status]));
    expect(copy.budget.perPerson.stay).toBe(source.budget.perPerson.stay);
  });

  it("removes a stay with ?version=", async () => {
    const view = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const hkg = stopIn(view, "HKG");
    const res = await editor.api.del<RouteView>(`/stops/${hkg.id}/stays/${hotelA}?version=${view.route.version}`);
    expect(res.status).toBe(200);
    expect(stopIn(res.body, "HKG").stays.map((s) => s.hotel.id)).not.toContain(hotelA);
    expect((await editor.api.del(`/stops/${hkg.id}/stays/${hotelA}?version=${res.body.route.version}`)).status).toBe(404);
  });
});

describe("graph export", () => {
  it("exports the whole trip as GraphJSON", async () => {
    const res = await viewer.api.get<GraphJSON>(`/trips/${TRIP}/graph`);
    expect(res.status).toBe(200);
    expect(res.headers["etag"]).toBeTruthy();
    const g = res.body;
    expect(g.meta).toMatchObject({ tripId: TRIP, scope: "trip", truncated: false, tripStart: "2027-09-13" });
    expect(g.meta.routes.length).toBeGreaterThanOrEqual(2);
    const types = new Set(g.nodes.map((n) => n.type));
    for (const t of ["trip", "route", "stop", "city", "country", "activity", "area", "hotel", "station", "airport", "leg"]) {
      expect(types.has(t as never)).toBe(true);
    }
    for (const [type, count] of Object.entries(g.meta.counts)) {
      expect(g.nodes.filter((n) => n.type === type).length).toBe(count);
    }
    // Every edge joins two nodes that are in the export.
    const ids = new Set(g.nodes.map((n) => n.id));
    expect(g.edges.every((e) => ids.has(e.source) && ids.has(e.target))).toBe(true);
    // Prefixed ids, coordinates on placeable nodes, colour tags on activities.
    expect(ids.has("city:SZX")).toBe(true);
    expect(ids.has("apt:ICN")).toBe(true);
    expect(ids.has("stn:stn-busan")).toBe(true);
    expect(ids.has("act:act-huaqiangbei")).toBe(true);
    for (const n of g.nodes.filter((n) => ["city", "stop", "station", "airport"].includes(n.type))) {
      expect(typeof n.lat).toBe("number");
      expect(typeof n.lon).toBe("number");
    }
    const huaqiangbei = g.nodes.find((n) => n.id === "act:act-huaqiangbei")!;
    expect(huaqiangbei.style).toMatchObject({ tag: "tech", planned: true });
    expect(huaqiangbei.style.routes).toContain(MAIN);
    expect(g.nodes.find((n) => n.id === "act:act-happy-valley")!.style).toMatchObject({ tag: "sport", fixedDate: true });
    // NEXT edges follow each route's stop order.
    expect(g.edges.filter((e) => e.type === "NEXT").length).toBe(
      g.nodes.filter((n) => n.type === "stop").length - g.nodes.filter((n) => n.type === "route").length,
    );
  });

  it("answers an unchanged graph with 304", async () => {
    const first = await viewer.api.get(`/trips/${TRIP}/graph?scope=route&routeId=${MAIN}`);
    const etag = String(first.headers["etag"]);
    const res = await h.app.inject({
      method: "GET",
      url: `/trips/${TRIP}/graph?scope=route&routeId=${MAIN}`,
      headers: { authorization: `Bearer ${viewer.token}`, "if-none-match": etag },
    });
    expect(res.statusCode).toBe(304);
    expect(res.body).toBe("");
  });

  it("scopes to one route and to one city", async () => {
    const route = (await viewer.api.get<GraphJSON>(`/trips/${TRIP}/graph?scope=route&routeId=${MAIN}`)).body;
    expect(route.nodes.filter((n) => n.type === "stop").length).toBe(11);
    expect(route.nodes.some((n) => n.type === "trip")).toBe(false);
    // Bund is in Shanghai, which Main skips.
    expect(route.nodes.some((n) => n.id === "act:act-bund")).toBe(false);

    const city = (await viewer.api.get<GraphJSON>(`/trips/${TRIP}/graph?scope=city&city=SZX`)).body;
    expect(city.nodes.filter((n) => n.type === "city").map((n) => n.id)).toEqual(["city:SZX"]);
    // Every station serving the city, plus the far end of legs into it (Hong Kong West Kowloon).
    expect(city.nodes.filter((n) => n.type === "station").map((n) => n.id)).toEqual(
      expect.arrayContaining(["stn:stn-shenzhen-north", "stn:stn-futian", "stn:stn-west-kowloon"]),
    );
    expect(city.nodes.filter((n) => n.type === "activity").every((n) => n.cityCode === "SZX")).toBe(true);
    expect((await viewer.api.get(`/trips/${TRIP}/graph?scope=city`)).status).toBe(400);
  });

  it("filters node types", async () => {
    const g = (await viewer.api.get<GraphJSON>(`/trips/${TRIP}/graph?types=city,activity`)).body;
    expect(new Set(g.nodes.map((n) => n.type))).toEqual(new Set(["city", "activity"]));
  });

  it("truncates by priority over the limits, keeping the route skeleton", async () => {
    const repos = createRepositories(h.db);
    const full = (await buildGraph(repos, { tripId: TRIP, userId: viewer.id, scope: "trip" }))!;
    // Room for the route skeleton (trip, routes, stops) plus a little more, well under the full graph.
    const skeleton = full.nodes.filter((n) => ["trip", "route", "stop"].includes(n.type)).length;
    const limits = { nodes: skeleton + 15, edges: Math.floor(full.edges.length / 2) };
    expect(full.nodes.length).toBeGreaterThan(limits.nodes);
    const g = (await buildGraph(repos, { tripId: TRIP, userId: viewer.id, scope: "trip" }, limits))!;
    expect(g.meta.truncated).toBe(true);
    expect(g.nodes.length).toBeLessThanOrEqual(limits.nodes);
    expect(g.edges.length).toBeLessThanOrEqual(limits.edges);
    expect(g.nodes.filter((n) => n.type === "stop").length).toBe(full.nodes.filter((n) => n.type === "stop").length);
  });

  it("expands one node's neighbourhood", async () => {
    const res = await viewer.api.get<GraphJSON>(`/trips/${TRIP}/graph/nodes/city:SZX/neighbours?limit=100`);
    expect(res.status).toBe(200);
    expect(res.body.nodes.map((n) => n.id)).toContain("act:act-huaqiangbei");
    expect(res.body.edges.every((e) => e.source === "city:SZX" || e.target === "city:SZX")).toBe(true);
    expect((await viewer.api.get(`/trips/${TRIP}/graph/nodes/city:NOPE/neighbours`)).status).toBe(404);
  });

  it("hides the graph from non-members", async () => {
    const stranger = await signIn(h.app, "Stranger");
    expect((await stranger.api.get(`/trips/${TRIP}/graph`)).status).toBe(404);
  });
});

describe("the ticket home", () => {
  it("hangs off the route, fixes the home date, shows in Bookings, copies and goes with the route", async () => {
    const legsBefore = await count("MATCH (n:Leg) RETURN count(n) AS n");
    let view = (await editor.api.post<RouteView>(`/trips/${TRIP}/routes`, { fromRouteId: SHANGHAI, name: "Going home" })).body;
    const routeId = view.route.id;
    const last = view.stops.at(-1)!;
    expect(view.homeLegs).toEqual([]);

    let bookings = (await editor.api.get<BookingsResult>(`/trips/${TRIP}/bookings?routeId=${routeId}`)).body;
    expect(bookings.homeToBook).toMatchObject({ date: view.checks.returnDate, fromCity: { code: last.city.code } });

    const add = await editor.api.post<RouteView>(`/routes/${routeId}/home-legs`, {
      mode: "flight",
      from: { kind: "airport", id: "HKG" },
      to: { kind: "airport", id: "YYZ" },
      number: "CX 826",
      departAt: `${view.checks.returnDate}T10:05+08:00`,
      status: "booked",
      bookingRef: "HOME-1",
      version: view.route.version,
    });
    expect(add.status).toBe(201);
    view = add.body;
    const leg = view.homeLegs[0]!;
    expect(leg).toMatchObject({ mode: "flight", status: "booked", number: "CX 826", from: { id: "HKG" }, to: { id: "YYZ" } });
    expect(leg).not.toHaveProperty("bookingRef");
    expect(view.checks.checks.some((c) => c.kind === "home-day")).toBe(false);
    expect((await editor.api.get<LegPrivate>(`/legs/${leg.id}/private`)).body.bookingRef).toBe("HOME-1");

    // One more night at the last stop: the ticket home no longer leaves on the home date.
    view = (await editor.api.put<RouteView>(`/routes/${routeId}/nights`, { nights: [{ stopId: last.id, nights: last.nights + 1 }], version: view.route.version })).body;
    expect(view.checks.checks.find((c) => c.kind === "home-day")).toMatchObject({ level: "warn", legId: leg.id });
    view = (await editor.api.patch<RouteView>(`/legs/${leg.id}`, { departAt: `${view.checks.returnDate}T10:05+08:00`, version: view.route.version })).body;
    expect(view.checks.checks.some((c) => c.kind === "home-day")).toBe(false);

    bookings = (await editor.api.get<BookingsResult>(`/trips/${TRIP}/bookings?routeId=${routeId}`)).body;
    expect(bookings.homeToBook).toBeNull();
    expect(bookings.booked.find((b) => b.id === leg.id)).toMatchObject({ kind: "leg", stopId: "home", bookingRef: "HOME-1" });

    const copy = (await editor.api.post<RouteView>(`/trips/${TRIP}/routes`, { fromRouteId: routeId, name: "Going home copy" })).body;
    expect(copy.homeLegs).toHaveLength(1);
    expect(copy.homeLegs[0]!.id).not.toBe(leg.id);

    view = (await editor.api.del<RouteView>(`/legs/${leg.id}?version=${view.route.version}`)).body;
    expect(view.homeLegs).toEqual([]);
    expect((await viewer.api.post(`/routes/${routeId}/home-legs`, { mode: "flight", from: { kind: "airport", id: "HKG" }, to: { kind: "airport", id: "YYZ" }, version: view.route.version })).status).toBe(403);

    for (const id of [routeId, copy.route.id]) expect((await owner.api.del(`/routes/${id}`)).status).toBe(204);
    expect(await count("MATCH (n:Leg) RETURN count(n) AS n")).toBe(legsBefore);
  });
});
