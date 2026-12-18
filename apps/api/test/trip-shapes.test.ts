import type { RouteView, TripDetail, TripSetupResult } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signIn, startHarness, type Harness } from "./harness";

const DAY = "2027-05-01";

describe("trip shapes: tours, stays and day trips", () => {
  let h: Harness;
  let owner: Awaited<ReturnType<typeof signIn>>;

  beforeAll(async () => {
    h = await startHarness();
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
});
