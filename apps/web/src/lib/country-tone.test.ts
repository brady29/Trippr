import { describe, expect, it } from "vitest";
import { contrastRatio, inkOn } from "./contrast";
import { countryTone, NO_COUNTRY_TONE } from "./country-tone";

describe("countryTone", () => {
  it("draws a stored colour as its partner in the palette, whatever its case", () => {
    expect(countryTone("#8e5cc7")).toBe("#3f8a86");
    expect(countryTone("#8E5CC7")).toBe("#3f8a86");
  });

  it("keeps a colour it doesn't know, and greys a missing one", () => {
    expect(countryTone("#123456")).toBe("#123456");
    expect(countryTone(null)).toBe(NO_COUNTRY_TONE);
  });

  it("still finds lettering that passes on every tone", () => {
    const seed = ["#d94f4f", "#e0a030", "#8e5cc7", "#5c7cc7", "#3fa7a0", "#4f86d9", "#3f9b5a", "#c75c8e", "#a0763f", "#3f6b9b", "#c7465c", "#5a6fb0", "#a34a6a"];
    for (const c of seed) {
      const tone = countryTone(c);
      expect(contrastRatio(tone, inkOn(tone))!).toBeGreaterThanOrEqual(4.5);
    }
  });
});
