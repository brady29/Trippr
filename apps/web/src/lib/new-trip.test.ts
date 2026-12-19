import type { City, SeedPlace, SeedResult } from "@gadaboo/contracts";
import { tripSetupBody, createTripBody } from "@gadaboo/contracts";
import { DEFAULT_BUDGET_STYLE, dailyEstimateCad } from "@gadaboo/rules";
import { describe, expect, it } from "vitest";
import { EMPTY_DRAFT, type SignupDraft } from "./signup-draft";
import {
  MAX_PLACES,
  addMustDo,
  addPlace,
  budgetRange,
  draftBudget,
  homeByTooEarly,
  isDayTrip,
  namedPlaces,
  newDraft,
  perPersonBudget,
  readyMustDos,
  removeMustDo,
  removePlace,
  roughEstimate,
  setBudgetPer,
  setupAnswers,
  stepOpen,
  toggleInterest,
  tripBody,
  tripNights,
  tripStepOk,
  typedAmount,
  updateMustDo,
  withSeed,
  signupTripDraft,
  withSignup,
  withTaste,
  withoutSignup,
  type NewTripDraft,
  type Place,
} from "./new-trip";

const city = (code: string, name: string, countryIso = "JP", countryName = "Japan"): City => ({ code, name, lat: 0, lon: 0, countryIso, countryName });
const kyoto = city("UKY", "Kyoto");
const tokyo = city("TYO", "Tokyo");
const hanoi = city("HAN", "Hanoi", "VN", "Vietnam");
const inCity = (c: City): Place => ({ kind: "city", city: c });
const vietnam: Place = { kind: "country", country: { iso: "VN", name: "Vietnam", cities: 9 } };
const draft = (over: Partial<NewTripDraft> = {}): NewTripDraft => ({ ...newDraft(), name: "Japan in the spring", startDate: "2027-04-01", ...over });
const place = (name: string, cityCode: string | null): SeedPlace => ({ name, cityCode, cityName: null, url: null, note: null, tags: [] });
const seed = (over: Partial<SeedResult> = {}): SeedResult => ({
  title: "Kyoto temples",
  country: { iso: "JP", name: "Japan" },
  cities: [kyoto],
  suggestedDays: 4,
  notes: "Go early.",
  places: [place("Fushimi Inari", "UKY"), place("Somewhere else", "OSA")],
  more: [],
  url: "https://www.tiktok.com/@a/video/1",
  message: null,
  ...over,
});
/** A draft with one filled-in Must-do row. */
const withMustDo = (d: NewTripDraft, row: { city?: City | null; title?: string; from?: string; to?: string }) => {
  const next = addMustDo(d);
  return updateMustDo(next, next.mustDos.at(-1)!.key, { city: kyoto, title: "Aoi Matsuri", from: "2027-05-15", to: "", ...row });
};

describe("a new draft", () => {
  it("starts empty: two people, balanced, no budget yet, Gadaboo sets it up", () => {
    expect(newDraft()).toMatchObject({ name: "", startDate: "", latestReturn: "", home: null, places: [], interests: [], pace: "balanced", mustDos: [], travellers: 2, budgetMode: "unknown", budgetPer: "person", amount: 4000, style: DEFAULT_BUDGET_STYLE, plan: true });
  });
});

describe("the trip step", () => {
  it("needs a name and a start date", () => {
    expect(tripStepOk(newDraft())).toBe(false);
    expect(tripStepOk(draft({ name: "   " }))).toBe(false);
    expect(tripStepOk(draft({ startDate: "" }))).toBe(false);
    expect(tripStepOk(draft())).toBe(true);
  });

  it("needs home-by to be on or after the start, when it is set", () => {
    expect(tripStepOk(draft({ latestReturn: "2027-03-20" }))).toBe(false);
    expect(tripStepOk(draft({ latestReturn: "2027-04-01" }))).toBe(true);
    expect(tripStepOk(draft({ latestReturn: "2027-04-15" }))).toBe(true);
    expect(homeByTooEarly(draft({ latestReturn: "2027-03-20" }))).toBe(true);
    expect(homeByTooEarly(draft({ latestReturn: "2027-04-01" }))).toBe(false);
    expect(homeByTooEarly(draft({ startDate: "", latestReturn: "2027-04-15" }))).toBe(false);
  });

  it("reads home the same day as a day trip", () => {
    expect(isDayTrip(draft({ latestReturn: "2027-04-01" }))).toBe(true);
    expect(isDayTrip(draft({ latestReturn: "2027-04-02" }))).toBe(false);
    expect(isDayTrip(draft())).toBe(false);
    expect(isDayTrip(draft({ startDate: "", latestReturn: "" }))).toBe(false);
    expect(tripNights(draft({ latestReturn: "2027-04-01" }))).toBeNull();
  });

  it("counts the nights between the two dates", () => {
    expect(tripNights(draft({ latestReturn: "2027-04-15" }))).toBe(14);
    expect(tripNights(draft())).toBeNull();
    expect(tripNights(draft({ latestReturn: "2027-03-20" }))).toBeNull();
  });

  it("opens every later step once the first is complete, whatever they hold", () => {
    expect([0, 1, 2, 3, 4].map((i) => stepOpen(newDraft(), i))).toEqual([true, false, false, false, false]);
    expect([0, 1, 2, 3, 4].map((i) => stepOpen(draft(), i))).toEqual([true, true, true, true, true]);
  });
});

