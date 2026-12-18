import { afterEach, describe, expect, it, vi } from "vitest";
import { autoPlanDates, canAutoPlan, claimDraft, saveDraft, draftSummary, draftTripName, EMPTY_DRAFT, hasAnswers, parseDraft, type SignupDraft } from "./signup-draft";

const toronto = { code: "YTO", name: "Toronto", lat: 43.71, lon: -79.4, countryIso: "CA", countryName: "Canada" };
const lisbon = { code: "LIS", name: "Lisbon", lat: 38.72, lon: -9.13, countryIso: "PT", countryName: "Portugal" };
const full: SignupDraft = {
  home: { airport: { code: "YYZ", name: "Toronto Pearson" }, city: toronto },
  places: [
    { kind: "country", country: { iso: "JP", name: "Japan", cities: 200 } },
    { kind: "city", city: lisbon },
  ],
  startDate: "2027-05-03",
  latestReturn: "2027-05-24",
  travellers: 4,
  savedAt: 1_000,
};

describe("the sign-up draft", () => {
  it("reads back what was kept", () => {
    expect(parseDraft(JSON.stringify(full), 2_000)).toEqual(full);
  });

  it("drops what doesn't look right and keeps the rest", () => {
    const messy = { ...full, home: { airport: { code: 7 }, city: toronto }, places: [{ kind: "city", city: { code: "X" } }, full.places[1]], startDate: "soon", travellers: 400 };
    expect(parseDraft(JSON.stringify(messy), 2_000)).toEqual({ ...EMPTY_DRAFT, places: [full.places[1]], latestReturn: "2027-05-24", savedAt: 1_000 });
  });

  it("forgets an old draft, an empty one and anything unreadable", () => {
    expect(parseDraft(JSON.stringify(full), 1_000 + 8 * 24 * 60 * 60 * 1000)).toBeNull();
    expect(parseDraft(JSON.stringify({ ...EMPTY_DRAFT, savedAt: 1_000 }), 2_000)).toBeNull();
    expect(parseDraft("{not json", 2_000)).toBeNull();
    expect(parseDraft(null)).toBeNull();
    expect(hasAnswers(EMPTY_DRAFT)).toBe(false);
  });

  it("names the trip from where it goes", () => {
    expect(draftTripName(full)).toBe("Japan and Lisbon trip");
    expect(draftTripName({ places: [...full.places, { kind: "city", city: toronto }] })).toBe("Japan, Lisbon and more trip");
    expect(draftTripName(EMPTY_DRAFT)).toBe("");
  });

  it("says the answers in a few words", () => {
    expect(draftSummary(full, (d) => d)).toEqual(["From Toronto", "Japan, Lisbon", "2027-05-03 to 2027-05-24", "4 people"]);
    expect(draftSummary({ ...EMPTY_DRAFT, startDate: "2027-05-03", travellers: 1 }, (d) => d)).toEqual(["From 2027-05-03", "Just you"]);
    expect(draftSummary({ ...full, startDate: "", latestReturn: "" }, (d) => d)).toEqual(["From Toronto", "Japan, Lisbon", "Dates pencilled in for now", "4 people"]);
    expect(draftSummary({ ...full, startDate: "" }, (d) => d)).toEqual(["From Toronto", "Japan, Lisbon", "Home by 2027-05-24", "4 people"]);
  });
});

describe("planning the first trip straight after sign-up", () => {
  it("plans when there is somewhere to go and a start date still ahead", () => {
    expect(canAutoPlan(full, "2027-01-10")).toBe(true);
    expect(canAutoPlan(full, "2027-05-03")).toBe(true);
    expect(canAutoPlan({ ...full, latestReturn: "", home: null, travellers: null }, "2027-01-10")).toBe(true);
  });

  it("plans without a start date, pencilling one in", () => {
    expect(canAutoPlan({ ...full, startDate: "", latestReturn: "" }, "2027-01-10")).toBe(true);
    expect(canAutoPlan({ ...full, startDate: "" }, "2027-01-10")).toBe(true);
  });

  it("opens the form instead with nowhere to go, a start that has passed or home before the start", () => {
    expect(canAutoPlan(null, "2027-01-10")).toBe(false);
    expect(canAutoPlan({ ...full, places: [] }, "2027-01-10")).toBe(false);
    expect(canAutoPlan({ ...full, places: [], startDate: "" }, "2027-01-10")).toBe(false);
    // Only "home by", and it has passed: there is no start to pencil in before it.
    expect(canAutoPlan({ ...full, startDate: "", latestReturn: "2027-01-09" }, "2027-01-10")).toBe(false);
    expect(canAutoPlan(full, "2027-05-04")).toBe(false);
    expect(canAutoPlan({ ...full, latestReturn: "2027-05-01" }, "2027-01-10")).toBe(false);
  });
});

describe("the first trip's dates", () => {
  it("keeps the dates given", () => {
    expect(autoPlanDates(full, "2027-01-10")).toEqual({ startDate: "2027-05-03", latestReturn: "2027-05-24", pencilled: false });
  });

  it("pencils in a start about two months out when none was given", () => {
    expect(autoPlanDates({ startDate: "", latestReturn: "" }, "2027-01-10")).toEqual({ startDate: "2027-03-07", latestReturn: "", pencilled: true });
    // "Home by" further off than that leaves the start where it was.
    expect(autoPlanDates({ startDate: "", latestReturn: "2027-06-01" }, "2027-01-10")).toEqual({ startDate: "2027-03-07", latestReturn: "2027-06-01", pencilled: true });
  });

  it("starts two weeks before a near \"home by\", and never before today", () => {
    expect(autoPlanDates({ startDate: "", latestReturn: "2027-02-20" }, "2027-01-10")).toEqual({ startDate: "2027-02-06", latestReturn: "2027-02-20", pencilled: true });
    expect(autoPlanDates({ startDate: "", latestReturn: "2027-01-15" }, "2027-01-10")).toEqual({ startDate: "2027-01-10", latestReturn: "2027-01-15", pencilled: true });
  });
});

describe("claiming the draft to make the first trip", () => {
  const memory = () => {
    const kept = new Map<string, string>();
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  };
  /** Web Locks as the browser runs them: one holder of a name at a time, the rest queued. */
  const fakeLocks = () => {
    let tail: Promise<unknown> = Promise.resolve();
    return {
      request: <T>(_name: string, run: () => T | Promise<T>): Promise<T> => {
        const next = tail.then(async () => {
          await new Promise((r) => setTimeout(r, 5));
          return run();
        });
        tail = next.catch(() => undefined);
        return next;
      },
    };
  };
  afterEach(() => vi.unstubAllGlobals());

  it("hands the draft to one claim only, and takes it off the device", async () => {
    vi.stubGlobal("window", { localStorage: memory() });
    vi.stubGlobal("navigator", { locks: fakeLocks() });
    saveDraft(full, Date.now());
    const claims = await Promise.all([claimDraft(), claimDraft()]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.find(Boolean)).toMatchObject({ places: full.places, startDate: full.startDate });
    expect(await claimDraft()).toBeNull();
  });

  it("still claims once without Web Locks", async () => {
    vi.stubGlobal("window", { localStorage: memory() });
    vi.stubGlobal("navigator", {});
    saveDraft(full, Date.now());
    expect(await claimDraft()).not.toBeNull();
    expect(await claimDraft()).toBeNull();
  });
});
