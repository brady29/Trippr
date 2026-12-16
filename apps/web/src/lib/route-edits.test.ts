import type { AssistantProposal, AssistantThread } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { keysAfter, mapHref, nodeId, targetLink, withProposal } from "./assistant";
import { hubCode, hubKindFor, navActive } from "./hubs";
import { inboxGroups, suggestionFacts } from "./inbox";
import { changeBar, dragOrder, moveLabel, nightsInverse, pushUndo, stepOrder } from "./route-edits";
import { plannedDay, whenText } from "./when";

const stops = [
  { id: "a", nights: 3, city: { name: "Tokyo" } },
  { id: "b", nights: 2, city: { name: "Kyoto" } },
  { id: "c", nights: 4, city: { name: "Osaka" } },
] as never[];

describe("route edits", () => {
  it("names a move by where the stop ends up", () => {
    expect(moveLabel(stops, ["b", "a", "c"], "b")).toBe("Moved Kyoto to the start");
    expect(moveLabel(stops, ["a", "c", "b"], "b")).toBe("Moved Kyoto after Osaka");
  });

  it("works out drag and step orders, and refuses steps off either end", () => {
    expect(dragOrder(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
    expect(dragOrder(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(dragOrder(["a", "b"], "x", "a")).toEqual(["a", "b"]);
    expect(stepOrder(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(stepOrder(["a", "b", "c"], 2, 1)).toBeNull();
    expect(stepOrder(["a", "b", "c"], 0, -1)).toBeNull();
  });

  it("undoes a nights change with the nights from before", () => {
    expect(nightsInverse(stops, [{ stopId: "b" }, { stopId: "c" }])).toEqual([
      { stopId: "b", nights: 2 },
      { stopId: "c", nights: 4 },
    ]);
    expect(() => nightsInverse(stops, [{ stopId: "zz" }])).toThrow();
  });

  it("says when changes are waiting for the connection before anything else", () => {
    expect(changeBar({ paused: true, notice: "Moved Kyoto", undoable: 2 })).toMatchObject({ canUndo: false, message: expect.stringMatching(/back online/) });
    expect(changeBar({ paused: false, notice: "Moved Kyoto", undoable: 1 })).toEqual({ message: "Moved Kyoto", canUndo: true });
    expect(changeBar({ paused: false, notice: "Removed Osaka", undoable: 0 })!.canUndo).toBe(false);
    expect(changeBar({ paused: false, notice: null, undoable: 3 })).toBeNull();
  });

  it("keeps the last twenty edits to undo", () => {
    let stack: number[] = [];
    for (let i = 0; i < 25; i++) stack = pushUndo(stack, i);
    expect(stack).toHaveLength(20);
    expect(stack[0]).toBe(5);
  });
});

describe("assistant helpers", () => {
  it("links references to the map and applied suggestions to where they show", () => {
    expect(nodeId({ kind: "activity", id: "act-1" })).toBe("act:act-1");
    expect(mapHref("t1", ["stop:s 1", "city:TYO"])).toBe("/trips/t1/map?focus=stop%3As%201,city%3ATYO");
    expect(targetLink("t1", { kind: "itinerary", routeId: "r 1" })).toEqual({ href: "/trips/t1/itinerary?route=r%201", label: "See the itinerary" });
    expect(targetLink("t1", { kind: "map", focus: ["city:TYO"] }).label).toBe("Show on map");
  });

  it("replaces one suggestion in the thread and leaves the rest", () => {
    const p = (id: string, status: AssistantProposal["status"]) => ({ id, status, kind: "add_stop" }) as AssistantProposal;
    const thread = { turns: [{ role: "assistant", text: "", at: "", proposals: [p("x", "open"), p("y", "open")] }, { role: "user", text: "hi", at: "" }] } as AssistantThread;
    const next = withProposal(thread, p("y", "applied"))!;
    expect(next.turns[0]!.proposals!.map((q) => q.status)).toEqual(["open", "applied"]);
    expect(next.turns[1]).toBe(thread.turns[1]);
    expect(withProposal(undefined, p("y", "applied"))).toBeUndefined();
  });

  it("refreshes what each kind of suggestion can change", () => {
    expect(keysAfter("t1", { kind: "add_activity" })).toContainEqual(["trip-activities"]);
    expect(keysAfter("t1", { kind: "add_stop" })).toContainEqual(["bookings"]);
    expect(keysAfter("t1", { kind: "add_stop" })).toContainEqual(["trip", "t1"]);
  });
});

describe("small text helpers", () => {
  it("says when an activity happens", () => {
    expect(whenText({ on: "2027-05-03" })).toBe("On May 3");
    expect(whenText({ from: "2027-05-01", to: "2027-05-05" })).toBe("May 1 to May 5");
    expect(whenText({ weekdays: [6, 0] })).toBe("Usually Sat, Sun");
    expect(whenText(null)).toBeNull();
  });

  it("finds the itinerary day an activity is planned on", () => {
    const itinerary = { days: [{ index: 1, date: "2027-05-01", items: [] }, { index: 2, date: "2027-05-02", items: [{ activityId: "act-1" }] }] } as never;
    expect(plannedDay(itinerary, "act-1")).toMatch(/^Day 2, /);
    expect(plannedDay(itinerary, "nope")).toBeNull();
    expect(plannedDay(null, "act-1")).toBeNull();
  });

  it("picks hubs and short codes for leg ends, and highlights the right menu item", () => {
    expect(hubKindFor("flight")).toBe("airport");
    expect(hubKindFor("hsr")).toBe("station");
    expect(hubKindFor("boat")).toBeUndefined();
    expect(hubCode({ kind: "airport", id: "HND", code: null, name: "Haneda" } as never)).toBe("HND");
    expect(hubCode({ kind: "station", id: "stn-1", code: null, name: "Kyoto Station" } as never)).toBe("Kyoto Station");
    expect(navActive("/trips/t/routes/r1", "/trips/t", "routes")).toBe(true);
    expect(navActive("/trips/t/routesX", "/trips/t", "routes")).toBe(false);
  });
});

describe("inbox text", () => {
  it("lists a ticket's facts, hiding the reference and seat from those who can't see them", () => {
    const leg = { kind: "leg", mode: "hsr", operator: "China Railway", number: "G87", departAt: null, arriveAt: null, pricePerPersonCad: 110.4, bookingRef: "E123", seat: "07A" } as never;
    expect(suggestionFacts(leg, true)).toEqual(["High-speed train", "China Railway G87", "$110 pp", "Ref E123", "Seat 07A"]);
    expect(suggestionFacts(leg, false)).toEqual(["High-speed train", "China Railway G87", "$110 pp"]);
    const stay = { kind: "stay", areaName: "Gion", checkIn: "2027-05-01", checkOut: "2027-05-03", rooms: 2, perNightCad: 180, bookingRef: null } as never;
    expect(suggestionFacts(stay, true)).toEqual(["Gion", "2027-05-01 → 2027-05-03", "2 rooms", "$180 a room a night"]);
    expect(suggestionFacts({ kind: "activity", tags: [], costCad: null } as never, true)).toEqual([]);
  });

  it("groups what still needs someone apart from what's done", () => {
    const item = (status: string) => ({ status }) as never;
    const g = inboxGroups([item("pending"), item("applied"), item("failed"), item("dismissed"), item("applied")]);
    expect(g.waiting).toHaveLength(2);
    expect(g.done).toHaveLength(3);
    expect(g.added).toBe(2);
  });
});