describe("places and interests", () => {
  it("adds a place once, and tells a city from a country", () => {
    let d = addPlace(draft(), inCity(kyoto));
    d = addPlace(d, inCity(kyoto));
    d = addPlace(d, vietnam);
    d = addPlace(d, vietnam);
    expect(d.places).toEqual([inCity(kyoto), vietnam]);
    expect(removePlace(d, vietnam).places).toEqual([inCity(kyoto)]);
  });

  it("stops at twelve places", () => {
    let d = draft();
    for (let i = 0; i < MAX_PLACES + 3; i++) d = addPlace(d, inCity(city(`C${i}`, `City ${i}`)));
    expect(d.places).toHaveLength(MAX_PLACES);
  });

  it("turns an interest on and off", () => {
    const on = toggleInterest(draft(), "food");
    expect(on.interests).toEqual(["food"]);
    expect(toggleInterest(on, "food").interests).toEqual([]);
  });
});

describe("Must-dos", () => {
  it("gives every row its own key, never a removed row's", () => {
    let d = addMustDo(addMustDo(draft()));
    expect(d.mustDos.map((m) => m.key)).toEqual([1, 2]);
    d = addMustDo(removeMustDo(d, 2));
    expect(d.mustDos.map((m) => m.key)).toEqual([1, 3]);
  });

  it("sends only the rows with a city, a title and a date", () => {
    let d = withMustDo(draft(), {});
    d = withMustDo(d, { city: null });
    d = withMustDo(d, { title: "  " });
    d = withMustDo(d, { from: "" });
    expect(readyMustDos(d).map((m) => m.key)).toEqual([1]);
    expect(tripBody(d).mustDos).toEqual([{ cityCode: "UKY", title: "Aoi Matsuri", from: "2027-05-15", to: "2027-05-15" }]);
  });

  it("ends a Must-do on its first day unless a later day is given", () => {
    const to = (value: string) => tripBody(withMustDo(draft(), { to: value })).mustDos![0]!.to;
    expect(to("")).toBe("2027-05-15");
    expect(to("2027-05-17")).toBe("2027-05-17");
    expect(to("2027-05-15")).toBe("2027-05-15");
    // An "until" before the day itself is not an error: it is dropped.
    expect(to("2027-05-10")).toBe("2027-05-15");
  });

  it("trims the title and leaves Must-dos out of the body when none are ready", () => {
    expect(tripBody(withMustDo(draft(), { title: "  Gion Matsuri " })).mustDos![0]!.title).toBe("Gion Matsuri");
    expect(tripBody(withMustDo(draft(), { from: "" }))).not.toHaveProperty("mustDos");
  });
});

