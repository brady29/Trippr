import { describe, expect, it } from "vitest";
import { ALLERGY_WARNING, cameraDefaultMode, claimsSafe, foodProfile, ingredientMatches, menuFlags, primaryLanguage, withoutSafeClaims } from "../src";

describe("foodProfile: the diet and allergies part of a stored taste", () => {
  it("reads lists, free-text allergies and JSON strings", () => {
    expect(foodProfile({ diet: ["vegetarian", "no_pork"], allergies: "Peanuts, shellfish" })).toEqual({ diet: ["vegetarian", "no pork"], allergies: ["peanuts", "shellfish"] });
    expect(foodProfile(JSON.stringify({ diet: [], allergies: ["sesame"] }))).toEqual({ diet: [], allergies: ["sesame"] });
  });

  it("is null when there's nothing to check or the value is odd", () => {
    expect(foodProfile(null)).toBeNull();
    expect(foodProfile(undefined)).toBeNull();
    expect(foodProfile("not json")).toBeNull();
    expect(foodProfile({ pace: "slow" })).toBeNull();
    expect(foodProfile({ diet: "none", allergies: "" })).toBeNull();
    expect(foodProfile([1, 2])).toBeNull();
  });
});

describe("ingredientMatches", () => {
  it("matches whole words, plurals and phrases", () => {
    expect(ingredientMatches("peanuts", "peanut")).toBe(true);
    expect(ingredientMatches("crushed peanuts", "peanut")).toBe(true);
    expect(ingredientMatches("pork belly", "pork")).toBe(true);
    expect(ingredientMatches("fish sauce", "fish sauce")).toBe(true);
    expect(ingredientMatches("anchovies", "anchovy")).toBe(true);
  });

  it("doesn't match inside other words", () => {
    expect(ingredientMatches("hamburger bun", "ham")).toBe(false);
    expect(ingredientMatches("eggplant", "egg")).toBe(false);
  });
});

describe("menuFlags", () => {
  const profile = { diet: ["vegetarian", "no spice"], allergies: ["peanuts", "shellfish"] };

  it("flags allergies first, each with the safety line", () => {
    const flags = menuFlags({ contains: ["chicken", "peanuts", "dried chili"], mayContain: ["shrimp paste"] }, profile);
    expect(flags[0]).toEqual({ kind: "allergy", text: "Contains peanuts", warning: ALLERGY_WARNING });
    expect(flags[1]).toEqual({ kind: "allergy", text: "May contain shrimp paste", warning: ALLERGY_WARNING });
    expect(flags).toContainEqual({ kind: "diet", text: "Contains chicken", warning: null });
    expect(flags).toContainEqual({ kind: "diet", text: "Spicy", warning: null });
    for (const f of flags.filter((f) => f.kind === "allergy")) expect(f.warning).toBe(ALLERGY_WARNING);
  });

  it("uses the diet's own words: no pork catches bacon, vegan catches egg", () => {
    expect(menuFlags({ contains: ["bacon"] }, { diet: ["no_pork"], allergies: [] })).toEqual([{ kind: "diet", text: "Contains bacon", warning: null }]);
    expect(menuFlags({ contains: ["egg", "eggplant"] }, { diet: ["vegan"], allergies: [] })).toEqual([{ kind: "diet", text: "Contains egg", warning: null }]);
  });

  it("reads an unknown diet choice as the thing to avoid", () => {
    expect(menuFlags({ contains: ["shiitake mushrooms"] }, { diet: ["no mushrooms"], allergies: [] })).toEqual([{ kind: "diet", text: "Contains shiitake mushrooms", warning: null }]);
  });

  it("gives no flags without a profile, and none for a dish with nothing that clashes", () => {
    expect(menuFlags({ contains: ["pork", "peanuts"] }, null)).toEqual([]);
    expect(menuFlags({ contains: ["rice", "tofu"] }, profile)).toEqual([]);
  });

  it("never gives the same flag twice", () => {
    const flags = menuFlags({ contains: ["shrimp"], mayContain: ["shrimp"] }, { diet: ["no seafood"], allergies: ["shellfish"] });
    expect(flags).toEqual([{ kind: "allergy", text: "Contains shrimp", warning: ALLERGY_WARNING }]);
  });
});

describe("never safe", () => {
  it("drops sentences that call a dish safe", () => {
    expect(withoutSafeClaims("Stir-fried greens with garlic. Safe for people with nut allergies.")).toBe("Stir-fried greens with garlic.");
    expect(withoutSafeClaims("Allergen-free. Mild.")).toBe("Mild.");
    expect(claimsSafe("This is safe to eat")).toBe(true);
    expect(claimsSafe("Spicy, numbing Sichuan pepper")).toBe(false);
  });
});

describe("cameraDefaultMode", () => {
  it("translates where the language isn't the member's", () => {
    expect(cameraDefaultMode("CN", ["en-CA", "en"])).toBe("translate");
    expect(cameraDefaultMode("JP", ["en"])).toBe("translate");
    expect(cameraDefaultMode("cn", ["zh-CN"])).toBe("whats_this");
    expect(cameraDefaultMode("GB", ["en-US"])).toBe("whats_this");
  });

  it("starts with What's this when the country is unknown, and assumes English with no languages", () => {
    expect(cameraDefaultMode(null, ["en"])).toBe("whats_this");
    expect(cameraDefaultMode("XX", ["en"])).toBe("whats_this");
    expect(cameraDefaultMode("TH", [])).toBe("translate");
    expect(cameraDefaultMode("US", [])).toBe("whats_this");
  });

  it("reads language tags", () => {
    expect(primaryLanguage("zh-Hant-TW")).toBe("zh");
    expect(primaryLanguage("EN_ca")).toBe("en");
    expect(primaryLanguage("")).toBeNull();
  });
});
