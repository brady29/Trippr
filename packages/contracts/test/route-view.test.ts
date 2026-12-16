import { describeAnchors, nextToBook } from "@gadaboo/rules";
import { describe, expect, it } from "vitest";
import { applyEdit, deriveRoute, legLabel, type Hub, type Leg, type RouteDraft, type RouteView, type StopDraft } from "../src";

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
    expect(applyEdit(view, { kind: "addStop", body: { cityCode: "OSA", nights: 2 } })).toEqual(view);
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
