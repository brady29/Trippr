import type { NearbyResponse, RouteView } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app";
import { loggedUrl } from "../src/log-redact";
import { localStore } from "../src/services/catalogue/bundle";
import { runLoadJob } from "../src/services/catalogue/job";
import { createWeather, parseRainSoon, weatherArea } from "../src/services/nearby/weather";
import { client, signIn, startHarness, type Harness } from "./harness";
import { enrichment, place, tempBundleRoot, writeBundle } from "./bundle-kit";

/**
 * "Near you now" (GET /trips/:id/nearby) against the real database: catalogue places around a point in Tokyo, open
 * and closed, inside and outside 1.5 km, with a fake rain forecast. And the privacy promise: the location is not in
 * the request log.
 */

const TRIP = "asia-2027";
/** Shinjuku-ish. 0.001 degrees of latitude is about 111 m; of longitude here, about 90 m. */
const P = { lat: 35.7, lon: 139.7 };

const ramen = place({ name: "Nearby Test Ramen", city_code: "TYO", category: "restaurant", tag: "food", rank: 1, lat: P.lat + 0.0027, lon: P.lon, opening_hours: "Mo-Su 11:00-23:00" });
const bar = place({ name: "Nearby Test Bar", city_code: "TYO", category: "bar", tag: "food", rank: 30, lat: P.lat - 0.0018, lon: P.lon, opening_hours: "Mo-Su 18:00-02:00" });
const museum = place({ name: "Nearby Test Museum", city_code: "TYO", category: "museum", tag: "culture", rank: 31, lat: P.lat, lon: P.lon + 0.0066, opening_hours: "Tu-Su 09:00-17:00; Mo off" });
const park = place({ name: "Nearby Test Park", city_code: "TYO", category: "park_garden", tag: "nature", rank: 32, lat: P.lat - 0.0036, lon: P.lon });
const view = place({ name: "Nearby Test View", city_code: "TYO", category: "viewpoint", tag: "nature", rank: 33, lat: P.lat + 0.027, lon: P.lon });
const distant = place({ name: "Nearby Test Distant", city_code: "TYO", category: "landmark", tag: "culture", rank: 34, lat: P.lat + 0.09, lon: P.lon });
const PLACES = [ramen, bar, museum, park, view, distant];
const VIEW_POINT = { lat: P.lat + 0.027, lon: P.lon };

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let stranger: Awaited<ReturnType<typeof signIn>>;
const raining = true;
const forecastCalls: URL[] = [];
const weatherFetch = (async (input: string | URL) => {
  const url = new URL(String(input));
  forecastCalls.push(url);
  const wet = raining ? [0.1, 1.2, 2] : [0, 0, 0];
  return new Response(JSON.stringify({ hourly: { time: ["t0", "t1", "t2"], precipitation: wet, precipitation_probability: wet.map((x) => (x > 0 ? 80 : 5)) } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}) as unknown as typeof fetch;

const nearby = (point: { lat: number; lon: number }, at: string, api = owner.api) => api.get<NearbyResponse>(`/trips/${TRIP}/nearby?lat=${point.lat}&lon=${point.lon}&at=${at}`);
const titles = (r: NearbyResponse) => r.places.map((p) => p.activity.title);
const byTitle = (r: NearbyResponse, title: string) => r.places.find((p) => p.activity.title === title)!;
const TUESDAY_LUNCH = "2027-04-06T12:30";
const TUESDAY_NIGHT = "2027-04-06T22:30";

beforeAll(async () => {
  h = await startHarness({ env: { NEARBY_WEATHER: "on" }, weatherFetch });
  owner = await signIn(h.app, "Nearby Owner");
  stranger = await signIn(h.app, "Nearby Stranger");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  const root = tempBundleRoot();
  writeBundle(root, {
    date: "2026-12-10",
    places: PLACES,
    enrichment: [
      enrichment(museum, { indoor: true, best_time: "any", good_for: ["rain"] }),
      enrichment(park, { indoor: false, best_time: "any", good_for: ["views"] }),
    ],
  });
  const result = await runLoadJob({ dryRun: false, json: false, help: false }, { db: h.db, store: localStore(root), log: () => {} });
  expect(result.exitCode).toBe(0);
});

afterAll(async () => {
  await h?.close();
});

describe("GET /trips/:id/nearby", () => {
  it("finds open places within 1.5 km, indoor first when rain is coming, with walking times and why", async () => {
    const res = await nearby(P, TUESDAY_LUNCH);
    expect(res.status, res.text).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.body.radiusKm).toBe(1.5);
    expect(res.body.rainSoon).toBe(true);
    expect(res.body.at).toBe(TUESDAY_LUNCH);
    // The view is 3 km away and the distant landmark 10 km: neither is near enough.
    expect(titles(res.body)).toEqual(["Nearby Test Museum", "Nearby Test Ramen", "Nearby Test Park", "Nearby Test Bar"]);

    const m = byTitle(res.body, "Nearby Test Museum");
    expect(m.open).toBe("open");
    expect(m.why).toBe("Open until 5 pm · indoors, and rain is on the way");
    expect(m.distanceM).toBeGreaterThan(550);
    expect(m.distanceM).toBeLessThan(650);
    expect(m.walkMin).toBe(Math.ceil(((m.distanceM / 1000) * 1.2 * 60) / 4.5));
    expect(m.onList).toBe(false);
    expect(m.go.map((g) => g.kind)).toEqual(["google-maps", "apple-maps"]);
    expect(m.go[0]!.url).toContain("travelmode=walking");
    // The link names where to go, never where you are.
    expect(m.go.map((g) => g.url).join(" ")).not.toContain(`${P.lat},${P.lon}`);

    const r = byTitle(res.body, "Nearby Test Ramen");
    expect(r.why).toBe("Open until 11 pm · good for lunch");
    expect(r.activity.catalogue).toBe(true);
    expect(byTitle(res.body, "Nearby Test Bar")).toMatchObject({ open: "closed", why: "Closed now, opens at 6 pm" });
    expect(byTitle(res.body, "Nearby Test Park").open).toBe("unknown");
  });

  it("asks the forecast about the area only, once", async () => {
    expect(forecastCalls).toHaveLength(1);
    const params = Object.fromEntries(forecastCalls[0]!.searchParams);
    expect(params).toMatchObject({ latitude: "35.7", longitude: "139.7", forecast_hours: "3" });
    await nearby({ lat: 35.703, lon: 139.698 }, TUESDAY_LUNCH);
    expect(forecastCalls).toHaveLength(1); // the same area, from the cache
  });

  it("puts the bar first late at night", async () => {
    const res = await nearby(P, TUESDAY_NIGHT);
    expect(res.status).toBe(200);
    expect(titles(res.body)[0]).toBe("Nearby Test Bar");
    expect(byTitle(res.body, "Nearby Test Bar").why).toBe("Open until 2 am · good for a drink tonight");
    expect(byTitle(res.body, "Nearby Test Museum").open).toBe("closed");
  });

  it("widens to 5 km when fewer than 3 places are within 1.5 km", async () => {
    const res = await nearby(VIEW_POINT, TUESDAY_LUNCH);
    expect(res.status).toBe(200);
    expect(res.body.radiusKm).toBe(5);
    expect(titles(res.body)).toHaveLength(5);
    expect(titles(res.body)).toContain("Nearby Test View");
    expect(titles(res.body)).not.toContain("Nearby Test Distant");
    expect(res.body.places.every((p) => p.distanceM <= 5000)).toBe(true);
  });

  it("finds nothing where the trip has no places, quickly", async () => {
    const res = await nearby({ lat: -33.868, lon: 151.209 }, TUESDAY_LUNCH);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ places: [], radiusKm: 5 });
  });

  it("follows your votes, marks what's on your list, and leaves out what you voted down", async () => {
    const ids = Object.fromEntries((await nearby(P, TUESDAY_LUNCH)).body.places.map((p) => [p.activity.title, p.activity.id]));
    expect((await owner.api.put(`/activities/${ids["Nearby Test Park"]}/vote`, { value: 1 })).status).toBe(200);
    expect((await owner.api.put(`/activities/${ids["Nearby Test Bar"]}/vote`, { value: -1 })).status).toBe(200);
    const res = await nearby(P, TUESDAY_LUNCH);
    expect(titles(res.body)).not.toContain("Nearby Test Bar");
    expect(byTitle(res.body, "Nearby Test Park")).toMatchObject({ onList: true, why: expect.stringMatching(/^You voted it up/) });
  });

  it("plans a place for today at the current time through the plan route, and then it's on your list", async () => {
    const route = await owner.api.get<RouteView>("/routes/route-japan-rail");
    const tokyo = route.body.stops.find((s) => s.city.code === "TYO")!;
    const id = byTitle((await nearby(P, TUESDAY_LUNCH)).body, "Nearby Test Ramen").activity.id;
    const planned = await owner.api.put<RouteView>(`/stops/${tokyo.id}/plans/${id}`, { day: 2, startTime: "12:30" });
    expect(planned.status, planned.text).toBe(200);
    expect(planned.body.stops.find((s) => s.id === tokyo.id)!.planned.find((p) => p.id === id)).toMatchObject({ day: 2, startTime: "12:30" });
    const r = byTitle((await nearby(P, TUESDAY_LUNCH)).body, "Nearby Test Ramen");
    expect(r.onList).toBe(true);
    expect(r.activity.plannedIn).toHaveLength(1);
  });

  it("is for members only, and checks the location", async () => {
    expect((await nearby(P, TUESDAY_LUNCH, stranger.api)).status).toBe(404); // not a member: the trip is not there
    expect((await client(h.app).get(`/trips/${TRIP}/nearby?lat=35.7&lon=139.7`)).status).toBe(401);
    expect((await owner.api.get(`/trips/${TRIP}/nearby?lat=200&lon=139.7`)).status).toBe(400);
    expect((await owner.api.get(`/trips/${TRIP}/nearby?lat=35.7`)).status).toBe(400);
    expect((await owner.api.get(`/trips/${TRIP}/nearby?lat=35.7&lon=139.7&at=noon`)).status).toBe(400);
    // Without a time it ranks for the server's clock.
    const now = await owner.api.get<NearbyResponse>(`/trips/${TRIP}/nearby?lat=35.7&lon=139.7`);
    expect(now.status).toBe(200);
    expect(now.body.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });
});

describe("privacy", () => {
  it("keeps the location out of the request log", async () => {
    const lines: string[] = [];
    const app = await buildApp({ config: h.config, db: h.db, weatherFetch, logger: { level: "info", stream: { write: (line: string) => void lines.push(line) } } });
    try {
      const token = owner.token;
      const res = await app.inject({ method: "GET", url: `/trips/${TRIP}/nearby?lat=35.7031&lon=139.7012&at=${TUESDAY_LUNCH}`, headers: { authorization: `Bearer ${token}` } });
      expect(res.statusCode).toBe(200);
      // Other routes keep their query string: only this one is private.
      await app.inject({ method: "GET", url: `/trips/${TRIP}/activities/page?q=ramen`, headers: { authorization: `Bearer ${token}` } });
    } finally {
      await app.close();
    }
    const log = lines.join("");
    expect(log).toContain(`/trips/${TRIP}/nearby`);
    expect(log).toContain("q=ramen");
    for (const secret of ["35.703", "139.701", "lat=", "lon="]) expect(log).not.toContain(secret);
  });

  it("drops the query string of the nearby route only", () => {
    expect(loggedUrl("/trips/t1/nearby?lat=1&lon=2")).toBe("/trips/t1/nearby");
    expect(loggedUrl("/trips/t1/nearby")).toBe("/trips/t1/nearby");
    expect(loggedUrl("/trips/t1/search?q=x&near=1,2")).toBe("/trips/t1/search?q=x&near=1,2");
    expect(loggedUrl("/trips/t1/nearbyish?lat=1")).toBe("/trips/t1/nearbyish?lat=1");
  });
});

describe("the rain forecast", () => {
  it("reads rain in the next hours from an answer, and nothing from a broken one", () => {
    expect(parseRainSoon({ hourly: { time: ["a", "b", "c"], precipitation: [0, 0.5, 0], precipitation_probability: [10, 40, 20] } })).toBe(true);
    expect(parseRainSoon({ hourly: { time: ["a", "b", "c"], precipitation: [0, 0, 0], precipitation_probability: [10, 70, 20] } })).toBe(true);
    expect(parseRainSoon({ hourly: { time: ["a", "b", "c"], precipitation: [0, 0.1, 0], precipitation_probability: [10, 20, 20] } })).toBe(false);
    expect(parseRainSoon({ hourly: { time: ["a"], precipitation: [null] } })).toBeNull();
    expect(parseRainSoon({})).toBeNull();
    expect(weatherArea(35.6849, 139.7012)).toEqual({ lat: 35.7, lon: 139.7 });
  });

  it("is skipped when off, and a failure is unknown, not dry", async () => {
    let calls = 0;
    const down = (async () => {
      calls++;
      return new Response("no", { status: 503 });
    }) as unknown as typeof fetch;
    const warnings: unknown[] = [];
    const off = createWeather({ enabled: false, fetchImpl: down, userAgent: "t" });
    expect(await off.rainSoon(35.7, 139.7)).toBeNull();
    expect(calls).toBe(0);
    let clock = 0;
    const on = createWeather({ enabled: true, fetchImpl: down, userAgent: "t", now: () => clock, log: { warn: (o) => warnings.push(o) } });
    expect(await on.rainSoon(35.7123, 139.7)).toBeNull();
    expect(await on.rainSoon(35.7123, 139.7)).toBeNull();
    expect(calls).toBe(1); // remembered for a few minutes
    clock += 6 * 60_000;
    await on.rainSoon(35.7123, 139.7);
    expect(calls).toBe(2);
    expect(JSON.stringify(warnings)).not.toContain("35.7");
  });
});
