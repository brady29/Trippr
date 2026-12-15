import { describe, expect, it } from "vitest";
import { dragMedia, swipeMedia } from "./media";

describe("swiping up and down through a card's photos and clips", () => {
  it("goes on with a swipe up and back with a swipe down, and stays on a short drag", () => {
    expect(swipeMedia(0, 3, -120, 500)).toBe(1);
    expect(swipeMedia(1, 3, 120, 500)).toBe(0);
    expect(swipeMedia(1, 3, -40, 500)).toBe(1);
    expect(swipeMedia(1, 3, 40, 500)).toBe(1);
    // The drag needed is 18% of the card, and never more than 90 pixels.
    expect(swipeMedia(0, 3, -89, 1000)).toBe(0);
    expect(swipeMedia(0, 3, -90, 1000)).toBe(1);
    expect(swipeMedia(0, 3, -54, 300)).toBe(1);
  });

  it("stops at either end, and has nowhere to go with one item", () => {
    expect(swipeMedia(2, 3, -200, 500)).toBe(2);
    expect(swipeMedia(0, 3, 200, 500)).toBe(0);
    expect(swipeMedia(0, 1, -200, 500)).toBe(0);
    expect(swipeMedia(5, 3, 0, 500)).toBe(2);
  });

  it("follows the finger between items and resists past the ends", () => {
    expect(dragMedia(1, 3, -100)).toBe(-100);
    expect(dragMedia(1, 3, 100)).toBe(100);
    // Past the first or last photo it gives, but less than the finger, and less again the further it goes.
    expect(dragMedia(0, 3, 100)).toBeGreaterThan(0);
    expect(dragMedia(0, 3, 100)).toBeLessThan(100);
    expect(dragMedia(0, 3, 300) - dragMedia(0, 3, 200)).toBeLessThan(dragMedia(0, 3, 100));
    expect(dragMedia(2, 3, -100)).toBe(-dragMedia(0, 3, 100));
    expect(dragMedia(0, 3, -100)).toBe(-100);
    expect(dragMedia(0, 1, -100)).toBeLessThan(0);
    expect(dragMedia(0, 1, -100)).toBeGreaterThan(-100);
  });
});
