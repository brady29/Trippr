import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { keysAfter, keysAfterChange } from "./assistant";
import { keys, refreshAfter, staleAfter, type Change, type QueryKey } from "./query-keys";

const T = "t1";
const R = "r1";

/** What a Route edit reaches when the Route is known, and when it is not (every cached Route is swept). */
const ROUTE_KNOWN: QueryKey[] = [["route", R], ["library", R], ["trip", T], ["compare"], ["bookings"], ["graph"], ["hotels"]];
const ROUTE_SWEPT: QueryKey[] = [["route"], ["library"], ["trip", T], ["compare"], ["bookings"], ["graph"], ["hotels"]];
/** Everything a Trip holds that the Inbox, the Assistant and Trip setup can write. */
const CONTENTS: QueryKey[] = [...ROUTE_SWEPT, ["trip-activities"], ["areas"]];

describe("what goes stale after each kind of change", () => {
  const table: [string, Change, QueryKey[]][] = [
    ["the list of my trips", { kind: "tripList" }, [["trips"]]],
    ["the Trip's settings", { kind: "trip", tripId: T }, [["trip", T], ["trips"], ["route"], ["compare"]]],
    ["the Trip's Members", { kind: "members", tripId: T }, [["trip", T], ["trips"], ["route"], ["trip-tastes", T]]],
    ["a Route edit on a known Route", { kind: "route", tripId: T, routeId: R }, ROUTE_KNOWN],
    ["a Route edit on some Route", { kind: "route", tripId: T }, ROUTE_SWEPT],
    ["a plan on a known Route", { kind: "plans", tripId: T, routeId: R }, [...ROUTE_KNOWN, ["trip-activities"]]],
    ["a plan on some Route", { kind: "plans", tripId: T }, [...ROUTE_SWEPT, ["trip-activities"]]],
    ["an Idea on a known Trip", { kind: "idea", tripId: T }, [["library"], ["trip-activities"], ["route"], ["graph"], ["trip", T]]],
    ["an Idea, Trip unknown", { kind: "idea" }, [["library"], ["trip-activities"], ["route"], ["graph"]]],
    ["a vote or comment on an Idea", { kind: "ideaTally" }, [["library"], ["trip-activities"], ["graph"]]],
    ["an Area or a hotel", { kind: "stayOptions" }, [["hotels"], ["areas"], ["graph"], ["route"]]],
    ["a vote on a hotel", { kind: "stayVote", on: "hotels" }, [["hotels"]]],
    ["a vote on an Area", { kind: "stayVote", on: "areas" }, [["areas"]]],
    ["the Inbox, nothing applied", { kind: "inbox", tripId: T }, [["inbox", T], ["instagram", T]]],
    ["the Inbox applied something", { kind: "inboxApplied", tripId: T }, [["inbox", T], ["instagram", T], ...CONTENTS]],
    ["a change set applied or undone", { kind: "changeSet", tripId: T }, [...CONTENTS, ["changesets", T], ["assistant", T]]],
    ["a new entry in the history", { kind: "history", tripId: T }, [["changesets", T]]],
    ["a Setup run finished", { kind: "setup", tripId: T }, [...CONTENTS, ["trips"]]],
    ["a booking settled", { kind: "booking", tripId: T }, [["booking-records", T]]],
    ["expenses on a Trip", { kind: "expenses", tripId: T }, [["expenses", T]]],
    ["expenses sent from the outbox", { kind: "expenses" }, [["expenses"]]],
    ["todos", { kind: "todos", tripId: T }, [["todos", T]]],
    ["my taste answers", { kind: "taste" }, [["trip-tastes"]]],
  ];

  it.each(table)("%s", (_name, change, stale) => {
    expect(staleAfter(change)).toEqual(stale);
  });

  it("names each stale answer once", () => {
    for (const [, change] of table) {
      const hashes = staleAfter(change).map((k) => JSON.stringify(k));
      expect(new Set(hashes).size).toBe(hashes.length);
    }
  });

  it("leaves out an answer the caller already holds from its own write, and nothing else", () => {
    const stale = staleAfter({ kind: "route", tripId: T, routeId: R }, { holds: [keys.route(R)] });
    expect(stale).toEqual(ROUTE_KNOWN.slice(1));
    // A held key under a swept prefix is still swept: the sweep is of every Route, not of that one.
    expect(staleAfter({ kind: "route", tripId: T }, { holds: [keys.route(R)] })).toEqual(ROUTE_SWEPT);
  });

  // Differences between the old hand-written lists, settled here.
  it("refreshes the same things for your own Route edit as for another Member's", () => {
    // Your own reorder used to skip compare and bookings; another Member's (a live change) refreshed them.
    const own = staleAfter({ kind: "route", tripId: T, routeId: R }, { holds: [keys.route(R)] });
    const live = staleAfter({ kind: "route", tripId: T, routeId: R });
    expect(own).toContainEqual(["compare"]);
    expect(own).toContainEqual(["bookings"]);
    expect(live.filter((k) => JSON.stringify(k) !== JSON.stringify(keys.route(R)))).toEqual(own);
  });

  it("refreshes the graph for a new Idea, and the Trip's contents for an applied Inbox item", () => {
    expect(staleAfter({ kind: "idea", tripId: T })).toContainEqual(["graph"]);
    expect(staleAfter({ kind: "inboxApplied", tripId: T })).toEqual(expect.arrayContaining([["route"], ["trip-activities"], ["hotels"], ["areas"], ["graph"]]));
  });

  it("does not refetch the Route views for a vote", () => {
    expect(staleAfter({ kind: "ideaTally" })).not.toContainEqual(["route"]);
  });
});

