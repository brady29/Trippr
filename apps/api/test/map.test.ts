import type { AddSavedResult, ExploreResponse, GraphJSON, LibraryActivity, RouteView, SavedResponse } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fillCityCoords } from "../src/db/city-coords";
import { mapGaps } from "../src/db/map-gaps";
import { client, signIn, startHarness, SEED_DIR, type Harness } from "./harness";

/**
 * The Map tab's Explore layer, Saved places and the coordinates fallback for cities (feature 9).
 */

const TRIP = "asia-2027";
const MAIN = "route-main";
/** The made-up trip's main route skips Japan; its Japan rail sample route starts in Tokyo, where the catalogue places below are. */
const TOKYO_ROUTE = "route-japan-rail";
// Tokyo station; the catalogue places below sit around it.
const TYO = { lat: 35.6812, lon: 139.7671 };

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let stranger: Awaited<ReturnType<typeof signIn>>;
let otherTrip: string;

/** A catalogue place of the trip, as the load job would write it. */
async function catalogue(id: string, title: string, lat: number, lon: number, tag: string, rank: number, extra: Record<string, unknown> = {}) {
  await h.db.query(
    `MATCH (t:Trip {id: $trip}), (c:City {code: 'TYO'})
     CREATE (a:Activity {id: $id, title: $title, catalogue: true, listed: true, lat: $lat, lon: $lon, placeStatus: 'placed', rank: $rank})
     SET a += $extra
     CREATE (a)-[:IN]->(c)
     CREATE (a)-[:FOR]->(t)
     MERGE (tg:Tag {name: $tag})
     MERGE (a)-[:TAGGED]->(tg)`,
    { trip: TRIP, id, title, lat, lon, tag, rank, extra },
  );
}

const explore = (params: Record<string, string | number>, api = owner.api) =>
  api.get<ExploreResponse>(`/trips/${TRIP}/explore?${new URLSearchParams(Object.entries(params).map(([k, v]): [string, string] => [k, String(v)]))}`);
const ids = (r: ExploreResponse) => r.places.map((p) => p.id);

beforeAll(async () => {
  h = await startHarness();
  owner = await signIn(h.app, "Map Owner");
  viewer = await signIn(h.app, "Map Viewer");
  stranger = await signIn(h.app, "Map Stranger");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
  await viewer.api.post(`/invites/${invite.body.token}/accept`);
  otherTrip = (await owner.api.post<{ id: string }>("/trips", { name: "Second trip", startDate: "2028-01-10" })).body.id;

  await catalogue("cat-near-food", "Tiny ramen bar", 35.6815, 139.7675, "food", 3);
  await catalogue("cat-near-culture", "Old gate", 35.6830, 139.7690, "culture", 1);
  await catalogue("cat-mid-nature", "Garden walk", 35.6900, 139.7800, "nature", 2, { enrichTags: ["park"] });
  await catalogue("cat-far", "Far shrine", 35.9000, 139.9000, "culture", 1);
  await catalogue("cat-hidden", "Hidden place", 35.6813, 139.7672, "food", 1, { hidden: true });
  await catalogue("cat-unlisted", "Gone place", 35.6814, 139.7673, "food", 1, { listed: false });
  await catalogue("cat-voted", "Voted place", 35.6816, 139.7674, "food", 1);
  await catalogue("cat-commented", "Talked about", 35.6817, 139.7676, "food", 1);
});

afterAll(async () => {
  await h?.close();
});

