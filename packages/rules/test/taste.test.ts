import { describe, expect, it } from "vitest";
import { allergyTerms, dietFlags, fallbackPersona, groupInterests, groupPace, interestsFor, isFoodIdea, matchesTasteTag, tasteMatches } from "../src";

describe("matchesTasteTag", () => {
  it("matches an interest by tag or by the categories it covers", () => {
    expect(matchesTasteTag({ tags: ["food"], category: null }, "food")).toBe(true);
    expect(matchesTasteTag({ tags: ["culture"], category: "castle_palace" }, "history")).toBe(true);
    expect(matchesTasteTag({ tags: ["nature"], category: "hike" }, "adventure")).toBe(true);
    expect(matchesTasteTag({ tags: ["culture"], category: "museum" }, "nightlife")).toBe(false);
    expect(matchesTasteTag({ tags: [], category: null }, "food")).toBe(false);
  });
  it("counts how many interests an idea fits", () => {
    expect(tasteMatches({ tags: ["culture"], category: "museum" }, ["art", "history", "food"])).toBe(2);
  });
  it("finds the interests behind a category", () => {
    expect(interestsFor("temple_shrine")).toEqual(["culture", "history"]);
    expect(interestsFor("no_such_category")).toEqual([]);
  });
});

describe("the group", () => {
  it("puts the most shared interests first", () => {
    expect(groupInterests([{ tags: ["food", "art"] }, { tags: ["art", "nightlife"] }, { tags: ["nonsense"] }])).toEqual(["art", "food", "nightlife"]);
  });
  it("takes the pace most picked, the slower on a tie, and null when nobody said", () => {
    expect(groupPace([{ pace: "packed" }, { pace: "packed" }, { pace: "relaxed" }])).toBe("packed");
    expect(groupPace([{ pace: "packed" }, { pace: "relaxed" }])).toBe("relaxed");
    expect(groupPace([{ pace: null }, {}])).toBeNull();
  });
});

describe("fallbackPersona", () => {
  it("writes a plain line from the answers", () => {
    expect(fallbackPersona({ pace: "packed", tags: ["food", "nightlife"] })).toBe("Food lover and night owl who wants to see it all");
    expect(fallbackPersona({ tags: ["history"], splurge: ["stays"] })).toBe("History buff, happy to pay for a good bed");
    expect(fallbackPersona({})).toBe("Curious traveller");
  });
  it("never has a dash in it", () => {
    expect(fallbackPersona({ pace: "relaxed", tags: ["relaxing", "beaches"] })).not.toMatch(/—/);
  });
});

describe("diet flags", () => {
  const ramen = { title: "Ichiran tonkotsu ramen", category: "restaurant", tags: ["food"] };
  it("only checks food ideas", () => {
    expect(isFoodIdea(ramen)).toBe(true);
    expect(isFoodIdea({ title: "Sichuan opera night", category: "performance", tags: ["culture"] })).toBe(false);
    expect(dietFlags({ title: "Sichuan opera night", category: "performance", tags: ["culture"] }, { diet: ["no_spice"] })).toEqual([]);
  });
  it("flags what clashes with someone's diet", () => {
    expect(dietFlags(ramen, { diet: ["no_pork", "vegetarian", "no_seafood"] }).map((f) => f.kind)).toEqual(["vegetarian", "no_pork"]);
    expect(dietFlags({ title: "Tsukiji outer market breakfast", tags: ["food"] }, { diet: ["no_seafood"] })).toEqual([{ kind: "no_seafood", label: "May have seafood" }]);
    expect(dietFlags({ title: "Chongqing hot pot", category: "restaurant" }, { diet: ["no_spice"] })[0]?.label).toBe("May be spicy");
    expect(dietFlags({ title: "Vegetable dumplings", category: "restaurant" }, { diet: ["vegetarian"] })).toEqual([]);
  });
  it("reads allergies from free text and checks the foods they hide in", () => {
    expect(allergyTerms("Peanuts, shellfish and eggs")).toEqual(["peanut", "shellfish", "egg"]);
    expect(allergyTerms("")).toEqual([]);
    const flags = dietFlags({ title: "Satay street stalls", category: "street_food" }, { allergies: "peanuts" });
    expect(flags).toEqual([{ kind: "allergy", label: "May have peanut" }]);
    expect(dietFlags({ title: "Crab shack", category: "restaurant" }, { allergies: "shellfish" })).toHaveLength(1);
    expect(dietFlags({ title: "Hamburg steak", category: "restaurant" }, { allergies: "kiwi" })).toEqual([]);
  });
  it("matches whole words, plurals included", () => {
    expect(dietFlags({ title: "Graham's tea room", category: "cafe" }, { diet: ["no_pork"] })).toEqual([]);
    expect(dietFlags({ title: "Pork buns", category: "street_food" }, { diet: ["no_pork"] })).toHaveLength(1);
    expect(dietFlags({ title: "Oysters at the pier", category: "restaurant" }, { diet: ["no_seafood"] })).toHaveLength(1);
  });
});
