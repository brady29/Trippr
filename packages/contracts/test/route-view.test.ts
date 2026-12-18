import { describeAnchors, nextToBook } from "@gadaboo/rules";
import { describe, expect, it } from "vitest";
import { applyEdit, arriveModeFor, deriveRoute, isPendingId, legLabel, type City, type Hub, type Leg, type RouteDraft, type RouteView, type StopDraft, type StopStay } from "../src";

const hub = (id: string, name: string, cityName: string, lat: number, lon: number): Hub => ({
  kind: "airport",
  id,
  name,
  lat,
  lon,
  cityCode: id,
  cityName,
});
const HND = hub("HND", "Tokyo Haneda", "Tokyo", 35.55, 139.78);
const ITM = hub("ITM", "Osaka Itami", "Osaka", 34.79, 135.44);
const KIX = hub("KIX", "Kansai", "Osaka", 34.43, 135.24);
const ICN = hub("ICN", "Seoul Incheon", "Seoul", 37.46, 126.44);

const JAPAN = { iso: "JP", name: "Japan", visaRule: { visaFreeDays: 90 } };
const KOREA = { iso: "KR", name: "South Korea", visaRule: { visaFreeDays: 90 } };

const stop = (id: string, code: string, name: string, lat: number, lon: number, country: typeof JAPAN, nights: number, extra: Partial<StopDraft> = {}): StopDraft => ({
  id,
  nights,
  arriveMode: "flight",
  stayCadPerNight: 50,
  arriveCostCad: 100,
  city: { code, name, lat, lon, countryIso: country.iso, countryName: country.name },
  country,
  planned: [],
  legs: [],
  stays: [],
  ...extra,
});

/** A booked flight into Kyoto that leaves the day before Kyoto's arrival (May 14), so no check yet. */
const AC123: Leg = { id: "leg-ac", seq: 0, mode: "flight", from: HND, to: ITM, operator: "AC", number: "123", departAt: "2027-05-13T21:00+09:00", status: "booked", priceCad: 300 };
/** An idea with no ticket number, on the wrong day for Seoul. */
const TO_SEOUL: Leg = { id: "leg-icn", seq: 0, mode: "flight", from: KIX, to: ICN, departAt: "2027-05-25T09:00+09:00", status: "idea" };

const draft: RouteDraft = {
  route: { id: "r1", tripId: "t1", name: "Main", tags: [], isCurrent: true, version: 7, createdAt: "2026-01-01T00:00:00Z" },
  trip: { id: "t1", name: "Asia", startDate: "2027-05-10", travellers: 2 },
  role: "owner",
  stops: [
    stop("tyo", "TYO", "Tokyo", 35.68, 139.69, JAPAN, 4),
    stop("kyo", "KYO", "Kyoto", 35.01, 135.77, JAPAN, 3, {
      legs: [AC123],
      stays: [
        {
          status: "chosen",
          rooms: 1,
          hotel: { id: "h1", name: "Ryokan", url: null, priceCadPerNight: 240, priceBasis: "room", sleeps: 2, areaId: "a1", areaName: "Gion", lat: 35, lon: 135.77 },
          perPersonCadPerNight: 120,
        },
      ],
      planned: [{ id: "act-1", title: "Tea ceremony", costCad: 40 }],
    }),
    stop("sel", "SEL", "Seoul", 37.57, 126.98, KOREA, 3, { legs: [TO_SEOUL] }),
  ],
  homeLegs: [],
};

const RYOKAN = draft.stops[1]!.stays[0]!.hotel;
const INN: StopStay["hotel"] = { id: "h2", name: "Inn", url: null, priceCadPerNight: 90, priceBasis: "room", sleeps: 2, areaId: "a1", areaName: "Gion", lat: 35, lon: 135.7 };
const OSAKA: City = { code: "OSA", name: "Osaka", lat: 34.69, lon: 135.5, countryIso: "JP", countryName: "Japan" };
const TAIPEI: City = { code: "TPE", name: "Taipei", lat: 25.03, lon: 121.56, countryIso: "TW", countryName: "Taiwan" };

