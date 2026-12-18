import type { RouteView } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { askFirstReason, changePlanInput, CHANGE_TOOL_NAME, checkProposal, parseChangeInput, pastTense, type ProposalFacts } from "../src/services/assistant/proposals";
import { bookedLosses, inverseOf, legDraft, opsFor, stayDraft, StaleChange, type Op } from "../src/services/changesets/ops";
import { changeSummary, homeShift, undoVersion } from "../src/services/changesets/service";
import type { StoredChangeSet } from "../src/repositories/changesets";

// Pure helpers only: no database, so this file also runs without Docker.

const tokyo = { code: "TYO", name: "Tokyo", lat: 35.68, lon: 139.76, countryIso: "JP", countryName: "Japan", tz: "Asia/Tokyo" };
const osaka = { code: "OSA", name: "Osaka", lat: 34.69, lon: 135.5, countryIso: "JP", countryName: "Japan", tz: "Asia/Tokyo" };
const kyoto = { code: "KYO", name: "Kyoto", lat: 35.01, lon: 135.77, countryIso: "JP", countryName: "Japan", tz: "Asia/Tokyo" };

const leg = (id: string, status: string, number: string, departAt = "2027-05-13T08:00+09:00") => ({
  id,
  seq: 0,
  mode: "hsr",
  from: { kind: "station", id: "stn-tokyo", name: "Tokyo" },
  to: { kind: "station", id: "stn-shin-osaka", name: "Shin-Osaka" },
  operator: "JR",
  number,
  departAt,
  arriveAt: departAt.replace("08:00", "10:30"),
  status,
});

function makeView(opts: { osakaLeg?: string; hotel?: string; latestReturn?: string } = {}): RouteView {
  return {
    route: { id: "route-main", tripId: "asia-2027", name: "Main", tags: [], isCurrent: true, version: 7, createdAt: "2026-01-01" },
    trip: { id: "asia-2027", name: "Asia 2027", startDate: "2027-05-09", travellers: 2, ...(opts.latestReturn ? { latestReturn: opts.latestReturn } : {}) },
    role: "editor",
    stops: [
      {
        id: "stop-tyo",
        order: 0,
        nights: 4,
        arriveMode: "flight",
        arrive: "2027-05-09",
        depart: "2027-05-13",
        city: tokyo,
        country: { iso: "JP", name: "Japan" },
        planned: [
          { id: "act-sky", title: "Shibuya Sky", day: 2, startTime: "18:30", durationMin: 90 },
          { id: "act-sumo", title: "Sumo", day: 3, tags: ["must-do"] },
        ],
        legs: [],
        stays: [],
      },
      {
        id: "stop-osa",
        order: 1,
        nights: 3,
        arriveMode: "hsr",
        arrive: "2027-05-13",
        depart: "2027-05-16",
        city: osaka,
        country: { iso: "JP", name: "Japan" },
        planned: [],
        legs: [leg("leg-1", opts.osakaLeg ?? "idea", "Nozomi 1")],
        stays: opts.hotel ? [{ hotel: { id: "h-1", name: "Cross Hotel" }, status: opts.hotel, rooms: 1 }] : [],
      },
      {
        id: "stop-kyo",
        order: 2,
        nights: 2,
        arriveMode: "train",
        arrive: "2027-05-16",
        depart: "2027-05-18",
        city: kyoto,
        country: { iso: "JP", name: "Japan" },
        planned: [],
        legs: [],
        stays: [],
      },
    ],
    checks: { level: "ok", totalNights: 9, returnDate: "2027-05-18", checks: [], visa: [], events: [] },
    plannedCostCad: 0,
    budget: { travellers: 2, perPerson: { stay: 0, travel: 0, activities: 0, total: 0 }, group: { stay: 0, travel: 0, activities: 0, total: 0 }, missing: {} },
  } as unknown as RouteView;
}