describe("exploring the map", () => {
  it("lists catalogue places in the circle, nearest first, leaving out the trip's ideas", async () => {
    await owner.api.put(`/activities/cat-voted/vote`, { value: 1 });
    await owner.api.post(`/activities/cat-commented/comments`, { text: "Maybe?" });

    const res = await explore({ ...TYO, km: 3 }, viewer.api);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(["cat-near-food", "cat-near-culture", "cat-mid-nature"]);
    expect(res.body.truncated).toBe(false);
    // The full card the pin shows: votes, your vote, tags.
    expect(res.body.places[0]).toMatchObject({ title: "Tiny ramen bar", catalogue: true, votes: 0, myVote: 0, tags: ["food"], cityCode: "TYO" });

    // Too far away, hidden, unlisted, voted and commented places are not there.
    for (const id of ["cat-far", "cat-hidden", "cat-unlisted", "cat-voted", "cat-commented"]) expect(ids(res.body)).not.toContain(id);
  });

  it("filters by tag, colour tags and the enrichment's categories alike, and keeps to the limit", async () => {
    expect(ids((await explore({ ...TYO, km: 3, tags: "culture" })).body)).toEqual(["cat-near-culture"]);
    expect(ids((await explore({ ...TYO, km: 3, tags: "park,food" })).body)).toEqual(["cat-near-food", "cat-mid-nature"]);
    const one = (await explore({ ...TYO, km: 3, limit: 1 })).body;
    expect(ids(one)).toEqual(["cat-near-food"]);
    expect(one.truncated).toBe(true);
  });

  it("leaves out a place once it is planned, and a place added with an up-vote", async () => {
    const view = (await owner.api.get<RouteView>(`/routes/${TOKYO_ROUTE}`)).body;
    const tokyo = view.stops.find((s) => s.city.code === "TYO")!;
    expect((await owner.api.put(`/stops/${tokyo.id}/plans/cat-mid-nature`)).status).toBe(200);
    expect(ids((await explore({ ...TYO, km: 3 })).body)).not.toContain("cat-mid-nature");
    // The planned place is on the trip's map now.
    const graph = (await owner.api.get<GraphJSON>(`/trips/${TRIP}/graph?scope=route&routeId=${TOKYO_ROUTE}`)).body;
    expect(graph.nodes.some((n) => n.id === "act:cat-mid-nature")).toBe(true);
    await owner.api.del(`/stops/${tokyo.id}/plans/cat-mid-nature`);
  });

  it("checks the request and the caller", async () => {
    expect((await explore({ lat: 95, lon: 0 })).status).toBe(400);
    expect((await explore({ ...TYO, km: 500 })).status).toBe(400);
    expect((await explore({ ...TYO, limit: 61 })).status).toBe(400);
    expect((await explore({ ...TYO }, stranger.api)).status).toBe(404);
    expect((await explore({ ...TYO }, client(h.app))).status).toBe(401);
  });
});

describe("saved places", () => {
  it("saves and unsaves a place from a trip you are in, only for you", async () => {
    expect((await viewer.api.put(`/activities/cat-near-food/save`)).status).toBe(200);
    // Saving twice is harmless.
    expect((await viewer.api.put(`/activities/cat-near-food/save`)).status).toBe(200);
    const mine = (await viewer.api.get<SavedResponse>("/me/saved")).body.places;
    expect(mine.map((p) => p.id)).toEqual(["cat-near-food"]);
    expect(mine[0]).toMatchObject({ title: "Tiny ramen bar", cityCode: "TYO", cityName: "Tokyo", tags: ["food"], tripIds: [TRIP], lat: 35.6815 });
    expect((await owner.api.get<SavedResponse>("/me/saved")).body.places).toEqual([]);

    // Somebody else's trip: as if the place did not exist.
    expect((await stranger.api.put(`/activities/cat-near-food/save`)).status).toBe(404);
    expect((await stranger.api.put(`/activities/no-such-place/save`)).status).toBe(404);

    expect((await viewer.api.del(`/activities/cat-near-food/save`)).status).toBe(200);
    expect((await viewer.api.get<SavedResponse>("/me/saved")).body.places).toEqual([]);
  });

  it("adds a saved place to a trip that has it with an up-vote, which takes it off Explore", async () => {
    await viewer.api.put(`/activities/cat-near-culture/save`);
    const res = await viewer.api.post<AddSavedResult>(`/trips/${TRIP}/saved/cat-near-culture`);
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("voted");
    expect(res.body.activity).toMatchObject({ id: "cat-near-culture", votes: 1, myVote: 1 });
    expect(ids((await explore({ ...TYO, km: 3 })).body)).not.toContain("cat-near-culture");
  });

  it("copies a saved place into another trip as a new idea, for editors", async () => {
    await owner.api.put(`/activities/cat-near-food/save`);
    // The second trip has no catalogue; it needs a Tokyo stop for the copy to show on a route, but an idea needs only the city.
    const res = await owner.api.post<AddSavedResult>(`/trips/${otherTrip}/saved/cat-near-food`);
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe("copied");
    expect(res.body.activity).toMatchObject({ title: "Tiny ramen bar", cityCode: "TYO", lat: 35.6815, lon: 139.7675, tags: ["food"], placeStatus: "placed" });
    expect(res.body.activity.id).not.toBe("cat-near-food");
    const ideas = (await owner.api.get<LibraryActivity[]>(`/trips/${otherTrip}/activities`)).body;
    expect(ideas.map((a) => a.id)).toContain(res.body.activity.id);
    // The saved list shows which of your trips have it.
    const saved = (await owner.api.get<SavedResponse>("/me/saved")).body.places.find((p) => p.id === "cat-near-food")!;
    expect(saved.tripIds).toEqual([TRIP]);

    // A viewer can't copy into a trip, and a trip you are not in is not there.
    expect((await viewer.api.post(`/trips/${otherTrip}/saved/cat-near-culture`)).status).toBe(404);
    expect((await stranger.api.post(`/trips/${TRIP}/saved/cat-near-food`)).status).toBe(404);
  });

  it("keeps the demo account read-only", async () => {
    const demo = await client(h.app).post<{ token: string }>("/auth/demo");
    const api = client(h.app, demo.body.token);
    expect((await api.put(`/activities/cat-near-food/save`)).status).toBe(403);
    expect((await api.get(`/me/saved`)).status).toBe(200);
  });
});

