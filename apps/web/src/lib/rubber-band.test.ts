import { describe, expect, it } from "vitest";
import { rubberBand } from "./rubber-band";

describe("rubber band past an edge", () => {
  it("follows less than the finger, and less again the further it goes", () => {
    const a = rubberBand(100, 600);
    const b = rubberBand(200, 600);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(100);
    // The second 100 pixels of drag move it less than the first.
    expect(b - a).toBeLessThan(a);
  });

  it("never goes past the dimension, keeps the drag's direction, and rests at zero", () => {
    expect(rubberBand(1e6, 600)).toBeLessThan(600);
    expect(rubberBand(-150, 600)).toBe(-rubberBand(150, 600));
    expect(rubberBand(0, 600)).toBe(0);
    expect(rubberBand(50, 0)).toBe(0);
  });
});
