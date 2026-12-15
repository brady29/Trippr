import { describe, expect, it } from "vitest";
import { destinationFor, pointsIntoTrip } from "./join";

describe("where a signed-out link goes", () => {
  it("names the trip page a link points at", () => {
    expect(destinationFor("/trips/asia-2027")).toBe("this trip");
    expect(destinationFor("/trips/asia-2027/")).toBe("this trip");
    expect(destinationFor("/trips/asia-2027/swipe")).toBe("the ideas this trip's group is voting on");
    expect(destinationFor("/trips/asia-2027/map")).toBe("this trip's map");
    expect(destinationFor("/trips/asia-2027/itinerary")).toBe("this trip's itinerary");
    expect(destinationFor("/trips/asia-2027/to-book")).toBe("this trip's bookings");
    expect(destinationFor("/trips/asia-2027/paths")).toBe("the ways between this trip's cities");
    expect(destinationFor("/trips/asia-2027/routes/r1")).toBe("this route");
    expect(destinationFor("/routes/r1")).toBe("this route");
  });

  it("falls back to the trip, or the page, for anything else", () => {
    expect(destinationFor("/trips/asia-2027/somewhere-new")).toBe("this trip");
    expect(destinationFor("/somewhere")).toBe("this page");
    expect(destinationFor(null)).toBe("this page");
  });

  it("knows which links point into a trip", () => {
    expect(pointsIntoTrip("/trips/asia-2027/map")).toBe(true);
    expect(pointsIntoTrip("/routes/r1")).toBe(true);
    expect(pointsIntoTrip("/guide")).toBe(false);
    expect(pointsIntoTrip("/")).toBe(false);
  });
});
