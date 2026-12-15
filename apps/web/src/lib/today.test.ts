import { buildItinerary } from "@gadaboo/rules";
import { describe, expect, it } from "vitest";
import { clock, legDuration, shownDate, todayPlan } from "./today";

const hub = (id: string, name: string) => ({ id, name, kind: "airport" as const });
const stop = (id: string, code: string, name: string, arrive: string, depart: string, extra: object = {}) =>
  ({
    id,
    order: 0,
    nights: Math.round((Date.parse(depart) - Date.parse(arrive)) / 86_400_000),
    arriveMode: "flight",
    arrive,
    depart,
    city: { code, name, tz: "Asia/Tokyo" },
    country: { iso: "JP", name: "Japan" },
    planned: [],
    legs: [],
    stays: [],
    ...extra,
  }) as never;

const view = {
  stops: [
    stop("s1", "TYO", "Tokyo", "2027-05-10", "2027-05-13", {
      legs: [{ id: "l1", seq: 0, mode: "flight", from: hub("YYZ", "Toronto"), to: hub("HND", "Haneda"), departAt: "2027-05-09T13:00-04:00", arriveAt: "2027-05-10T15:30+09:00", status: "booked" }],
      stays: [{ status: "booked", hotel: { id: "h1", name: "Shinjuku Inn", areaName: "Shinjuku" } }],
      planned: [
        { id: "a2", title: "Sumo", day: 2, startTime: "16:00" },
        { id: "a1", title: "Tsukiji breakfast", day: 2, startTime: "07:30" },
      ],
    }),
    stop("s2", "OSA", "Osaka", "2027-05-13", "2027-05-15", {
      legs: [{ id: "l2", seq: 0, mode: "hsr", from: hub("TYO-ST", "Tokyo Station"), to: hub("SHIN-OSA", "Shin-Osaka"), operator: "JR", number: "Nozomi 21", departAt: "2027-05-13T09:00+09:00", arriveAt: "2027-05-13T11:30+09:00", status: "booked" }],
      stays: [{ status: "chosen", hotel: { id: "h2", name: "Namba Hotel", areaName: "Namba" } }],
    }),
  ],
};
const itinerary = buildItinerary(view.stops);

describe("todayPlan", () => {
  it("shows the first day before the trip and counts down to it", () => {
    // The trip's first day is the day the flight leaves home.
    const first = itinerary.days[0]!.date;
    expect(first).toBe("2027-05-09");
    expect(shownDate(itinerary, "2027-01-01")).toEqual({ date: first, phase: "before" });
    const plan = todayPlan(view, itinerary, "2027-05-01");
    expect(plan).toMatchObject({ phase: "before", date: first, dayIndex: 1, daysAway: 8 });
    expect(plan.legs.map((l) => l.leg.id)).toEqual(["l1"]);
    // Landing day: check in to the booked hotel, night 1 of 3.
    const landing = todayPlan(view, itinerary, "2027-05-10");
    expect(landing.tonight).toMatchObject({ night: 1, nights: 3, checkIn: true });
    expect(landing.tonight!.stay!.hotel.name).toBe("Shinjuku Inn");
  });

  it("lists the day's plans by time, and tomorrow", () => {
    const plan = todayPlan(view, itinerary, "2027-05-11");
    expect(plan.phase).toBe("during");
    expect(plan.plans.map((p) => p.title)).toEqual(["Tsukiji breakfast", "Sumo"]);
    expect(plan.tonight).toMatchObject({ night: 2, checkIn: false });
    expect(plan.tomorrow?.date).toBe("2027-05-12");
    expect(plan.prevDate).toBe("2027-05-10");
    expect(plan.nextDate).toBe("2027-05-12");
  });

  it("on a travel day, checks you out, gives the ticket with its reference and checks you in", () => {
    const refs = new Map([["l2", { bookingRef: "JR123", seat: "8D" }]]);
    const plan = todayPlan(view, itinerary, "2027-05-13", { refs });
    expect(plan.checkOut?.stop.city.name).toBe("Tokyo");
    expect(plan.checkOut?.stay?.hotel.name).toBe("Shinjuku Inn");
    expect(plan.legs).toHaveLength(1);
    expect(plan.legs[0]).toMatchObject({ cityName: "Osaka", bookingRef: "JR123", seat: "8D" });
    expect(plan.tonight).toMatchObject({ checkIn: true });
    expect(plan.tonight!.stay!.status).toBe("chosen");
  });

  it("can be moved to another day of the trip, and ignores days outside it", () => {
    expect(todayPlan(view, itinerary, "2027-05-11", { date: "2027-05-14" }).date).toBe("2027-05-14");
    expect(todayPlan(view, itinerary, "2027-05-11", { date: "2030-01-01" }).date).toBe("2027-05-11");
  });

  it("shows the last day after the trip", () => {
    const plan = todayPlan(view, itinerary, "2027-06-01");
    expect(plan.phase).toBe("after");
    expect(plan.date).toBe(itinerary.days.at(-1)!.date);
    expect(plan.daysAway).toBeGreaterThan(0);
    expect(plan.nextDate).toBeNull();
  });
});

describe("clock and durations", () => {
  it("reads local times and works out how long a leg takes across time zones", () => {
    expect(clock("2027-05-13T09:00+09:00")).toBe("09:00");
    expect(clock(null)).toBeNull();
    expect(legDuration("2027-05-13T09:00+09:00", "2027-05-13T11:30+09:00")).toBe("2 h 30 min");
    expect(legDuration("2027-05-09T13:00-04:00", "2027-05-10T15:30+09:00")).toBe("13 h 30 min");
    expect(legDuration(null, "2027-05-13T11:30+09:00")).toBeNull();
  });
});