const factsFor = (view: RouteView): ProposalFacts => ({
  view,
  activities: [
    { id: "act-sky", title: "Shibuya Sky", cityCode: "TYO", cityName: "Tokyo" },
    { id: "act-sumo", title: "Sumo", cityCode: "TYO", cityName: "Tokyo", tags: ["must-do"] },
    { id: "act-temple", title: "Fushimi Inari", cityCode: "KYO", cityName: "Kyoto" },
  ],
  cities: new Map([
    ["TYO", { code: "TYO", name: "Tokyo" }],
    ["OSA", { code: "OSA", name: "Osaka" }],
    ["KYO", { code: "KYO", name: "Kyoto" }],
    ["NRT", { code: "NRT", name: "Nara" }],
  ]),
  hubs: new Map(),
  hotels: new Map([
    ["h-1", { id: "h-1", name: "Cross Hotel", cityCode: "OSA" }],
    ["h-2", { id: "h-2", name: "Hotel Kansai", cityCode: "OSA" }],
  ]),
});

function check(change: unknown, view = makeView()) {
  const parsed = parseChangeInput({ changes: [change] });
  if ("error" in parsed) throw new Error(parsed.error);
  if (parsed.dropped.length) return { reason: parsed.dropped[0]!.reason };
  return checkProposal(parsed.items[0]!.proposal, factsFor(view));
}

function ok(change: unknown, view = makeView()) {
  const out = check(change, view);
  if ("reason" in out) throw new Error(out.reason);
  return out;
}

const ask = (changes: unknown[], view = makeView(), question = "Please change it") =>
  askFirstReason(
    changes.map((c) => ok(c, view)),
    factsFor(view),
    { currentRouteId: "route-main", question },
  );

describe("change_plan input", () => {
  it("is described to the model with every kind and a limit of 10", () => {
    expect(CHANGE_TOOL_NAME).toBe("change_plan");
    const schema = z.toJSONSchema(changePlanInput);
    for (const kind of ["remove_stop", "reorder_stops", "move_nights", "set_arrive_mode", "unplan_activity", "schedule_activity", "patch_leg", "remove_leg", "choose_stay", "add_note"]) {
      expect(JSON.stringify(schema)).toContain(kind);
    }
    const parsed = parseChangeInput({ changes: Array.from({ length: 12 }, () => ({ kind: "add_note", stopId: "stop-tyo", note: "x" })) });
    expect("error" in parsed ? 0 : parsed.items.length).toBe(10);
  });

  it("drops a change with a bad shape and says why", () => {
    expect(check({ kind: "schedule_activity", stopId: "stop-tyo", activityId: "act-sky", day: 2, startTime: "25:99" })).toHaveProperty("reason");
    expect(check({ kind: "reorder_stops", stopIds: [] })).toHaveProperty("reason");
  });
});

