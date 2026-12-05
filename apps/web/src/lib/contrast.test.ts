import { describe, expect, it } from "vitest";
import { contrastRatio, inkOn, luminance } from "./contrast";

describe("contrast", () => {
  it("knows black, white and the ratio between them", () => {
    expect(luminance("#000000")).toBe(0);
    expect(luminance("#fff")).toBeCloseTo(1, 5);
    expect(contrastRatio("#000", "#ffffff")).toBeCloseTo(21, 5);
    expect(luminance("rebeccapurple")).toBeNull();
  });

  it("puts dark lettering on light fills and white on dark ones", () => {
    // China's amber on the trip strip: white was 2.3:1.
    expect(inkOn("#e0a030")).toBe("#000000");
    expect(contrastRatio("#e0a030", inkOn("#e0a030"))!).toBeGreaterThan(4.5);
    expect(inkOn("#1f7a4d")).toBe("#ffffff");
    expect(inkOn("#5b616b")).toBe("#ffffff");
    // No colour, or one we can't read: white, for the dark fallback fill.
    expect(inkOn(null)).toBe("#ffffff");
    expect(inkOn("var(--x)")).toBe("#ffffff");
  });

  it("always finds an ink that passes, whatever the fill", () => {
    // The seed's country colours, and the greys where black and white are closest to a tie.
    const fills = ["#d94f4f", "#e0a030", "#8e5cc7", "#5c7cc7", "#3fa7a0", "#4f86d9", "#3f9b5a", "#c75c8e", "#a0763f", "#3f6b9b", "#c7465c", "#5a6fb0", "#a34a6a", "#757575", "#777777", "#767676"];
    for (const fill of fills) expect(contrastRatio(fill, inkOn(fill))!).toBeGreaterThanOrEqual(4.5);
  });
});