const HOME_CHECK = "Flight Seoul Incheon → Tokyo Haneda departs May 22";

const derived = deriveRoute(draft);
const view = derived.view;
const ids = (v: RouteView) => v.stops.map((s) => s.id);
const dates = (v: RouteView) => v.stops.map((s) => [s.id, s.order, s.arrive, s.depart]);
const titles = (v: RouteView) => v.checks.checks.map((c) => c.title);

describe("deriveRoute", () => {
  it("works out dates in route order, with order equal to the index", () => {
    expect(dates(view)).toEqual([
      ["tyo", 0, "2027-05-10", "2027-05-14"],
      ["kyo", 1, "2027-05-14", "2027-05-17"],
      ["sel", 2, "2027-05-17", "2027-05-20"],
    ]);
    expect(view.checks).toMatchObject({ totalNights: 10, returnDate: "2027-05-20" });
  });

  it("changes nothing when run again on its own output, Check titles included", () => {
    const again = deriveRoute(view);
    expect(again.view).toEqual(view);
    expect(titles(again.view)).toEqual(titles(view));
    expect(deriveRoute(deriveRoute(again.view).view).view).toEqual(view);
  });

  it("ignores the worked-out fields of a view it is given", () => {
    const stale: RouteView = {
      ...view,
      stops: view.stops.map((s) => ({ ...s, order: 9, arrive: "2000-01-01", depart: "2000-01-02" })),
      checks: { ...view.checks, checks: [] },
      plannedCostCad: 999,
    };
    expect(deriveRoute(stale).view).toEqual(view);
  });

  it("gives every Leg one label, in Check titles and in the rules' stops", () => {
    // Four more nights in Tokyo: the booked flight now leaves three days before Kyoto.
    const moved = applyEdit(view, { kind: "setNights", nights: [{ stopId: "tyo", nights: 6 }] });
    expect(titles(moved)).toContain("Flight AC 123 into Kyoto departs May 13");
    const { rules } = deriveRoute(moved);
    expect(rules.stops[1]!.legs![0]!.label).toBe("Flight AC 123");
    expect(describeAnchors(rules.startDate, rules.stops, rules.home).anchors[0]).toMatchObject({ label: "Flight AC 123" });
  });

  it("names a Leg with no number by where it goes, never a bare mode word", () => {
    expect(legLabel(TO_SEOUL)).toBe("Flight Kansai → Seoul Incheon");
    expect(titles(view)).toContain("Flight Kansai → Seoul Incheon into Seoul departs May 25");
    expect(derived.rules.stops[2]!.legs![0]!.label).toBe("Flight Kansai → Seoul Incheon");
    expect(legLabel({ ...TO_SEOUL, operator: "KE" })).toBe("Flight KE");
    expect(legLabel({ ...AC123, mode: "hsr", operator: "Nozomi", number: "1" })).toBe("High-speed train Nozomi 1");
  });

  it("hands the rules each Stop with how it is reached and its view", () => {
    expect(derived.rules).toMatchObject({ startDate: "2027-05-10", latestReturn: null, home: [] });
    expect(derived.rules.stops.map((s) => [s.id, s.arriveMode, s.view])).toEqual(view.stops.map((s) => [s.id, "flight", s]));
    const items = nextToBook({ startDate: derived.rules.startDate, stops: derived.rules.stops, home: derived.rules.home });
    expect(items.length).toBeGreaterThan(0);
  });

  it("lets a chosen hotel's price and priced legs beat the estimates, in the budget and the estimate", () => {
    // Kyoto: 3 nights at 120 (not 50); the flight at 300 (not 100). Tokyo and Seoul keep their estimates.
    expect(view.budget.perPerson).toMatchObject({ stay: 4 * 50 + 3 * 120 + 3 * 50, travel: 100 + 300 + 100, activities: 40 });
    expect(view.plannedCostCad).toBe(40);
    const kyoto = view.estimate.stops.find((s) => s.id === "kyo")!;
    expect(kyoto).toMatchObject({ stay: 360, travel: 300, stayKnown: true, travelKnown: true });
  });

  it("changes only the estimate for another comfort style", () => {
    const comfy = deriveRoute(draft, { style: { stay: 5, food: 5 } }).view;
    expect(comfy.estimate.perPerson.total).toBeGreaterThan(view.estimate.perPerson.total);
    expect(comfy.estimate.style).toMatchObject({ stay: 5, food: 5, activities: 3, flight: 1 });
    const { estimate: _a, ...rest } = comfy;
    const { estimate: _b, ...same } = view;
    expect(rest).toEqual(same);
  });
});