describe("refreshAfter", () => {
  const filled = () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const all = [keys.trips, keys.taste.trip(T), keys.trip(T), keys.trip("t2"), keys.route(R), keys.route("r2"), keys.library(R), keys.bookings(T, null), keys.bookings(T, R), keys.compare(R, "r2"), keys.tripActivities(T), keys.expenses(T)];
    for (const key of all) qc.setQueryData(key, {});
    return qc;
  };
  const staleIn = (qc: QueryClient) =>
    qc
      .getQueryCache()
      .findAll({ predicate: (q) => q.state.isInvalidated })
      .map((q) => q.queryKey);

  it("refreshing the list of trips leaves each Trip's member tastes alone", () => {
    const qc = filled();
    refreshAfter(qc, { kind: "tripList" });
    expect(staleIn(qc)).toEqual([keys.trips]);
    expect(keys.taste.trip(T)[0]).not.toBe(keys.trips[0]);
  });

  it("marks what a Route edit reaches, and not the Route the caller holds or another Trip", () => {
    const qc = filled();
    refreshAfter(qc, { kind: "route", tripId: T, routeId: R }, { holds: [keys.route(R)] });
    expect(staleIn(qc)).toEqual([keys.trip(T), keys.library(R), keys.bookings(T, null), keys.bookings(T, R), keys.compare(R, "r2")]);
  });
});

describe("keys", () => {
  it("keeps the Current route's bookings under one key, apart from a named Route's", () => {
    expect(keys.bookings(T, null)).toEqual(["bookings", T, "current"]);
    expect(keys.bookings(T, R)).toEqual(["bookings", T, R]);
  });

  it("keeps every list of Ideas under the Trip's activities prefix", () => {
    const prefix = keys.tripActivities(T);
    for (const key of [keys.activityPage(T, {}), keys.activityFacets(T), keys.search(T, null), keys.suggestions(T, "s1", {}), keys.explore(T, null), keys.tasteVotes(T)]) {
      expect(key.slice(0, 2)).toEqual(prefix);
    }
  });
});

describe("what the Assistant refreshes", () => {
  it("an applied suggestion that adds an Idea is an Idea change", () => {
    expect(keysAfter(T, { kind: "add_activity" })).toEqual(staleAfter({ kind: "idea", tripId: T }));
  });

  it("any other applied suggestion is a Route edit on a Route it doesn't name", () => {
    expect(keysAfter(T, { kind: "add_stop" })).toEqual(ROUTE_SWEPT);
  });

  it("a change or its undo refreshes the Trip's contents, the history and the conversation", () => {
    expect(keysAfterChange(T)).toEqual([...CONTENTS, ["changesets", T], ["assistant", T]]);
  });

  it("leaves the conversation alone while an answer is streaming into it", () => {
    expect(keysAfterChange(T, { holdsThread: true })).toEqual([...CONTENTS, ["changesets", T]]);
  });
});