describe("checking the new kinds", () => {
  it("removes a stop, but only after asking", () => {
    const out = ok({ kind: "remove_stop", stopId: "stop-osa" });
    expect(out.summary).toBe("Remove Osaka (3 nights) from the route");
    expect(out.risk).toBe("It removes a stop.");
    expect(check({ kind: "remove_stop", stopId: "nope" })).toHaveProperty("reason");
  });

  it("reorders only with every stop listed once", () => {
    expect(ok({ kind: "reorder_stops", stopIds: ["stop-tyo", "stop-kyo", "stop-osa"] }).summary).toMatch(/^Move/);
    expect(check({ kind: "reorder_stops", stopIds: ["stop-tyo", "stop-kyo"] })).toHaveProperty("reason");
    expect(check({ kind: "reorder_stops", stopIds: ["stop-tyo", "stop-osa", "stop-kyo"] })).toHaveProperty("reason");
  });

  it("moves nights between two stops, keeping the trip's length", () => {
    expect(ok({ kind: "move_nights", fromStopId: "stop-tyo", toStopId: "stop-kyo", nights: 1 }).summary).toBe("Move 1 night from Tokyo to Kyoto");
    expect(check({ kind: "move_nights", fromStopId: "stop-kyo", toStopId: "stop-tyo", nights: 3 })).toHaveProperty("reason");
  });

  it("never changes or removes a booked ticket", () => {
    const booked = makeView({ osakaLeg: "booked" });
    expect((check({ kind: "remove_leg", legId: "leg-1" }, booked) as { reason: string }).reason).toMatch(/is booked/);
    expect((check({ kind: "patch_leg", legId: "leg-1", number: "Nozomi 3" }, booked) as { reason: string }).reason).toMatch(/is booked/);
    expect(ok({ kind: "remove_leg", legId: "leg-1" }).risk).toBeUndefined();
    expect(ok({ kind: "patch_leg", legId: "leg-1", number: "Nozomi 3" }, makeView({ osakaLeg: "held" })).risk).toBeTruthy();
  });

  it("asks before replacing a booked hotel, and only chooses hotels in the stop's city", () => {
    expect(ok({ kind: "choose_stay", stopId: "stop-osa", hotelId: "h-2" }).summary).toBe("Choose Hotel Kansai for Osaka");
    expect(ok({ kind: "choose_stay", stopId: "stop-osa", hotelId: "h-2" }, makeView({ hotel: "booked" })).risk).toBeTruthy();
    expect(check({ kind: "choose_stay", stopId: "stop-tyo", hotelId: "h-2" })).toHaveProperty("reason");
  });

  it("asks before taking a must-do off the plan", () => {
    expect(ok({ kind: "unplan_activity", stopId: "stop-tyo", activityId: "act-sky" }).risk).toBeUndefined();
    expect(ok({ kind: "unplan_activity", stopId: "stop-tyo", activityId: "act-sumo" }).risk).toBeTruthy();
    expect(check({ kind: "unplan_activity", stopId: "stop-osa", activityId: "act-sky" })).toHaveProperty("reason");
  });

  it("schedules a planned or new idea on a day of its stop", () => {
    expect(ok({ kind: "schedule_activity", stopId: "stop-tyo", activityId: "act-sky", day: 3, startTime: "19:00" }).change).toMatchObject({ day: 3, startTime: "19:00" });
    expect(check({ kind: "schedule_activity", stopId: "stop-tyo", activityId: "act-sky", day: 9 })).toHaveProperty("reason");
  });

  it("adds a note on top of the stop's notes, and sets how you get there", () => {
    expect(ok({ kind: "add_note", stopId: "stop-kyo", note: "Book the tea ceremony" }).summary).toBe('Add a note to Kyoto: "Book the tea ceremony"');
    expect(ok({ kind: "set_arrive_mode", stopId: "stop-kyo", arriveMode: "road" }).summary).toMatch(/^Change how you get to Kyoto: train → /);
  });

  it("words what was done in the past tense", () => {
    expect(pastTense("Add Kyoto for 2 nights after Osaka")).toBe("Added Kyoto for 2 nights after Osaka");
    expect(pastTense("Remove Osaka (3 nights) from the route")).toBe("Removed Osaka (3 nights) from the route");
    expect(pastTense("Move 1 night from Tokyo to Kyoto")).toBe("Moved 1 night from Tokyo to Kyoto");
    expect(pastTense("Choose Hotel Kansai for Osaka")).toBe("Chose Hotel Kansai for Osaka");
  });
});