describe("cities without coordinates", () => {
  it("get them from GeoNames by name and country, and the map gaps report says so", async () => {
    await h.db.query("MATCH (c:City {code: 'WUH'}) SET c.lat = null, c.lon = null");
    const before = await mapGaps(h.db, TRIP);
    expect(before.stops.gaps.some((g) => g.cityCode === "WUH" && g.reason === "city_no_coords")).toBe(true);
    expect(before.planned.gaps.filter((g) => g.cityCode === "WUH").every((g) => g.reason === "city_no_coords" && !g.approximate)).toBe(true);

    const result = await fillCityCoords(h.db, { seedDir: SEED_DIR });
    expect(result.fixed.map((f) => f.code)).toEqual(["WUH"]);
    expect(result.fixed[0]!.lat).toBeCloseTo(30.59, 1);
    expect(result.fixed[0]!.lon).toBeCloseTo(114.31, 1);

    const view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const wuh = view.stops.find((s) => s.city.code === "WUH")!;
    expect(wuh.city.lat).toBeCloseTo(30.59, 1);
    const after = await mapGaps(h.db, TRIP);
    expect(after.stops.gaps).toEqual([]);
    expect(after.planned.gaps.filter((g) => g.cityCode === "WUH").every((g) => g.reason === "never_looked_up" && g.approximate)).toBe(true);
  });

  it("leaves a city alone when no city of that name is in that country", async () => {
    await h.db.query("MATCH (k:Country {iso: 'JP'}) CREATE (:City {code: 'ZZQ', name: 'Nowhere Town'})-[:IN]->(k)");
    const result = await fillCityCoords(h.db, { seedDir: SEED_DIR });
    expect(result.fixed).toEqual([]);
    expect(result.missing).toEqual([{ code: "ZZQ", name: "Nowhere Town", countryIso: "JP" }]);
  });

  it("tells a lookup turned down for distance from one that found nothing", async () => {
    const make = async (title: string) => (await owner.api.post<LibraryActivity>("/activities", { tripId: TRIP, cityCode: "CSX", title })).body;
    const far = await make("Faraway temple");
    const none = await make("Nothing at all");
    const view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const changsha = view.stops.find((s) => s.city.code === "CSX")!;
    for (const a of [far, none]) {
      await owner.api.put(`/stops/${changsha.id}/plans/${a.id}`);
      await h.db.query("MATCH (a:Activity {id: $id}) SET a.placeStatus = 'not_found'", { id: a.id });
    }
    // The geocoder found the first one, far from Changsha (cached), and nothing for the second.
    await h.db.query("CREATE (:GeocodeCache {key: $key, found: true, lat: 39.9, lon: 116.4})", { key: "nominatim|CN|faraway temple, changsha" });
    await h.db.query("CREATE (:GeocodeCache {key: $key, found: false})", { key: "nominatim|CN|nothing at all, changsha" });
    const report = await mapGaps(h.db, TRIP);
    expect(report.planned.gaps.find((g) => g.id === far.id)).toMatchObject({ reason: "rejected_distance", approximate: true });
    expect(report.planned.gaps.find((g) => g.id === none.id)).toMatchObject({ reason: "not_found", approximate: true });
  });
});
