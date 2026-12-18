import { describe, expect, it } from "vitest";
import { AppError } from "../src/errors";
import {
  arriveModeAfterDelete,
  arriveModeAfterPatch,
  checkAlsoNights,
  checkNights,
  nextHomeSeq,
  placeLeg,
  placeStop,
  reorderStops,
  stayWrite,
} from "../src/services/trip-ops/route-plans";

// No database needed: what a route-structure write stores, worked out from the route as it is.

const stops = [{ id: "a" }, { id: "b" }, { id: "c" }];
const leg = (id: string, seq: number, mode = "hsr") => ({ id, seq, mode });

const refusal = (run: () => unknown): AppError => {
  try {
    run();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("Expected a refusal");
};

describe("where a new stop goes", () => {
  it("appends when no position is given", () => {
    expect(placeStop(stops, "new")).toEqual({
      order: 3,
      orders: [
        { id: "a", order: 0 },
        { id: "b", order: 1 },
        { id: "c", order: 2 },
        { id: "new", order: 3 },
      ],
    });
  });

  it("inserts at the position and moves the rest along", () => {
    const placed = placeStop(stops, "new", 1);
    expect(placed.order).toBe(1);
    expect(placed.orders.map((o) => o.id)).toEqual(["a", "new", "b", "c"]);
  });

  it("clamps a position past the end", () => {
    expect(placeStop(stops, "new", 99).order).toBe(3);
  });

  it("starts an empty route at zero", () => {
    expect(placeStop([], "new")).toEqual({ order: 0, orders: [{ id: "new", order: 0 }] });
  });

  it("only trades nights with stops already on the route", () => {
    expect(() => checkAlsoNights(stops, [{ stopId: "a" }, { stopId: "c" }])).not.toThrow();
    expect(refusal(() => checkAlsoNights(stops, [{ stopId: "nope" }]))).toMatchObject({ status: 400, message: "alsoNights must name stops already on this route" });
  });
});

describe("reordering and nights", () => {
  it("takes a new order that lists every stop once", () => {
    expect(reorderStops(stops, ["c", "a", "b"])).toEqual([
      { id: "c", order: 0 },
      { id: "a", order: 1 },
      { id: "b", order: 2 },
    ]);
  });

  it.each([
    ["a stop missing", ["a", "b"]],
    ["a stop twice", ["a", "b", "b"]],
    ["a stop from elsewhere", ["a", "b", "x"]],
    ["an extra stop", ["a", "b", "c", "x"]],
  ])("refuses an order with %s", (_what, ids) => {
    expect(refusal(() => reorderStops(stops, ids))).toMatchObject({ status: 400, message: "stopIds must list every stop in the route exactly once" });
  });

  it("sets nights for some of the stops, each listed once", () => {
    expect(() => checkNights(stops, [{ stopId: "b" }])).not.toThrow();
    expect(refusal(() => checkNights(stops, [{ stopId: "b" }, { stopId: "b" }])).status).toBe(400);
    expect(refusal(() => checkNights(stops, [{ stopId: "x" }])).status).toBe(400);
  });
});

describe("where a new leg goes", () => {
  it("appends, and the stop arrives the way its last leg does", () => {
    expect(placeLeg({ arriveMode: "flight", legs: [leg("l0", 0, "flight")] }, { mode: "hsr" })).toEqual({ seq: 1, arriveMode: "hsr", shift: [] });
  });

  it("is the first leg of a stop that has none", () => {
    expect(placeLeg({ arriveMode: "flight", legs: [] }, { mode: "boat" })).toEqual({ seq: 0, arriveMode: "boat", shift: [] });
  });

  it("put in the middle, shifts the legs after it and leaves the arrive mode alone", () => {
    const placed = placeLeg({ arriveMode: "train", legs: [leg("l0", 0, "flight"), leg("l1", 1, "train")] }, { mode: "road", seq: 1 });
    expect(placed).toEqual({ seq: 1, arriveMode: "train", shift: [{ legId: "l1", seq: 2 }] });
  });

  it("counts a maglev as a train for the stop's arrive mode", () => {
    expect(placeLeg({ arriveMode: "flight", legs: [] }, { mode: "maglev" }).arriveMode).toBe("train");
  });

  it("numbers tickets home after the ones already there", () => {
    expect(nextHomeSeq([])).toBe(0);
    expect(nextHomeSeq([leg("h0", 0), leg("h1", 3)])).toBe(4);
  });
});

describe("the stop's arrive mode when a leg changes", () => {
  const legs = [leg("l0", 0, "flight"), leg("l1", 1, "hsr")];

  it("follows the last leg's new mode", () => {
    expect(arriveModeAfterPatch(legs, "l1", { mode: "boat" })).toBe("boat");
  });

  it("is left alone when an earlier leg changes", () => {
    expect(arriveModeAfterPatch(legs, "l0", { mode: "boat" })).toBeNull();
  });

  it("follows a leg moved to the end", () => {
    expect(arriveModeAfterPatch(legs, "l0", { seq: 1 })).toBe("flight");
  });

  it("falls back to the leg before when the last one is deleted", () => {
    expect(arriveModeAfterDelete(legs, "l1")).toBe("flight");
    expect(arriveModeAfterDelete(legs, "l0")).toBe("hsr");
    expect(arriveModeAfterDelete([leg("only", 0)], "only")).toBeNull();
  });
});

describe("what a stay stores", () => {
  const stop = { arrive: "2027-05-10", depart: "2027-05-13" };

  it("keeps no dates for a shortlisted or chosen hotel", () => {
    expect(stayWrite(stop, undefined, { status: "shortlist", arrive: "2027-05-10", depart: "2027-05-12", freeCancelUntil: "2027-05-01" })).toEqual({
      status: "shortlist",
      rooms: null,
      arrive: null,
      depart: null,
      freeCancelUntil: null,
    });
    expect(stayWrite(stop, undefined, { status: "chosen", rooms: 2 })).toMatchObject({ rooms: 2, arrive: null, depart: null });
  });

  it("books for the stop's dates when none are given", () => {
    expect(stayWrite(stop, undefined, { status: "booked" })).toMatchObject({ arrive: "2027-05-10", depart: "2027-05-13", freeCancelUntil: null });
  });

  it("keeps a booking's own dates and free-cancellation day when it is saved again", () => {
    const booked = { arrive: "2027-05-11", depart: "2027-05-12", freeCancelUntil: "2027-05-01" };
    expect(stayWrite(stop, booked, { status: "booked", rooms: 3 })).toEqual({ status: "booked", rooms: 3, arrive: "2027-05-11", depart: "2027-05-12", freeCancelUntil: "2027-05-01" });
  });

  it("takes the dates given over the ones it had, and null clears free cancellation", () => {
    const booked = { arrive: "2027-05-11", depart: "2027-05-12", freeCancelUntil: "2027-05-01" };
    expect(stayWrite(stop, booked, { status: "booked", arrive: "2027-05-10", freeCancelUntil: null })).toMatchObject({ arrive: "2027-05-10", depart: "2027-05-12", freeCancelUntil: null });
  });

  it("refuses a booking that checks out before it checks in", () => {
    expect(refusal(() => stayWrite(stop, undefined, { status: "booked", arrive: "2027-05-14" }))).toMatchObject({ status: 400, message: "Check-out has to be after check-in" });
  });
});
