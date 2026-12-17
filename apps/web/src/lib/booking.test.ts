import type { BookingRecord } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { bookedLabel, bookedRecord, checkoutRequest, offerPrice, offersPath, readCheckoutMessage, type BookTarget } from "./booking";

const activity: BookTarget = { kind: "activity", tripId: "t1", activityId: "a 1", stopId: "s1", title: "Fort", date: "2027-04-11" };
const stay: BookTarget = { kind: "stay", tripId: "t1", stopId: "s1", hotelId: "h1", title: "Hotel" };

const record = (over: Partial<BookingRecord>): BookingRecord => ({
  id: "bk_1",
  tripId: "t1",
  kind: "activity",
  activityId: "a 1",
  stopId: "s1",
  hotelId: null,
  title: "Fort",
  offerTitle: "Entry ticket",
  date: null,
  endDate: null,
  people: 2,
  amount: 80,
  currency: "CAD",
  provider: "demo",
  status: "confirmed",
  reference: "DEMO-1",
  mine: true,
  bookedBy: "Sam",
  createdAt: "2027-01-01T00:00:00Z",
  confirmedAt: null,
  ...over,
});

describe("booking requests", () => {
  it("asks for an activity's offers for the day and group, and a stay's for the group", () => {
    expect(offersPath(activity, 2)).toBe("/activities/a%201/offers?people=2&date=2027-04-11");
    expect(offersPath({ ...activity, date: null }, 3)).toBe("/activities/a%201/offers?people=3");
    expect(offersPath(stay, 4)).toBe("/stops/s1/stays/h1/offers?people=4");
  });

  it("builds the checkout request the API expects", () => {
    expect(checkoutRequest(activity, "o1", 2)).toEqual({ kind: "activity", activityId: "a 1", stopId: "s1", offerId: "o1", people: 2, date: "2027-04-11" });
    expect(checkoutRequest({ ...activity, date: null }, "o1", 2)).not.toHaveProperty("date");
    expect(checkoutRequest(stay, "o2", 3)).toEqual({ kind: "stay", stopId: "s1", hotelId: "h1", offerId: "o2", people: 3 });
  });
});

describe("booked state", () => {
  it("finds the confirmed booking for an activity or a stop's hotel, never a pending one", () => {
    const records = [
      record({ id: "p", status: "pending" }),
      record({ id: "c" }),
      record({ id: "s", kind: "stay", activityId: null, hotelId: "h1", reference: null }),
    ];
    expect(bookedRecord(records, { activityId: "a 1" })?.id).toBe("c");
    expect(bookedRecord(records, { stopId: "s1", hotelId: "h1" })?.id).toBe("s");
    expect(bookedRecord(records, { stopId: "s2", hotelId: "h1" })).toBeNull();
    expect(bookedRecord([record({ status: "cancelled" })], { activityId: "a 1" })).toBeNull();
    expect(bookedRecord(undefined, { activityId: "a 1" })).toBeNull();
  });

  it("labels it with the reference when the member can see it", () => {
    expect(bookedLabel({ reference: "DEMO-1" })).toBe("Booked · DEMO-1");
    expect(bookedLabel({ reference: null })).toBe("Booked");
  });
});

describe("checkout messages", () => {
  it("reads only the checkout page's own message", () => {
    expect(readCheckoutMessage({ source: "gadaboo-checkout", status: "confirmed", bookingId: "bk_1" })).toEqual({ source: "gadaboo-checkout", status: "confirmed", bookingId: "bk_1" });
    expect(readCheckoutMessage({ source: "other", status: "confirmed", bookingId: "bk_1" })).toBeNull();
    expect(readCheckoutMessage({ source: "gadaboo-checkout", status: "paid", bookingId: "bk_1" })).toBeNull();
    expect(readCheckoutMessage("confirmed")).toBeNull();
    expect(readCheckoutMessage(null)).toBeNull();
  });

  it("shows money as the provider gave it", () => {
    expect(offerPrice(1280, "CAD")).toBe("$1,280");
    expect(offerPrice(12000, "JPY")).toBe("JPY 12,000");
  });
});
