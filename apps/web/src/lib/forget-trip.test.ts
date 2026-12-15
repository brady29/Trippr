import type { TripDetail, TripListItem } from "@gadaboo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { forgetTrip, keys } from "./queries";

describe("forgetTrip", () => {
  it("drops the trip, its routes, everything keyed by either and its ideas' comments, and keeps other trips", () => {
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
    // Comments are kept by idea alone: those on an idea the trip's answers show go, others stay.
    qc.setQueryData(keys.comments("act_gone"), [{ id: "c1" }]);
    qc.setQueryData(keys.comments("act_kept"), [{ id: "c2" }]);
    // A place both trips hold keeps its comments; a route only its own answer ties to the trip still goes.
    qc.setQueryData(keys.library("rt_kept"), { activities: [{ id: "act_shared" }] });
    qc.setQueryData(keys.library("rt_gone"), { activities: [{ id: "act_gone", title: "Fireworks" }, { id: "act_shared" }] });
    qc.setQueryData(keys.comments("act_shared"), [{ id: "c3" }]);
    qc.setQueryData(keys.route("rt_unlisted"), { route: { id: "rt_unlisted", tripId: "trip_gone" } });
    qc.setQueryData(keys.library("rt_unlisted"), { activities: [] });

    forgetTrip(qc, "trip_gone");

    expect(qc.getQueryData<TripListItem[]>(keys.trips)?.map((t) => t.id)).toEqual(["trip_kept"]);
    const left = qc.getQueryCache().getAll().map((q) => JSON.stringify(q.queryKey)).sort();
    expect(left).toEqual(
      [
        keys.trips,
        keys.trip("trip_kept"),
        keys.route("rt_kept"),
        keys.library("rt_kept"),
        ["expenses", "trip_kept"],
        ["expenses", "trip_gone_too_similar"],
        keys.comments("act_kept"),
        keys.comments("act_shared"),
      ].map((k) => JSON.stringify(k)).sort(),
    );
  });
});