describe("always ask first", () => {
  it("makes small changes straight away", () => {
    expect(ask([{ kind: "set_nights", stopId: "stop-kyo", nights: 3 }])).toBeNull();
    expect(ask([{ kind: "add_note", stopId: "stop-tyo", note: "Hi" }])).toBeNull();
  });

  it("asks for more than 5 changes, a risky one, or more than 3 nights removed", () => {
    expect(ask(Array.from({ length: 6 }, () => ({ kind: "add_note", stopId: "stop-tyo", note: "x" })))).toBe("That's 6 changes at once.");
    expect(ask([{ kind: "remove_stop", stopId: "stop-kyo" }])).toBe("It removes a stop.");
    expect(ask([{ kind: "set_nights", stopId: "stop-tyo", nights: 1 }, { kind: "set_nights", stopId: "stop-osa", nights: 2 }])).toBe("It removes 4 nights.");
    expect(ask([{ kind: "set_nights", stopId: "stop-tyo", nights: 2 }])).toBeNull();
  });

  it("asks when a booked ticket would be off its dates", () => {
    expect(ask([{ kind: "set_nights", stopId: "stop-tyo", nights: 5, moveBookings: true }], makeView({ osakaLeg: "booked" }))).toBe("It moves High-speed train JR Nozomi 1 off its booked dates.");
  });

  it("asks when home would be after the latest return date", () => {
    expect(ask([{ kind: "set_nights", stopId: "stop-kyo", nights: 4 }], makeView({ latestReturn: "2027-05-19" }))).toMatch(/after the latest return date/);
    expect(ask([{ kind: "set_nights", stopId: "stop-kyo", nights: 3 }], makeView({ latestReturn: "2027-05-19" }))).toBeNull();
  });

  it("asks when it changes a route the member didn't name", () => {
    const other = makeView();
    other.route = { ...other.route, id: "route-b", name: "Slow version", isCurrent: false };
    const changes = [ok({ kind: "add_note", stopId: "stop-tyo", note: "x" }, other)];
    expect(askFirstReason(changes, factsFor(other), { currentRouteId: "route-main", question: "Add a note" })).toBe('It changes the route "Slow version", not the current one.');
    expect(askFirstReason(changes, factsFor(other), { currentRouteId: "route-main", question: "Add a note on the slow version" })).toBeNull();
  });
});

describe("operations and their inverses", () => {
  const view = makeView({ hotel: "chosen" });

  it("turns changes into operations for the route as it stands", () => {
    expect(opsFor({ kind: "set_nights", stopId: "stop-kyo", nights: 3 }, view, "asia-2027")).toEqual([{ op: "patch_stop", stopId: "stop-kyo", fields: { nights: 3 } }]);
    expect(opsFor({ kind: "remove_leg", legId: "leg-1" }, view, "asia-2027")).toEqual([{ op: "delete_leg", legId: "leg-1" }]);
    expect(() => opsFor({ kind: "remove_stop", stopId: "gone" }, view, "asia-2027")).toThrow(StaleChange);
  });

  it("shapes a leg and a stay as Member actions take them", () => {
    const leg = { mode: "train" as const, from: { kind: "station" as const, id: "a" }, to: { kind: "station" as const, id: "b" }, operator: null, number: "G1", departAt: null, arriveAt: null, durationMin: null, priceCad: null, status: "booked" as const, freeCancelUntil: null };
    // Booking details only when there are some; a place among the legs only on a stop.
    expect(legDraft({ op: "add_leg", routeId: "r", stopId: "s", leg: { ...leg, bookingRef: "ABC", seat: null }, seq: 1 })).toEqual({ ...leg, bookingRef: "ABC", seq: 1 });
    expect(legDraft({ op: "add_leg", routeId: "r", stopId: null, leg, seq: 1 })).toEqual(leg);
    // A booking's dates only when it is booked.
    const stay = { rooms: 2, arrive: "2027-05-01", depart: "2027-05-03", freeCancelUntil: null };
    expect(stayDraft({ ...stay, status: "chosen" })).toEqual({ status: "chosen", rooms: 2 });
    expect(stayDraft({ ...stay, status: "booked" })).toEqual({ status: "booked", ...stay });
  });

  it("puts nights, notes, order and plans back as they were", () => {
    const nights: Op = { op: "patch_stop", stopId: "stop-kyo", fields: { nights: 3, notes: "x" } };
    expect(inverseOf(nights, view, view)).toEqual([{ op: "patch_stop", stopId: "stop-kyo", fields: { nights: 2, notes: "" } }]);
    const order: Op = { op: "order", routeId: "route-main", stopIds: ["stop-kyo", "stop-osa", "stop-tyo"] };
    expect(inverseOf(order, view, view)).toEqual([{ op: "order", routeId: "route-main", stopIds: ["stop-tyo", "stop-osa", "stop-kyo"] }]);
    expect(inverseOf({ op: "unplan", stopId: "stop-tyo", activityId: "act-sky" }, view, view)).toEqual([
      { op: "plan", stopId: "stop-tyo", activityId: "act-sky", when: { day: 2, startTime: "18:30", durationMin: 90 } },
    ]);
    expect(inverseOf({ op: "plan", stopId: "stop-kyo", activityId: "act-temple", when: { day: 1, startTime: null, durationMin: null } }, view, view)).toEqual([
      { op: "unplan", stopId: "stop-kyo", activityId: "act-temple" },
    ]);
  });

  it("brings a removed stop back whole: its tickets with their booking details, hotels and plans", () => {
    const privates = new Map([["leg-1", { bookingRef: "ABC123", seat: "7A" }]]);
    const [restore] = inverseOf({ op: "delete_stop", stopId: "stop-osa" }, view, null, { privates });
    expect(restore).toMatchObject({
      op: "restore_stop",
      position: 1,
      stop: { cityCode: "OSA", nights: 3, legs: [{ number: "Nozomi 1", bookingRef: "ABC123", seat: "7A" }], stays: [{ hotelId: "h-1", status: "chosen" }] },
    });
  });

  it("puts a changed ticket back field by field, and a removed one back in its place", () => {
    expect(inverseOf({ op: "patch_leg", legId: "leg-1", fields: { number: "Nozomi 3" } }, view, view)).toEqual([{ op: "patch_leg", legId: "leg-1", fields: { number: "Nozomi 1" } }]);
    expect(inverseOf({ op: "delete_leg", legId: "leg-1" }, view, view)).toMatchObject([{ op: "add_leg", stopId: "stop-osa", seq: 0, leg: { number: "Nozomi 1" } }]);
  });

  it("chooses the old hotel again when one is replaced", () => {
    const inv = inverseOf({ op: "set_stay", stopId: "stop-osa", hotelId: "h-2", stay: { status: "chosen", rooms: 1, arrive: null, depart: null, freeCancelUntil: null } }, view, view);
    expect(inv).toMatchObject([
      { op: "delete_stay", stopId: "stop-osa", hotelId: "h-2" },
      { op: "set_stay", hotelId: "h-1", stay: { status: "chosen" } },
    ]);
  });

  it("never deletes anything booked when undoing", () => {
    const booked = makeView({ osakaLeg: "booked", hotel: "booked" });
    expect(bookedLosses([{ op: "delete_stop", stopId: "stop-osa" }], booked)).toEqual(["JR Nozomi 1", "Cross Hotel"]);
    expect(bookedLosses([{ op: "delete_leg", legId: "leg-1" }], booked)).toEqual(["JR Nozomi 1"]);
    expect(bookedLosses([{ op: "delete_leg", legId: "leg-1" }], view)).toEqual([]);
  });
});

