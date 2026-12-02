import { describe, expect, it } from "vitest";
import { cityCodeCandidates, firstCityCodes, lettersOf } from "../src/city-codes";

describe("codes for a new city", () => {
  it("starts with the name's first three letters, accents and spaces dropped", () => {
    expect(lettersOf("Hallstätt am See")).toBe("HALLSTATTAMSEE");
    expect(firstCityCodes("Hallstatt", 3)).toEqual(["HAL", "HLL", "HLS"]);
    expect(firstCityCodes("Ōtaru", 1)).toEqual(["OTA"]);
  });

  it("always has a code to offer, even for a name without letters", () => {
    expect(firstCityCodes("123", 1)).toEqual(["XXX"]);
    let n = 0;
    for (const code of cityCodeCandidates("Aa")) {
      expect(code).toMatch(/^[A-Z]{3}$/);
      if (++n > 2000) break;
    }
    expect(n).toBeGreaterThan(2000);
  });
});