describe("applyEdit", () => {
  it("reorders a view with stale dates and works out every date and position again", () => {
    const stale: RouteView = { ...view, stops: view.stops.map((s) => ({ ...s, order: 5, arrive: "1999-01-01", depart: "1999-01-01" })) };
    const next = applyEdit(stale, { kind: "reorder", stopIds: ["kyo", "tyo", "sel"] });
    expect(dates(next)).toEqual([
      ["kyo", 0, "2027-05-10", "2027-05-13"],
      ["tyo", 1, "2027-05-13", "2027-05-17"],
      ["sel", 2, "2027-05-17", "2027-05-20"],
    ]);
    expect(next.route.version).toBe(view.route.version);
  });

  it("keeps every Stop when a reorder misses one, repeats one or names an unknown one", () => {
    for (const stopIds of [["kyo", "tyo"], ["kyo", "tyo", "nope"], ["kyo", "tyo", "sel", "nope"], ["kyo", "kyo", "sel"]]) {
      const next = applyEdit(view, { kind: "reorder", stopIds });
      expect(ids(next)).toEqual(["tyo", "kyo", "sel"]);
      expect(next).toEqual(view);
    }
  });

  it("leaves the view as it was for an edit naming an unknown Stop", () => {
    expect(applyEdit(view, { kind: "deleteStop", stopId: "nope" })).toEqual(view);
    expect(applyEdit(view, { kind: "patchStop", stopId: "nope", body: { nights: 9 } })).toEqual(view);
    expect(applyEdit(view, { kind: "setNights", nights: [{ stopId: "nope", nights: 9 }] })).toEqual(view);
    expect(applyEdit(view, { kind: "unplan", stopId: "nope", activityId: "act-1" })).toEqual(view);
    expect(applyEdit(view, { kind: "planDay", stopId: "kyo", activityId: "nope", body: { day: 2 } })).toEqual(view);
    expect(applyEdit(view, { kind: "addLeg", stopId: "nope", body: { mode: "flight", from: HND, to: ICN } })).toEqual(view);
    expect(applyEdit(view, { kind: "patchLeg", legId: "nope", body: { number: "9" } })).toEqual(view);
    expect(applyEdit(view, { kind: "deleteLeg", legId: "nope" })).toEqual(view);
    expect(applyEdit(view, { kind: "setStay", stopId: "nope", hotel: INN, status: "chosen" })).toEqual(view);
    expect(applyEdit(view, { kind: "removeStay", stopId: "kyo", hotelId: "nope" })).toEqual(view);
  });

  it("shows nothing for a new Stop without its city, or with a trade naming an unknown Stop", () => {
    expect(applyEdit(view, { kind: "addStop", body: { cityCode: "OSA", nights: 2 } })).toEqual(view);
    expect(applyEdit(view, { kind: "addStop", body: { cityCode: "OSA" }, city: { ...OSAKA, code: "XXX" } })).toEqual(view);
    expect(applyEdit(view, { kind: "addStop", body: { cityCode: "OSA", alsoNights: [{ stopId: "nope", nights: 1 }] }, city: OSAKA })).toEqual(view);
  });

  it("previews a new Stop under a pending id, with its country from another Stop there and the trade applied", () => {
    const next = applyEdit(view, { kind: "addStop", body: { cityCode: "OSA", nights: 2, position: 2, arriveMode: "hsr", alsoNights: [{ stopId: "tyo", nights: 2 }] }, city: OSAKA });
    const added = next.stops[2]!;
    expect(isPendingId(added.id)).toBe(true);
    expect(isPendingId("kyo")).toBe(false);
    expect(added).toMatchObject({ nights: 2, arriveMode: "hsr", city: OSAKA, country: JAPAN, planned: [], legs: [], stays: [], stayCadPerNight: null });
    // Tokyo gave up two nights for it, so Seoul's dates stay where they were.
    expect(dates(next)).toEqual([
      ["tyo", 0, "2027-05-10", "2027-05-12"],
      ["kyo", 1, "2027-05-12", "2027-05-15"],
      [added.id, 2, "2027-05-15", "2027-05-17"],
      ["sel", 3, "2027-05-17", "2027-05-20"],
    ]);
    // Defaults as the server's: two nights, by air, at the end. A second new Stop gets a pending id of its own.
    const again = applyEdit(next, { kind: "addStop", body: { cityCode: "OSA" }, city: OSAKA });
    expect(again.stops.at(-1)).toMatchObject({ nights: 2, arriveMode: "flight" });
    expect(new Set(ids(again)).size).toBe(5);
  });

  it("previews a Stop in a country new to the Route without the visa rule only the server has", () => {
    const next = applyEdit(view, { kind: "addStop", body: { cityCode: "TPE", nights: 3 }, city: TAIPEI });
    expect(next.stops.at(-1)).toMatchObject({ country: { iso: "TW", name: "Taiwan", visaRule: null }, arrive: "2027-05-20", depart: "2027-05-23" });
    expect(next.checks).toMatchObject({ totalNights: 13, returnDate: "2027-05-23" });
  });

  it("adds a Leg last in its Stop's chain, which decides how the Stop is reached", () => {
    const next = applyEdit(view, { kind: "addLeg", stopId: "kyo", body: { mode: "maglev", from: ITM, to: KIX, number: "M1", priceCad: 20, status: "booked" } });
    const kyoto = next.stops[1]!;
    expect(kyoto.arriveMode).toBe("train");
    expect(kyoto.legs.map((l) => [l.seq, l.mode])).toEqual([[0, "flight"], [1, "maglev"]]);
    expect(kyoto.legs[1]).toMatchObject({ from: ITM, to: KIX, operator: null, number: "M1", departAt: null, status: "booked", source: "added by a traveller" });
    expect(isPendingId(kyoto.legs[1]!.id)).toBe(true);
    // Both tickets are known money now.
    expect(next.budget.perPerson.travel).toBe(view.budget.perPerson.travel + 20);
    expect(arriveModeFor("maglev")).toBe("train");
    expect(arriveModeFor("boat")).toBe("boat");
  });

  it("puts a Leg earlier in the chain by moving the later ones along, and leaves how the Stop is reached", () => {
    const next = applyEdit(view, { kind: "addLeg", stopId: "kyo", body: { mode: "train", from: HND, to: ITM, seq: 0 } });
    expect(next.stops[1]!.legs.map((l) => [l.seq, l.mode, l.status])).toEqual([[0, "train", "idea"], [1, "flight", "booked"]]);
    expect(next.stops[1]!.arriveMode).toBe("flight");
  });

  it("shows a new Leg's label in the Checks at once", () => {
    // A booked flight into Seoul on the wrong day, with no number: named by where it goes.
    const next = applyEdit(view, { kind: "addLeg", stopId: "sel", body: { mode: "flight", from: ITM, to: ICN, departAt: "2027-05-30T09:00+09:00", status: "booked" } });
    expect(titles(next)).toContainEqual(expect.stringMatching(/^Flight Osaka Itami → Seoul Incheon into Seoul departs May 30/));
  });

  it("adds, changes and removes a Leg home", () => {
    const home = applyEdit(view, { kind: "addHomeLeg", body: { mode: "flight", from: ICN, to: HND, departAt: "2027-05-22T10:00+09:00", status: "booked", seq: 7 } });
    expect(home.homeLegs).toHaveLength(1);
    expect(home.homeLegs[0]).toMatchObject({ seq: 0, mode: "flight", status: "booked" });
    // It leaves two days after the plan does: the Checks say so at once.
    expect(titles(home).filter((t) => !titles(view).includes(t))).toEqual([HOME_CHECK]);
    const id = home.homeLegs[0]!.id;
    const second = applyEdit(home, { kind: "addHomeLeg", body: { mode: "train", from: HND, to: ITM } });
    expect(second.homeLegs.map((l) => l.seq)).toEqual([0, 1]);
    expect(new Set(second.homeLegs.map((l) => l.id)).size).toBe(2);
    const idea = applyEdit(home, { kind: "patchLeg", legId: id, body: { status: "idea", departAt: null } });
    expect(idea.homeLegs[0]).toMatchObject({ status: "idea", departAt: null, mode: "flight" });
    expect(titles(idea)).not.toContain(HOME_CHECK);
    expect(applyEdit(home, { kind: "deleteLeg", legId: id })).toEqual(view);
  });

  it("changes a Leg: absent fields keep their value, null clears them, and a new price is the group's own", () => {
    const snap = applyEdit(view, { kind: "patchLeg", legId: "leg-icn", body: {} });
    const withFare: RouteView = {
      ...snap,
      stops: snap.stops.map((s) => (s.id === "sel" ? { ...s, legs: s.legs.map((l) => ({ ...l, priceCad: 200, priceAsOf: "2027-01-01", priceSource: "fares" })) } : s)),
    };
    const same = applyEdit(withFare, { kind: "patchLeg", legId: "leg-icn", body: { priceCad: 200, operator: "KE", number: "702" } });
    expect(same.stops[2]!.legs[0]).toMatchObject({ operator: "KE", number: "702", priceCad: 200, priceSource: "fares", departAt: "2027-05-25T09:00+09:00" });
    const repriced = applyEdit(withFare, { kind: "patchLeg", legId: "leg-icn", body: { priceCad: 180, departAt: null, from: ITM } });
    expect(repriced.stops[2]!.legs[0]).toMatchObject({ priceCad: 180, priceAsOf: null, priceSource: null, departAt: null, from: ITM, to: ICN });
    // With no departure, the wrong-day Check goes.
    expect(titles(repriced)).not.toContainEqual(expect.stringContaining("into Seoul departs"));
  });

  it("lets the last Leg's new mode decide how the Stop is reached, and a removed Leg hand that back", () => {
    const byTrain = applyEdit(view, { kind: "patchLeg", legId: "leg-ac", body: { mode: "hsr" } });
    expect(byTrain.stops[1]).toMatchObject({ arriveMode: "hsr" });
    const two = applyEdit(byTrain, { kind: "addLeg", stopId: "kyo", body: { mode: "boat", from: ITM, to: KIX } });
    expect(two.stops[1]!.arriveMode).toBe("boat");
    // Moving the first ticket to the end makes it the last.
    const moved = applyEdit(two, { kind: "patchLeg", legId: "leg-ac", body: { seq: 5 } });
    expect(moved.stops[1]!.legs.map((l) => l.mode)).toEqual(["boat", "hsr"]);
    expect(moved.stops[1]!.arriveMode).toBe("hsr");
    const pending = two.stops[1]!.legs[1]!.id;
    expect(applyEdit(two, { kind: "deleteLeg", legId: pending }).stops[1]).toMatchObject({ arriveMode: "hsr", legs: [{ id: "leg-ac" }] });
    // With no Leg left, the Stop keeps the way of arriving it had.
    const none = applyEdit(byTrain, { kind: "deleteLeg", legId: "leg-ac" });
    expect(none.stops[1]).toMatchObject({ arriveMode: "hsr", legs: [] });
    expect(none.budget.perPerson.travel).toBe(view.budget.perPerson.travel - 300 + 100);
  });

  it("shortlists a hotel without touching the chosen one, and choosing it sends the other back to the shortlist", () => {
    const listed = applyEdit(view, { kind: "setStay", stopId: "kyo", hotel: { ...INN, votes: 3 } as StopStay["hotel"], status: "shortlist" });
    expect(listed.stops[1]!.stays.map((s) => [s.hotel.id, s.status])).toEqual([["h1", "chosen"], ["h2", "shortlist"]]);
    // Only what a Route view holds about a hotel, and its price per person after sharing the room.
    expect(listed.stops[1]!.stays[1]).toEqual({ status: "shortlist", rooms: null, hotel: INN, perPersonCadPerNight: 45 });
    expect(listed.budget).toEqual(view.budget);
    const chosen = applyEdit(listed, { kind: "setStay", stopId: "kyo", hotel: INN, status: "chosen", rooms: 2 });
    expect(chosen.stops[1]!.stays.map((s) => [s.hotel.id, s.status, s.rooms])).toEqual([["h1", "shortlist", 1], ["h2", "chosen", 2]]);
    expect(chosen.budget.perPerson.stay).toBe(view.budget.perPerson.stay - 3 * 120 + 3 * 45);
  });

  it("books a Stay for the Stop's dates, keeps a booking's own dates, and drops them when it is no longer booked", () => {
    const booked = applyEdit(view, { kind: "setStay", stopId: "kyo", hotel: RYOKAN, status: "booked" });
    expect(booked.stops[1]!.stays[0]).toMatchObject({ status: "booked", rooms: null, arrive: "2027-05-14", depart: "2027-05-17", freeCancelUntil: null });
    const dated = applyEdit(booked, { kind: "setStay", stopId: "kyo", hotel: RYOKAN, status: "booked", dates: { arrive: "2027-05-15", depart: "2027-05-17" }, freeCancelUntil: "2027-05-01" });
    expect(dated.stops[1]!.stays[0]).toMatchObject({ arrive: "2027-05-15", depart: "2027-05-17", freeCancelUntil: "2027-05-01" });
    // Booked again with nothing said: the dates and the free-cancel day it had.
    const again = applyEdit(dated, { kind: "setStay", stopId: "kyo", hotel: RYOKAN, status: "booked", rooms: 1 });
    expect(again.stops[1]!.stays[0]).toMatchObject({ arrive: "2027-05-15", depart: "2027-05-17", freeCancelUntil: "2027-05-01", rooms: 1 });
    expect(applyEdit(dated, { kind: "setStay", stopId: "kyo", hotel: RYOKAN, status: "booked", freeCancelUntil: null }).stops[1]!.stays[0]).toMatchObject({ freeCancelUntil: null });
    // A booking that ends before it starts is refused by the server: nothing to show.
    expect(applyEdit(view, { kind: "setStay", stopId: "kyo", hotel: RYOKAN, status: "booked", dates: { arrive: "2027-05-17", depart: "2027-05-15" } })).toEqual(view);
    const other = applyEdit(dated, { kind: "setStay", stopId: "kyo", hotel: INN, status: "booked" });
    expect(other.stops[1]!.stays[0]).toEqual({ status: "shortlist", rooms: null, hotel: RYOKAN, perPersonCadPerNight: 120 });
    expect(other.stops[1]!.stays[1]).toMatchObject({ status: "booked", arrive: "2027-05-14", depart: "2027-05-17" });
    const back = applyEdit(dated, { kind: "setStay", stopId: "kyo", hotel: RYOKAN, status: "chosen" });
    expect(back.stops[1]!.stays[0]).toEqual({ status: "chosen", rooms: null, hotel: RYOKAN, perPersonCadPerNight: 120 });
  });

  it("removes a Stay, and the Stop's rough nightly estimate counts again", () => {
    const next = applyEdit(view, { kind: "removeStay", stopId: "kyo", hotelId: "h1" });
    expect(next.stops[1]!.stays).toEqual([]);
    expect(next.budget.perPerson.stay).toBe(view.budget.perPerson.stay - 3 * 120 + 3 * 50);
  });

  it("plans an Idea straight onto a day, and gives an Idea already planned only what was said", () => {
    const planned = applyEdit(view, { kind: "plan", stopId: "kyo", activity: { id: "act-0", title: "Arashiyama" }, body: { day: 2 } });
    expect(planned.stops[1]!.planned[0]).toEqual({ id: "act-0", title: "Arashiyama", day: 2, startTime: null, durationMin: null });
    const moved = applyEdit(planned, { kind: "plan", stopId: "kyo", activity: { id: "act-0", title: "Arashiyama" }, body: { day: 3 } });
    expect(moved.stops[1]!.planned[0]).toMatchObject({ day: 3 });
    expect(applyEdit(moved, { kind: "plan", stopId: "kyo", activity: { id: "act-0", title: "Other title" } })).toEqual(moved);
  });

  it("previews nights, a patched Stop and a deleted Stop", () => {
    expect(applyEdit(view, { kind: "patchStop", stopId: "tyo", body: { nights: 2, notes: "Short" } }).stops[0]).toMatchObject({
      nights: 2,
      notes: "Short",
      depart: "2027-05-12",
    });
    const without = applyEdit(view, { kind: "deleteStop", stopId: "kyo" });
    expect(dates(without)).toEqual([
      ["tyo", 0, "2027-05-10", "2027-05-14"],
      ["sel", 1, "2027-05-14", "2027-05-17"],
    ]);
  });

  it("plans, puts on a day and unplans an Idea, and the budget follows", () => {
    const planned = applyEdit(view, { kind: "plan", stopId: "kyo", activity: { id: "act-0", title: "Arashiyama", costCad: 10 } });
    expect(planned.stops[1]!.planned.map((p) => p.title)).toEqual(["Arashiyama", "Tea ceremony"]);
    expect(planned.budget.perPerson.activities).toBe(50);
    expect(applyEdit(planned, { kind: "plan", stopId: "kyo", activity: { id: "act-0", title: "Arashiyama", costCad: 10 } })).toEqual(planned);
    const onDay = applyEdit(planned, { kind: "planDay", stopId: "kyo", activityId: "act-0", body: { day: 2, startTime: "09:00" } });
    expect(onDay.stops[1]!.planned[0]).toMatchObject({ day: 2, startTime: "09:00", costCad: 10 });
    const cleared = applyEdit(onDay, { kind: "planDay", stopId: "kyo", activityId: "act-0", body: { startTime: null } });
    expect(cleared.stops[1]!.planned[0]).toMatchObject({ day: 2, startTime: null });
    expect(applyEdit(planned, { kind: "unplan", stopId: "kyo", activityId: "act-0" })).toEqual(view);
  });

  it("previews the comfort sliders by moving only the estimate", () => {
    const next = applyEdit(view, { kind: "setStyle", style: { stay: 5 } });
    expect(next.trip.styleStay).toBe(5);
    expect(next.estimate).toEqual(deriveRoute(view, { style: { stay: 5 } }).view.estimate);
    expect(next.checks).toEqual(view.checks);
    expect(next.budget).toEqual(view.budget);
  });
});
