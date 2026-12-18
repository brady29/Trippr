import type { CopyShareResult, RouteView, ShareStatus, TripDetail, TripSetupResult } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tripsRepository } from "../src/repositories/trips";
import { signIn, startHarness, type Harness } from "./harness";

const DAY = "2027-05-01";

describe("trip shapes: tours, stays and day trips", () => {
  let h: Harness;
  let owner: Awaited<ReturnType<typeof signIn>>;

  beforeAll(async () => {
    h = await startHarness({ env: { SHARES: "on", PUBLIC_WEB_URL: "https://gadaboo.test" } });
    owner = await signIn(h.app, "Shape Owner");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("makes a day trip home the same day, and refuses a same-day home date on a tour", async () => {
    const day = await owner.api.post<{ id: string }>("/trips", { name: "Kyoto day", startDate: DAY, shape: "day" });
    expect(day.status).toBe(201);
    const trip = (await owner.api.get<TripDetail>(`/trips/${day.body.id}`)).body.trip;
    expect(trip).toMatchObject({ shape: "day", latestReturn: DAY });

    const tour = await owner.api.post("/trips", { name: "Too short", startDate: DAY, latestReturn: DAY });
    expect(tour.status).toBe(400);
  });

  it("keeps a trip made without a shape as it was, and lets the group change the shape", async () => {
    const made = await owner.api.post<{ id: string }>("/trips", { name: "Old style", startDate: DAY });
    expect((await owner.api.get<TripDetail>(`/trips/${made.body.id}`)).body.trip.shape ?? null).toBeNull();
    const patched = await owner.api.patch<TripDetail["trip"]>(`/trips/${made.body.id}`, { shape: "stay" });
    expect(patched.status).toBe(200);
    expect(patched.body.shape).toBe("stay");
    expect((await owner.api.patch(`/trips/${made.body.id}`, { shape: "cruise" })).status).toBe(400);
  });

  it("sets up a day trip as stops with no nights, back the same day", async () => {
    const created = await owner.api.post<{ id: string; routeId: string }>("/trips", {
      name: "Kyoto and Nara",
      startDate: DAY,
      latestReturn: DAY,
      shape: "day",
      homeCityCode: "OSA",
      setup: { cityCodes: ["UKY"], pace: "balanced", budget: { mode: "flexible" } },
    });
    expect(created.status).toBe(201);
    const r = (await owner.api.post<TripSetupResult>(`/trips/${created.body.id}/setup`)).body;
    expect(r.stops.map((s) => [s.cityCode, s.nights])).toEqual([["UKY", 0]]);
    // Osaka to Kyoto is a short ride, not a flight, and there are no flights to list.
    expect(r.flights).toEqual([]);
    const view = (await owner.api.get<RouteView>(`/routes/${r.routeId}`)).body;
    expect(view.stops[0]!.arriveMode).not.toBe("flight");
    expect(view.checks.returnDate).toBe(DAY);
    // A day of food and getting around, no hotel nights.
    expect(view.estimate.perPerson.stay).toBe(0);
    expect(view.estimate.perPerson.food).toBeGreaterThan(0);
  });

  it("drafts a day trip's must-dos with no nights when it isn't planned", async () => {
    const made = await owner.api.post<{ id: string; routeId: string }>("/trips", {
      name: "Festival day",
      startDate: DAY,
      shape: "day",
      mustDos: [{ cityCode: "UKY", title: "Aoi Matsuri", from: DAY, to: DAY }],
    });
    expect(made.status).toBe(201);
    const view = (await owner.api.get<RouteView>(`/routes/${made.body.routeId}`)).body;
    expect(view.stops.map((s) => [s.city.code, s.nights])).toEqual([["UKY", 0]]);
    expect(view.checks.returnDate).toBe(DAY);
  });

  it("keeps the dates and the shape in step on PATCH", async () => {
    const made = await owner.api.post<{ id: string }>("/trips", { name: "Day out", startDate: DAY, shape: "day" });
    const id = made.body.id;
    // A day trip moved to another day is home that day.
    const moved = await owner.api.patch<TripDetail["trip"]>(`/trips/${id}`, { startDate: "2027-05-03" });
    expect(moved.body).toMatchObject({ startDate: "2027-05-03", latestReturn: "2027-05-03" });
    // A trip that stops being a day trip has no home-by date left on its start date.
    const stay = await owner.api.patch<TripDetail["trip"]>(`/trips/${id}`, { shape: "stay" });
    expect(stay.body.latestReturn ?? null).toBeNull();
    // Home before the start, or the same day on a stay, is refused as it is when a trip is made.
    expect((await owner.api.patch(`/trips/${id}`, { latestReturn: "2027-05-01" })).status).toBe(400);
    expect((await owner.api.patch(`/trips/${id}`, { latestReturn: "2027-05-03" })).status).toBe(400);
    expect((await owner.api.patch(`/trips/${id}`, { latestReturn: "2027-05-06" })).status).toBe(200);
  });

  it("lets other edits through on a trip whose saved dates are already out of order", async () => {
    const made = await owner.api.post<{ id: string }>("/trips", { name: "Old dates", startDate: "2027-06-01", latestReturn: "2027-06-08" });
    // As an older PATCH, which never checked dates, could have left it.
    await h.db.query("MATCH (t:Trip {id: $id}) SET t.latestReturn = '2027-05-01'", { id: made.body.id });
    expect((await owner.api.patch(`/trips/${made.body.id}`, { travellers: 4 })).status).toBe(200);
    expect((await owner.api.patch(`/trips/${made.body.id}`, { archived: true })).status).toBe(200);
    // An edit to the dates still has to leave them in order.
    expect((await owner.api.patch(`/trips/${made.body.id}`, { startDate: "2027-05-20" })).status).toBe(400);
  });

  it("writes checked dates only while they are still the ones that were checked", async () => {
    const made = await owner.api.post<{ id: string }>("/trips", { name: "Race", startDate: "2027-06-01", latestReturn: "2027-06-08" });
    const trips = tripsRepository(h.db);
    const stale = { startDate: "2027-05-01", latestReturn: "2027-06-08", shape: null };
    expect(await trips.patch(made.body.id, { latestReturn: "2027-06-03" }, stale)).toBe(false);
    expect((await trips.get(made.body.id))?.latestReturn).toBe("2027-06-08");
    const fresh = { startDate: "2027-06-01", latestReturn: "2027-06-08", shape: null };
    expect(await trips.patch(made.body.id, { latestReturn: "2027-06-03" }, fresh)).toBe(true);
    expect((await trips.get(made.body.id))?.latestReturn).toBe("2027-06-03");
  });

  it("copies a shared day trip as a day trip", async () => {
    const made = await owner.api.post<{ id: string }>("/trips", {
      name: "Shared day",
      startDate: DAY,
      shape: "day",
      homeCityCode: "OSA",
      setup: { cityCodes: ["UKY"], pace: "balanced", budget: { mode: "flexible" } },
    });
    const r = (await owner.api.post<TripSetupResult>(`/trips/${made.body.id}/setup`)).body;
    const share = await owner.api.post<ShareStatus>(`/routes/${r.routeId}/share`, {});
    expect(share.status).toBe(201);
    const copier = await signIn(h.app, "Shape Copier");
    const copy = await copier.api.post<CopyShareResult>(`/shares/${share.body.slug}/copy`, { startDate: "2027-07-04" });
    expect(copy.status).toBe(201);
    const trip = (await copier.api.get<TripDetail>(`/trips/${copy.body.tripId}`)).body.trip;
    expect(trip).toMatchObject({ shape: "day", startDate: "2027-07-04", latestReturn: "2027-07-04" });
  });
});