describe("the budget", () => {
  it("has no amount when it is flexible or not decided", () => {
    expect(draftBudget(draft())).toEqual({ mode: "unknown", amountCad: null, per: "person" });
    expect(draftBudget(draft({ budgetMode: "flexible", amount: 9000, budgetPer: "group" }))).toEqual({ mode: "flexible", amountCad: null, per: "group" });
    expect(perPersonBudget(draft())).toBeNull();
    expect(perPersonBudget(draft({ budgetMode: "flexible" }))).toBeNull();
  });

  it("is the amount per person", () => {
    const d = draft({ budgetMode: "set", amount: 3000, travellers: 4 });
    expect(draftBudget(d)).toEqual({ mode: "set", amountCad: 3000, per: "person" });
    expect(perPersonBudget(d)).toBe(3000);
  });

  it("is the group's amount shared out", () => {
    const d = draft({ budgetMode: "set", budgetPer: "group", amount: 10_000, travellers: 3 });
    expect(draftBudget(d)).toEqual({ mode: "set", amountCad: 10_000, per: "group" });
    expect(perPersonBudget(d)).toBe(3333);
  });

  it("keeps the same money when switching between per person and for the group", () => {
    const each = draft({ budgetMode: "set", amount: 4000, travellers: 3 });
    const group = setBudgetPer(each, "group");
    expect(group).toMatchObject({ budgetPer: "group", amount: 12_000 });
    expect(setBudgetPer(group, "person")).toMatchObject({ budgetPer: "person", amount: 4000 });
    expect(setBudgetPer(each, "person")).toBe(each);
    // To the nearest slider step, and never below one step.
    expect(setBudgetPer(draft({ budgetPer: "group", amount: 1000, travellers: 3 }), "person").amount).toBe(250);
    expect(setBudgetPer(draft({ budgetPer: "group", amount: 250, travellers: 8 }), "person").amount).toBe(250);
  });

  it("widens the slider for a group figure", () => {
    expect(budgetRange(draft())).toEqual({ min: 250, max: 25_000, step: 250 });
    expect(budgetRange(draft({ budgetPer: "group", travellers: 6 }))).toEqual({ min: 250, max: 150_000, step: 500 });
    expect(budgetRange(draft({ budgetPer: "group", travellers: 1 })).max).toBe(50_000);
  });

  it("reads a typed amount as at least a dollar", () => {
    expect(typedAmount("3200")).toBe(3200);
    expect(typedAmount("")).toBe(1);
    expect(typedAmount("-5")).toBe(1);
    expect(typedAmount("12.5")).toBe(12.5);
  });
});

describe("the rough estimate", () => {
  const dayIn = (iso: string, d: NewTripDraft) => {
    const day = dailyEstimateCad(iso, d.style);
    return day.stay + day.food + day.activities + day.local;
  };

  it("has nothing to say until a place is known", () => {
    expect(roughEstimate(draft())).toMatchObject({ countryIso: null, countryName: null, dayTotal: null, groundPerPerson: null, overBudget: false });
  });

  it("prices a day in the first city's country, for the trip's nights", () => {
    const d = draft({ latestReturn: "2027-04-11", places: [vietnam, inCity(kyoto)] });
    const r = roughEstimate(d);
    expect(r).toMatchObject({ countryIso: "JP", countryName: "Japan", nights: 10 });
    expect(r.dayTotal).toBe(dayIn("JP", d));
    expect(r.groundPerPerson).toBe(dayIn("JP", d) * 10);
  });

  it("falls back to the first country, then to the first Must-do's city", () => {
    expect(roughEstimate(draft({ places: [vietnam] }))).toMatchObject({ countryIso: "VN", countryName: "Vietnam" });
    expect(roughEstimate(withMustDo(draft(), { city: hanoi }))).toMatchObject({ countryIso: "VN", countryName: "Vietnam" });
  });

  it("guesses the nights from the pace when there is no home-by: a country counts as two cities, a week at least", () => {
    expect(roughEstimate(draft()).nights).toBe(7);
    expect(roughEstimate(draft({ places: [inCity(kyoto), inCity(tokyo), inCity(hanoi)] })).nights).toBe(9);
    expect(roughEstimate(draft({ pace: "relaxed", places: [inCity(kyoto), vietnam] })).nights).toBe(12);
    expect(roughEstimate(draft({ pace: "packed", places: [inCity(kyoto), inCity(tokyo)] })).nights).toBe(7);
  });

  it("prices a day trip as one day out, with no stay", () => {
    const d = draft({ latestReturn: "2027-04-01", places: [inCity(kyoto)] });
    const day = dailyEstimateCad("JP", d.style);
    expect(roughEstimate(d)).toMatchObject({ dayTrip: true, groundPerPerson: day.food + day.activities + day.local });
    expect(roughEstimate(draft({ places: [inCity(kyoto)] })).dayTrip).toBe(false);
  });

  it("follows the comfort levels", () => {
    const plain = roughEstimate(draft({ places: [inCity(kyoto)] }));
    const plush = roughEstimate(draft({ places: [inCity(kyoto)], style: { ...DEFAULT_BUDGET_STYLE, stay: 5, food: 5 } }));
    expect(plush.dayTotal!).toBeGreaterThan(plain.dayTotal!);
  });

  it("says when a set budget is below the ground cost", () => {
    const base = { places: [inCity(kyoto)], latestReturn: "2027-04-11" };
    expect(roughEstimate(draft({ ...base, budgetMode: "set", amount: 250 })).overBudget).toBe(true);
    expect(roughEstimate(draft({ ...base, budgetMode: "set", amount: 25_000 })).overBudget).toBe(false);
    expect(roughEstimate(draft({ ...base, budgetMode: "set", budgetPer: "group", amount: 25_000, travellers: 20 })).overBudget).toBe(true);
    expect(roughEstimate(draft({ ...base, budgetMode: "flexible", amount: 250 })).overBudget).toBe(false);
  });
});

