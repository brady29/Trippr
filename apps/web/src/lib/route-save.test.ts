import { deriveRoute, isPendingId, type City, type Hub, type RouteDraft, type RouteView, type StopDraft, type StopLibrary, type StopStay } from "@gadaboo/contracts";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "./query-keys";
import { CONFLICT_MESSAGE, requestFor, routeEditOptions, routeQueue, withRealIds, type SavedEdit } from "./route-save";

/** The server, faked: each call is recorded and answered by the next queued answer. */
const { api, ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
    }
  }
  return { api: vi.fn(), ApiError };
});
vi.mock("./api", () => ({ api, isConflict: (e: unknown) => e instanceof ApiError && e.code === "version_conflict" }));
vi.mock("@/components/toast", () => ({ useToast: () => () => {} }));

const hub = (id: string, name: string): Hub => ({ kind: "airport", id, name, lat: 35, lon: 139, cityCode: id, cityName: name, code: id });
const HND = hub("HND", "Tokyo Haneda");
const ITM = hub("ITM", "Osaka Itami");
const JAPAN = { iso: "JP", name: "Japan", visaRule: { visaFreeDays: 90 } };
const OSAKA: City = { code: "OSA", name: "Osaka", lat: 34.69, lon: 135.5, countryIso: "JP", countryName: "Japan" };
const INN: StopStay["hotel"] = { id: "h1", name: "Inn", url: null, priceCadPerNight: 90, priceBasis: "room", sleeps: 2, areaId: "a1", areaName: "Gion", lat: 35, lon: 135.7 };

const stop = (id: string, code: string, name: string, nights: number): StopDraft => ({
  id,
  nights,
  arriveMode: "flight",
  city: { code, name, lat: 35, lon: 135, countryIso: "JP", countryName: "Japan" },
  country: JAPAN,
  planned: [],
  legs: [],
  stays: [],
});

const draft = (version: number, stops: StopDraft[]): RouteDraft => ({
  route: { id: "r1", tripId: "t1", name: "Main", tags: [], isCurrent: true, version, createdAt: "2026-01-01T00:00:00Z" },
  trip: { id: "t1", name: "Asia", startDate: "2027-05-10", travellers: 2 },
  role: "owner",
  stops,
  homeLegs: [],
});
const TOKYO = stop("tyo", "TYO", "Tokyo", 4);
const KYOTO = stop("kyo", "KYO", "Kyoto", 3);
const loaded = deriveRoute(draft(7, [TOKYO, KYOTO])).view;
/** The server's answer: the Route as it is after the write, one version on. */
const answer = (version: number, stops: StopDraft[]) => deriveRoute(draft(version, stops)).view;

const ROUTE = keys.route("r1");
const LIBRARY = keys.library("r1");

let qc: QueryClient;
let toast: ReturnType<typeof vi.fn<(message: string, tone: "error") => void>>;

