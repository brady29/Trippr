import type { TripDetail, TripListItem } from "@trippr/contracts";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { forgetTrip, keys } from "./queries";

describe("forgetTrip", () => {
  it("drops the trip, its routes and everything keyed by either, and keeps other trips", () => {
    const qc = new QueryClient();
    const listed = (id: string) => ({ id, name: id, startDate: "2027-05-10", role: "owner", routeCount: 1 }) as TripListItem;
    qc.setQueryData(keys.trips, [listed("trip_gone"), listed("trip_kept")]);
    qc.setQueryData(keys.trip("trip_gone"), { routes: [{ id: "rt_gone" }] } as unknown as TripDetail);
    qc.setQueryData(keys.trip("trip_kept"), { routes: [{ id: "rt_kept" }] } as unknown as TripDetail);
    for (const key of [keys.route("rt_gone"), keys.library("rt_gone"), ["expenses", "trip_gone"], keys.compare("rt_gone", "rt_x"), keys.tripActivities("trip_gone")]) {
      qc.setQueryData(key, { stale: true });
    }
    for (const key of [keys.route("rt_kept"), ["expenses", "trip_kept"], ["expenses", "trip_gone_too_similar"]]) {
      qc.setQueryData(key, { kept: true });
    }

    forgetTrip(qc, "trip_gone");

    expect(qc.getQueryData<TripListItem[]>(keys.trips)?.map((t) => t.id)).toEqual(["trip_kept"]);
    const left = qc.getQueryCache().getAll().map((q) => JSON.stringify(q.queryKey)).sort();
    expect(left).toEqual(
      [keys.trips, keys.trip("trip_kept"), keys.route("rt_kept"), ["expenses", "trip_kept"], ["expenses", "trip_gone_too_similar"]].map((k) => JSON.stringify(k)).sort(),
    );
  });
});
