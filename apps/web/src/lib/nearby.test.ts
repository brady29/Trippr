import { describe, expect, it } from "vitest";
import { askText, distanceText, fallbackLine, fallbackPoint, localAt, nearbyPath, planNowTarget, roundCoord } from "./nearby";
import type { TodayPlan } from "./today";

const city = { code: "TYO", name: "Tokyo", lat: 35.6812, lon: 139.7671 };
const hotel = { id: "h1", name: "Hotel Gracery", lat: 35.69456, lon: 139.70123 };
const tonight = (stay: unknown) =>
  ({ stop: { id: "stop-1", city, arrive: "2027-04-05" }, night: 2, nights: 4, stay, checkIn: false }) as unknown as NonNullable<TodayPlan["tonight"]>;
const during = { phase: "during" as const, date: "2027-04-06", tonight: tonight({ status: "booked", hotel }) };

describe("near you now", () => {
  it("rounds a location to 3 decimals, about 100 m", () => {
    expect(roundCoord(35.694567)).toBe(35.695);
    expect(roundCoord(-0.0004)).toBe(-0);
    expect(nearbyPath("asia-2027", { lat: 35.694567, lon: 139.701234 }, "2027-04-06T12:30")).toBe("/trips/asia-2027/nearby?lat=35.695&lon=139.701&at=2027-04-06T12%3A30");
  });

  it("falls back to tonight's hotel, then the city centre, and says which", () => {
    const h = fallbackPoint(during)!;
    expect(h).toEqual({ lat: 35.695, lon: 139.701, source: "hotel", name: "Hotel Gracery" });
    expect(fallbackLine(h, "denied")).toBe("Location is off, so this is around your hotel, Hotel Gracery.");
    const c = fallbackPoint({ tonight: tonight(null) })!;
    expect(c).toEqual({ lat: 35.681, lon: 139.767, source: "city", name: "Tokyo" });
    expect(fallbackLine(c, "unavailable")).toBe("I couldn't find your location, so this is around the centre of Tokyo.");
    expect(fallbackPoint({ tonight: tonight({ status: "chosen", hotel: { ...hotel, lat: null, lon: null } }) })!.source).toBe("city");
    expect(fallbackPoint({ tonight: null })).toBeNull();
    expect(fallbackLine({ lat: 1, lon: 2, source: "device" }, "denied")).toBeNull();
  });

  it("sends the device's local time", () => {
    expect(localAt(new Date(2027, 3, 6, 9, 5))).toBe("2027-04-06T09:05");
  });

  it("plans now on today's stop and day, at the current time, for editors in that city only", () => {
    const now = new Date(2027, 3, 6, 12, 38);
    const ok = { today: "2027-04-06", canEdit: true, now };
    expect(planNowTarget(during, { cityCode: "TYO" }, ok)).toEqual({ stopId: "stop-1", body: { day: 2, startTime: "12:35" } });
    expect(planNowTarget(during, { cityCode: "OSA" }, ok)).toBeNull();
    expect(planNowTarget(during, { cityCode: "TYO" }, { ...ok, canEdit: false })).toBeNull();
    expect(planNowTarget(during, { cityCode: "TYO" }, { ...ok, today: "2027-04-07" })).toBeNull();
    expect(planNowTarget({ ...during, phase: "before" }, { cityCode: "TYO" }, ok)).toBeNull();
    expect(planNowTarget({ ...during, tonight: null }, { cityCode: "TYO" }, ok)).toBeNull();
  });

  it("fills in the question with the location attached", () => {
    expect(askText(null)).toBe("What's good near me right now?");
    expect(askText({ lat: 35.6951, lon: 139.7012, source: "device" })).toBe("What's good near me right now? I'm at 35.695, 139.701.");
    expect(askText({ lat: 35.695, lon: 139.701, source: "hotel", name: "Hotel Gracery" })).toBe("What's good near me right now? I'm near my hotel, Hotel Gracery (35.695, 139.701).");
    expect(askText({ lat: 35.681, lon: 139.767, source: "city", name: "Tokyo" })).toBe("What's good near me right now? I'm in the centre of Tokyo (35.681, 139.767).");
  });

  it("says how far in metres and minutes on foot", () => {
    expect(distanceText({ distanceM: 350, walkMin: 6 })).toBe("350 m · 6 min walk");
    expect(distanceText({ distanceM: 1240, walkMin: 20 })).toBe("1.2 km · 20 min walk");
  });
});