/** A hook's worth of the write path: a component calling useRouteEdit("r1"). */
const editor = () => new MutationObserver(qc, routeEditOptions(qc, toast, "r1"));
const view = () => qc.getQueryData<RouteView>(ROUTE)!;
const stale = (key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated ?? false;
const calls = () => api.mock.calls.map(([path, options]) => ({ path, ...options }));
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};
/** Lets what is queued behind an await run. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  api.mockReset();
  toast = vi.fn();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  qc.setQueryData(ROUTE, loaded);
});

describe("requestFor: the one place a Route edit becomes a request", () => {
  const all: [SavedEdit, { method: string; path: string; body?: unknown }][] = [
    [{ kind: "reorder", stopIds: ["kyo", "tyo"] }, { method: "PUT", path: "/routes/r1/order", body: { stopIds: ["kyo", "tyo"], version: 7 } }],
    [{ kind: "addStop", body: { cityCode: "OSA", nights: 2 }, city: OSAKA }, { method: "POST", path: "/routes/r1/stops", body: { cityCode: "OSA", nights: 2, version: 7 } }],
    [{ kind: "patchStop", stopId: "kyo", body: { notes: "Temples" } }, { method: "PATCH", path: "/stops/kyo", body: { notes: "Temples", version: 7 } }],
    [{ kind: "setNights", nights: [{ stopId: "kyo", nights: 5 }] }, { method: "PUT", path: "/routes/r1/nights", body: { nights: [{ stopId: "kyo", nights: 5 }], version: 7 } }],
    [{ kind: "deleteStop", stopId: "kyo" }, { method: "DELETE", path: "/stops/kyo?version=7" }],
    [{ kind: "patchRoute", body: { name: "Plan B" } }, { method: "PATCH", path: "/routes/r1", body: { name: "Plan B", version: 7 } }],
    [
      { kind: "addLeg", stopId: "kyo", body: { mode: "flight", from: HND, to: ITM, number: "NH 15" } },
      { method: "POST", path: "/stops/kyo/legs", body: { mode: "flight", from: { kind: "airport", id: "HND" }, to: { kind: "airport", id: "ITM" }, number: "NH 15", version: 7 } },
    ],
    [
      { kind: "addHomeLeg", body: { mode: "flight", from: ITM, to: HND } },
      { method: "POST", path: "/routes/r1/home-legs", body: { mode: "flight", from: { kind: "airport", id: "ITM" }, to: { kind: "airport", id: "HND" }, version: 7 } },
    ],
    [{ kind: "patchLeg", legId: "lg1", body: { priceCad: null, to: ITM } }, { method: "PATCH", path: "/legs/lg1", body: { priceCad: null, to: { kind: "airport", id: "ITM" }, version: 7 } }],
    [{ kind: "deleteLeg", legId: "lg1" }, { method: "DELETE", path: "/legs/lg1?version=7" }],
    [{ kind: "setStay", stopId: "kyo", hotel: INN, status: "chosen" }, { method: "PUT", path: "/stops/kyo/stays/h1", body: { status: "chosen", version: 7 } }],
    [
      { kind: "setStay", stopId: "kyo", hotel: INN, status: "booked", rooms: 2, dates: { arrive: "2027-05-14", depart: "2027-05-16" }, freeCancelUntil: null },
      { method: "PUT", path: "/stops/kyo/stays/h1", body: { status: "booked", rooms: 2, arrive: "2027-05-14", depart: "2027-05-16", freeCancelUntil: null, version: 7 } },
    ],
    [{ kind: "removeStay", stopId: "kyo", hotelId: "h1" }, { method: "DELETE", path: "/stops/kyo/stays/h1?version=7" }],
    // Plans are safe to repeat, so they carry no version.
    [{ kind: "plan", stopId: "kyo", activity: { id: "a1", title: "Tea" } }, { method: "PUT", path: "/stops/kyo/plans/a1" }],
    [{ kind: "plan", stopId: "kyo", activity: { id: "a1", title: "Tea" }, body: { day: 2 } }, { method: "PUT", path: "/stops/kyo/plans/a1", body: { day: 2 } }],
    [{ kind: "unplan", stopId: "kyo", activityId: "a1" }, { method: "DELETE", path: "/stops/kyo/plans/a1" }],
    [{ kind: "planDay", stopId: "kyo", activityId: "a1", body: { day: 1, startTime: null } }, { method: "PUT", path: "/stops/kyo/plans/a1", body: { day: 1, startTime: null } }],
  ];

  it.each(all)("$kind", (edit, request) => {
    expect(requestFor("r1", 7, edit)).toEqual(request);
  });
});

describe("a Route edit", () => {
  it("shows its Preview at once, sends the Route's version, and keeps the server's answer", async () => {
    const sent = deferred<RouteView>();
    api.mockReturnValueOnce(sent.promise);
    const saved = editor().mutate({ kind: "setNights", nights: [{ stopId: "kyo", nights: 5 }] });
    await settle();
    // Before the server has answered: the nights and the dates they move, at the version we hold.
    expect(view().stops[1]).toMatchObject({ nights: 5, depart: "2027-05-19" });
    expect(view().route.version).toBe(7);
    expect(calls()).toEqual([{ path: "/routes/r1/nights", method: "PUT", body: { nights: [{ stopId: "kyo", nights: 5 }], version: 7 } }]);

    const server = answer(8, [TOKYO, { ...KYOTO, nights: 5 }]);
    sent.resolve(server);
    await expect(saved).resolves.toBe(server);
    expect(view()).toEqual(server);
    expect(toast).not.toHaveBeenCalled();
  });

  it("refreshes what a structural edit made stale, but not the answer it just got", async () => {
    qc.setQueryData(LIBRARY, []);
    qc.setQueryData(keys.trip("t1"), { id: "t1" });
    qc.setQueryData(keys.tripActivities("t1"), []);
    api.mockResolvedValueOnce(answer(8, [KYOTO, TOKYO]));
    await editor().mutate({ kind: "reorder", stopIds: ["kyo", "tyo"] });
    expect([stale(ROUTE), stale(LIBRARY), stale(keys.trip("t1")), stale(keys.tripActivities("t1"))]).toEqual([false, true, true, false]);
  });

  it("puts everything back and says why when the server refuses it", async () => {
    api.mockRejectedValueOnce(new ApiError(400, "bad_request", "Kyoto needs at least one night"));
    const failed = editor().mutate({ kind: "setNights", nights: [{ stopId: "kyo", nights: 9 }] });
    await expect(failed).rejects.toThrow("Kyoto needs at least one night");
    expect(view()).toEqual(loaded);
    // And asks for the Route again, in case the server knows better.
    expect(stale(ROUTE)).toBe(true);
    expect(toast).toHaveBeenCalledWith("Kyoto needs at least one night", "error");
  });

  it("answers a version conflict with one message, whatever the edit, and rolls the Preview back", async () => {
    const edits: SavedEdit[] = [
      { kind: "deleteStop", stopId: "kyo" },
      { kind: "addLeg", stopId: "kyo", body: { mode: "flight", from: HND, to: ITM } },
      { kind: "setStay", stopId: "kyo", hotel: INN, status: "chosen" },
    ];
    for (const edit of edits) {
      api.mockRejectedValueOnce(new ApiError(409, "version_conflict", "Route was changed by someone else"));
      await expect(editor().mutate(edit)).rejects.toThrow();
      expect(view()).toEqual(loaded);
      expect(stale(ROUTE)).toBe(true);
    }
    expect(toast.mock.calls).toEqual(edits.map(() => [CONFLICT_MESSAGE, "error"]));
  });

  it("won't send a versioned edit for a Route that hasn't loaded", async () => {
    qc.removeQueries({ queryKey: ROUTE });
    await expect(editor().mutate({ kind: "deleteStop", stopId: "kyo" })).rejects.toThrow("hasn't loaded yet");
    expect(api).not.toHaveBeenCalled();
  });

  it("queues edits to one Route from any component: each is sent with the version the one before returned", async () => {
    const first = deferred<RouteView>();
    api.mockReturnValueOnce(first.promise).mockResolvedValueOnce(answer(9, [TOKYO, { ...KYOTO, nights: 5, notes: "Temples" }]));
    const a = editor().mutate({ kind: "setNights", nights: [{ stopId: "kyo", nights: 5 }] });
    const b = editor().mutate({ kind: "patchStop", stopId: "kyo", body: { notes: "Temples" } });
    await settle();
    // Both Previews show; only the first has been sent.
    expect(view().stops[1]).toMatchObject({ nights: 5, notes: "Temples" });
    expect(api).toHaveBeenCalledTimes(1);
    first.resolve(answer(8, [TOKYO, { ...KYOTO, nights: 5 }]));
    await Promise.all([a, b]);
    expect(calls().map((c) => c.body)).toEqual([{ nights: [{ stopId: "kyo", nights: 5 }], version: 7 }, { notes: "Temples", version: 8 }]);
    expect(view().route.version).toBe(9);
    expect(routeQueue("r1")).toBe("route-r1");
  });
});

describe("Legs and Stays", () => {
  it("preview a new Leg under a pending id, and send an edit queued behind it with the id the server gave", async () => {
    const first = deferred<RouteView>();
    const leg = { id: "lg_9", seq: 0, mode: "flight" as const, from: HND, to: ITM, status: "idea" as const };
    api.mockReturnValueOnce(first.promise).mockResolvedValueOnce(answer(9, [TOKYO, { ...KYOTO, legs: [{ ...leg, number: "NH 15" }] }]));
    const added = editor().mutate({ kind: "addLeg", stopId: "kyo", body: { mode: "flight", from: HND, to: ITM } });
    await settle();
    const pending = view().stops[1]!.legs[0]!.id;
    expect(isPendingId(pending)).toBe(true);
    // The ticket is on screen: someone edits it before the server has answered.
    const patched = editor().mutate({ kind: "patchLeg", legId: pending, body: { number: "NH 15" } });
    await settle();
    expect(view().stops[1]!.legs[0]).toMatchObject({ id: pending, number: "NH 15" });
    first.resolve(answer(8, [TOKYO, { ...KYOTO, legs: [leg] }]));
    await Promise.all([added, patched]);
    expect(calls()[1]).toEqual({ path: "/legs/lg_9", method: "PATCH", body: { number: "NH 15", version: 8 } });
    expect(view().stops[1]!.legs).toEqual([{ ...leg, number: "NH 15" }]);
  });

  it("refuse an edit to something whose add was never saved, without asking the server", async () => {
    const hold = deferred<RouteView>();
    api.mockReset().mockReturnValueOnce(hold.promise);
    const added = editor().mutate({ kind: "addLeg", stopId: "kyo", body: { mode: "flight", from: HND, to: ITM } });
    await settle();
    const pending = view().stops[1]!.legs[0]!.id;
    const removed = editor().mutate({ kind: "deleteLeg", legId: pending });
    const outcomes = Promise.allSettled([added, removed]);
    hold.reject(new ApiError(400, "bad_request", "No such airport"));
    expect((await outcomes).map((o) => (o.status === "rejected" ? (o.reason as Error).message : "saved"))).toEqual([
      "No such airport",
      "That wasn't saved yet, so I couldn't change it. Try again.",
    ]);
    expect(api).toHaveBeenCalledTimes(1);
    expect(() => withRealIds({ kind: "setNights", nights: [{ stopId: "pending-stop-1", nights: 2 }] }, new Map())).toThrow();
    expect(withRealIds({ kind: "reorder", stopIds: ["tyo", "pending-stop-1"] }, new Map([["pending-stop-1", "st_4"]]))).toEqual({ kind: "reorder", stopIds: ["tyo", "st_4"] });
  });

  it("preview a new Stop from the city the search found, then take the server's", async () => {
    const sent = deferred<RouteView>();
    api.mockReturnValueOnce(sent.promise);
    const saved = editor().mutate({ kind: "addStop", body: { cityCode: "OSA", nights: 2, position: 1 }, city: OSAKA });
    await settle();
    expect(view().stops.map((s) => [s.city.name, s.arrive])).toEqual([["Tokyo", "2027-05-10"], ["Osaka", "2027-05-14"], ["Kyoto", "2027-05-16"]]);
    const server = answer(8, [TOKYO, stop("st_new", "OSA", "Osaka", 2), KYOTO]);
    sent.resolve(server);
    await saved;
    expect(view().stops.map((s) => s.id)).toEqual(["tyo", "st_new", "kyo"]);
  });

  it("preview a chosen Stay and roll it back when it can't be saved", async () => {
    const sent = deferred<RouteView>();
    api.mockReturnValueOnce(sent.promise);
    const saved = editor().mutate({ kind: "setStay", stopId: "kyo", hotel: INN, status: "chosen" });
    await settle();
    expect(view().stops[1]!.stays).toMatchObject([{ status: "chosen", hotel: { id: "h1" }, perPersonCadPerNight: 45 }]);
    expect(view().budget.perPerson.stay).toBe(3 * 45);
    sent.reject(new Error("Failed to fetch"));
    await expect(saved).rejects.toThrow();
    expect(view()).toEqual(loaded);
    expect(toast).toHaveBeenCalledWith("Failed to fetch", "error");
  });
});

describe("plans", () => {
  const library: StopLibrary[] = [{ stopId: "kyo", cityCode: "KYO", activities: [{ id: "a1", title: "Tea ceremony", planned: false } as StopLibrary["activities"][number]] }];

  it("share the Preview, in the Route and in the Stop's Ideas, and refresh the Idea lists too", async () => {
    qc.setQueryData(LIBRARY, library);
    qc.setQueryData(keys.tripActivities("t1"), []);
    const sent = deferred<RouteView>();
    api.mockReturnValueOnce(sent.promise);
    const saved = editor().mutate({ kind: "plan", stopId: "kyo", activity: { id: "a1", title: "Tea ceremony", costCad: 40 }, body: { day: 2 } });
    await settle();
    expect(view().stops[1]!.planned).toEqual([{ id: "a1", title: "Tea ceremony", costCad: 40, day: 2, startTime: null, durationMin: null }]);
    expect(qc.getQueryData<StopLibrary[]>(LIBRARY)![0]!.activities[0]!.planned).toBe(true);
    expect(calls()).toEqual([{ path: "/stops/kyo/plans/a1", method: "PUT", body: { day: 2 } }]);
    sent.resolve(answer(7, [TOKYO, { ...KYOTO, planned: [{ id: "a1", title: "Tea ceremony", costCad: 40, day: 2 }] }]));
    await saved;
    expect([stale(ROUTE), stale(LIBRARY), stale(keys.tripActivities("t1"))]).toEqual([false, true, true]);
  });

  it("roll back the Route and the Ideas on an error", async () => {
    qc.setQueryData(LIBRARY, library);
    api.mockRejectedValueOnce(new ApiError(400, "bad_request", "That activity is in a different city from this stop"));
    await expect(editor().mutate({ kind: "plan", stopId: "kyo", activity: { id: "a1", title: "Tea ceremony" } })).rejects.toThrow();
    expect(view()).toEqual(loaded);
    expect(qc.getQueryData(LIBRARY)).toEqual(library);
    expect(toast).toHaveBeenCalledWith("That activity is in a different city from this stop", "error");
  });

  it("wait their turn behind the Route's other edits, and need no loaded Route", async () => {
    const first = deferred<RouteView>();
    api.mockReturnValueOnce(first.promise).mockResolvedValueOnce(answer(8, [TOKYO, { ...KYOTO, nights: 5 }]));
    const a = editor().mutate({ kind: "setNights", nights: [{ stopId: "kyo", nights: 5 }] });
    const b = editor().mutate({ kind: "unplan", stopId: "kyo", activityId: "a1" });
    await settle();
    expect(api).toHaveBeenCalledTimes(1);
    first.resolve(answer(8, [TOKYO, { ...KYOTO, nights: 5 }]));
    await Promise.all([a, b]);
    expect(calls()[1]).toEqual({ path: "/stops/kyo/plans/a1", method: "DELETE", body: undefined });

    qc.removeQueries({ queryKey: ROUTE });
    api.mockResolvedValueOnce(loaded);
    await editor().mutate({ kind: "planDay", stopId: "kyo", activityId: "a1", body: { day: 1 } });
    expect(view()).toEqual(loaded);
  });
});