describe("prefill", () => {
  it("takes interests and pace from the person's taste", () => {
    expect(withTaste(draft(), { tags: ["food", "nature"], pace: "relaxed" })).toMatchObject({ interests: ["food", "nature"], pace: "relaxed" });
  });

  it("keeps interests already picked, and the pace when the taste has none", () => {
    const d = draft({ interests: ["history"], pace: "packed" });
    expect(withTaste(d, { tags: ["food"], pace: null })).toMatchObject({ interests: ["history"], pace: "packed" });
    expect(withTaste(draft(), { tags: [], pace: null })).toMatchObject({ interests: [], pace: "balanced" });
  });

  it("fills in the name, cities, notes and Must-do rows from a seed", () => {
    const d = withSeed(newDraft(), seed());
    expect(d).toMatchObject({ name: "Kyoto temples", places: [inCity(kyoto)], notes: "Go early. About 4 days." });
    // Only the place in one of the trip's cities, with no date yet: it isn't sent until it has one.
    expect(d.mustDos).toEqual([{ key: 1, city: kyoto, title: "Fushimi Inari", from: "", to: "" }]);
    expect(readyMustDos(d)).toEqual([]);
    expect(addMustDo(d).mustDos.at(-1)!.key).toBe(2);
  });

  it("keeps a name and notes already typed, but replaces the places", () => {
    const d = withSeed(draft({ name: "Mine", notes: "No early starts", places: [inCity(tokyo)] }), seed());
    expect(d).toMatchObject({ name: "Mine", notes: "No early starts", places: [inCity(kyoto)] });
  });

  it("leaves the Must-do rows alone when the seed has no places for them", () => {
    const typed = withMustDo(draft(), {});
    expect(withSeed(typed, seed({ places: [] })).mustDos).toEqual(typed.mustDos);
    expect(withSeed(typed, seed()).mustDos.map((m) => m.title)).toEqual(["Fushimi Inari"]);
  });
});

describe("prefill from the welcome page", () => {
  const toronto = city("YTO", "Toronto", "CA", "Canada");
  const signup = (over: Partial<SignupDraft> = {}): SignupDraft => ({
    ...EMPTY_DRAFT,
    home: { airport: { code: "YYZ", name: "Toronto Pearson" }, city: toronto },
    places: [inCity(kyoto), vietnam],
    startDate: "2027-05-03",
    latestReturn: "2027-05-17",
    travellers: 4,
    savedAt: 1,
    ...over,
  });

  it("fills in where they are based, where to, when and how many", () => {
    expect(withSignup(newDraft(), signup())).toMatchObject({
      name: "Kyoto and Vietnam trip",
      home: toronto,
      places: [inCity(kyoto), vietnam],
      startDate: "2027-05-03",
      latestReturn: "2027-05-17",
      travellers: 4,
    });
  });

  it("keeps what was already typed, but takes the group size from the welcome page", () => {
    const typed = { ...draft({ latestReturn: "2027-04-10", places: [inCity(tokyo)], travellers: 6 }), home: hanoi };
    expect(withSignup(typed, signup())).toMatchObject({ name: "Japan in the spring", home: hanoi, places: [inCity(tokyo)], startDate: "2027-04-01", latestReturn: "2027-04-10", travellers: 4 });
  });

  it("leaves alone what the welcome page didn't answer", () => {
    const typed = draft({ travellers: 6 });
    expect(withSignup(typed, signup({ home: null, places: [], startDate: "", latestReturn: "", travellers: null }))).toEqual(typed);
  });

  it("starts empty again on request, keeping the other steps' answers", () => {
    const filled = { ...withSignup(newDraft(), signup()), notes: "No early starts", pace: "packed" as const };
    expect(withoutSignup(filled)).toMatchObject({ name: "", home: null, places: [], startDate: "", latestReturn: "", travellers: 2, notes: "No early starts", pace: "packed" });
  });

  it("makes a first trip Gadaboo plans, that the API takes, straight from the answers", () => {
    const made = signupTripDraft(signup(), "2027-01-10");
    expect(made).toMatchObject({ name: "Kyoto and Vietnam trip", home: toronto, places: [inCity(kyoto), vietnam], startDate: "2027-05-03", latestReturn: "2027-05-17", travellers: 4, plan: true });
    const body = tripBody(made);
    expect(body.setup).toMatchObject({ cityCodes: [kyoto.code], countries: ["VN"], plan: true });
    expect(createTripBody.safeParse(body).success).toBe(true);
  });

  it("pencils in a start when the welcome page's dates were left empty", () => {
    const made = signupTripDraft({ ...signup(), startDate: "", latestReturn: "" }, "2027-01-10");
    expect(made).toMatchObject({ startDate: "2027-03-07", latestReturn: "" });
    expect(createTripBody.safeParse(tripBody(made)).success).toBe(true);
  });
});

