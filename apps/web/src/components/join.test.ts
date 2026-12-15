import { describe, expect, it } from "vitest";
import { greetingName } from "./first-trip";
import { destinationFor } from "./join";

describe("where a signed-out link goes", () => {
  it("names the trip page a link points at", () => {
    expect(destinationFor("/trips/asia-2027")).toBe("this trip");
    expect(destinationFor("/trips/asia-2027/")).toBe("this trip");
    expect(destinationFor("/trips/asia-2027/swipe")).toBe("the ideas this trip's group is voting on");
    expect(destinationFor("/trips/asia-2027/map")).toBe("this trip's map");
    expect(destinationFor("/trips/asia-2027/to-book")).toBe("this trip's bookings");
    expect(destinationFor("/trips/asia-2027/routes/r1")).toBe("this route");
    expect(destinationFor("/routes/r1")).toBe("this route");
  });

  it("falls back to the page for anything else", () => {
    expect(destinationFor("/somewhere")).toBe("this page");
    expect(destinationFor(null)).toBe("this page");
  });
});

describe("greeting a new account", () => {
  it("uses the first name, and none for a placeholder", () => {
    expect(greetingName("Ada Lovelace")).toBe("Ada");
    expect(greetingName("  Sam ")).toBe("Sam");
    expect(greetingName("Traveller")).toBeNull();
    expect(greetingName("")).toBeNull();
    expect(greetingName(undefined)).toBeNull();
  });
});