describe("change set summaries and undo order", () => {
  it("says when home moves", () => {
    expect(homeShift("2027-06-13", "2027-06-14")).toBe("You're now home on Jun 14, one day later.");
    expect(homeShift("2027-06-14", "2027-06-11")).toBe("You're now home on Jun 11, 3 days earlier.");
    expect(homeShift("2027-06-14", "2027-06-14")).toBeNull();
    const before = makeView();
    const after = makeView();
    after.checks = { ...after.checks, returnDate: "2027-05-20" };
    expect(changeSummary(["Added Nara for 2 nights after Kyoto"], before, after)).toBe("Added Nara for 2 nights after Kyoto. You're now home on May 20, 2 days later.");
    expect(changeSummary(["A", "B", "C", "D"], before, before)).toBe("A. B. And 2 more changes.");
  });

  it("lets the change before an undone one be undone next", () => {
    const cs = (id: string, before: number, after: number, undoneVersion: number | null = null) =>
      ({ id, routeId: "r", versionBefore: before, versionAfter: after, undoneAt: undoneVersion != null ? "2026-01-01" : null, undoneVersion }) as StoredChangeSet;
    const first = cs("a", 1, 3);
    expect(undoVersion(first, [first])).toBe(3);
    const second = cs("b", 3, 5);
    expect(undoVersion(first, [second, first])).toBe(3);
    const undone = cs("b", 3, 5, 7);
    expect(undoVersion(first, [undone, first])).toBe(7);
    // A change that didn't move the version (planning only) never chains.
    const planOnly = cs("c", 3, 3, 3);
    expect(undoVersion(first, [planOnly, first])).toBe(3);
  });
});