describe("what is sent", () => {
  it("sends the least a trip needs", () => {
    expect(tripBody(draft({ name: "  Japan  ", notes: "  quiet  " }))).toEqual({
      name: "Japan",
      startDate: "2027-04-01",
      shape: "tour",
      travellers: 2,
      styleStay: 3,
      styleFood: 3,
      styleActivities: 3,
      styleFlight: 1,
      setup: { cityCodes: [], countries: [], notes: "quiet", interests: [], pace: "balanced", budget: { mode: "unknown", amountCad: null, per: "person" }, plan: true },
    });
  });

  it("sends everything that was filled in", () => {
    const d = withMustDo(
      draft({
        latestReturn: "2027-04-15",
        home: city("YTO", "Toronto", "CA", "Canada"),
        places: [inCity(kyoto), vietnam, inCity(tokyo)],
        interests: ["food"],
        pace: "packed",
        travellers: 4,
        budgetMode: "set",
        budgetPer: "group",
        amount: 16_000,
        style: { stay: 4, food: 2, activities: 5, flight: 2 },
        plan: false,
      }),
      { to: "2027-05-16" },
    );
    const body = tripBody(d);
    expect(body).toEqual({
      name: "Japan in the spring",
      startDate: "2027-04-01",
      shape: "tour",
      travellers: 4,
      homeCity: "Toronto",
      homeCityCode: "YTO",
      latestReturn: "2027-04-15",
      mustDos: [{ cityCode: "UKY", title: "Aoi Matsuri", from: "2027-05-15", to: "2027-05-16" }],
      styleStay: 4,
      styleFood: 2,
      styleActivities: 5,
      styleFlight: 2,
      setup: { cityCodes: ["UKY", "TYO"], countries: ["VN"], notes: "", interests: ["food"], pace: "packed", budget: { mode: "set", amountCad: 16_000, per: "group" }, plan: false },
    });
    expect(setupAnswers(d)).toEqual(body.setup);
  });

  it("guesses the kind of trip: a day out, a stay in one place, or a tour", () => {
    expect(tripBody(draft({ latestReturn: "2027-04-01", places: [inCity(kyoto), inCity(tokyo)] })).shape).toBe("day");
    expect(tripBody(draft({ places: [inCity(kyoto)] })).shape).toBe("stay");
    // A Must-do in the same city doesn't make it a tour; one elsewhere does.
    expect(tripBody(withMustDo(draft({ places: [inCity(kyoto)] }), {})).shape).toBe("stay");
    expect(tripBody(withMustDo(draft({ places: [inCity(kyoto)] }), { city: tokyo })).shape).toBe("tour");
    // A country counts as two places.
    expect(namedPlaces(draft({ places: [vietnam] }))).toBe(2);
    expect(tripBody(draft({ places: [vietnam] })).shape).toBe("tour");
    expect(tripBody(draft()).shape).toBe("tour");
  });

  it("is a body the API accepts", () => {
    expect(createTripBody.safeParse(tripBody(draft())).success).toBe(true);
    expect(createTripBody.safeParse(tripBody(draft({ latestReturn: "2027-04-01" }))).success).toBe(true);
    const full = withMustDo(draft({ latestReturn: "2027-06-01", places: [inCity(kyoto), vietnam], budgetMode: "set", amount: 3000 }), { to: "2027-05-10" });
    expect(createTripBody.safeParse(tripBody(full)).success).toBe(true);
    expect(tripSetupBody.safeParse(setupAnswers(full)).success).toBe(true);
  });
});
