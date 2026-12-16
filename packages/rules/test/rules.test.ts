import { describe, expect, it } from "vitest";
import {
  addDays,
  computeSchedule,
  countryEntries,
  daysBetween,
  entryKindLabel,
  eventFits,
  fixesFor,
  parseDate,
  reentryMatters,
  runChecks,
  visaSummaries,
  visaSummaryFor,
  weekday,
  whenLabel,
  type RuleStop,
  type VisaRule,
} from "../src";

const CN_RULE: VisaRule = { visaFreeDays: 30, entriesUntil: "2026-12-31" };

const country = {
  JP: { countryIso: "JP", countryName: "Japan", visaRule: null },
  CN: { countryIso: "CN", countryName: "China", visaRule: CN_RULE },
  HK: { countryIso: "HK", countryName: "Hong Kong", visaRule: null },
  VN: { countryIso: "VN", countryName: "Vietnam", visaRule: null },
  ID: { countryIso: "ID", countryName: "Indonesia", visaRule: null },
} as const;

function stop(id: string, cityName: string, iso: keyof typeof country, nights: number, extra: Partial<RuleStop> = {}): RuleStop {
  return { id, cityName, nights, ...country[iso], ...extra };
}

/** The real "Main" route from the seed: 11 stops, 40 nights from 2027-05-10. */
const MAIN: RuleStop[] = [
  stop("tyo", "Tokyo", "JP", 4, {
    planned: [
      { id: "act-npb", title: "NPB BayStars vs Giants", when: { on: "2027-05-13" } },
      { id: "act-sumo", title: "Sumo May tournament", when: { from: "2027-05-09", to: "2027-05-23" } },
    ],
  }),
  stop("bjs", "Beijing", "CN", 5),
  stop("sia", "Xi'an", "CN", 3),
  stop("ckg", "Chongqing", "CN", 4),
  stop("can", "Guangzhou", "CN", 3),
  stop("szx", "Shenzhen", "CN", 4),
  stop("hkg", "Hong Kong", "HK", 3, {
    planned: [{ id: "act-happy-valley", title: "Happy Valley races", when: { weekdays: [3] } }],
  }),
  stop("han", "Hanoi", "VN", 4),
  stop("sgn", "Ho Chi Minh City", "VN", 3),
  stop("kom", "Komodo", "ID", 3),
  stop("dps", "Bali", "ID", 4),
];

describe("dates", () => {
  it("adds days across month and year ends", () => {
    expect(addDays("2027-05-30", 3)).toBe("2027-06-02");
    expect(addDays("2027-02-27", 2)).toBe("2027-03-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29"); // leap year
    expect(addDays("2027-12-30", 3)).toBe("2028-01-02");
  });

  it("counts days between dates", () => {
    expect(daysBetween("2027-05-10", "2027-06-19")).toBe(40);
  });

  it("rejects malformed and impossible dates", () => {
    expect(() => parseDate("2027-5-10")).toThrow(RangeError);
    expect(() => parseDate("2027-02-30")).toThrow(RangeError);
  });

  it("knows the weekday in UTC regardless of local time zone", () => {
    expect(weekday("2027-05-13")).toBe(4); // Thursday
  });
});

describe("computeSchedule", () => {
  it("computes arrival and departure dates from the trip start", () => {
    const s = computeSchedule("2027-05-10", MAIN);
    expect(s.totalNights).toBe(40);
    expect(s.returnDate).toBe("2027-06-19");
    expect(s.stops[0]).toMatchObject({ arrive: "2027-05-10", depart: "2027-05-14" });
    expect(s.stops[5]).toMatchObject({ arrive: "2027-05-29", depart: "2027-06-02" }); // Shenzhen crosses May→June
  });

  it("recomputes every later date when stops are reordered", () => {
    const [tokyo, beijing, xian, chongqing, ...rest] = MAIN;
    const moved = [tokyo!, chongqing!, beijing!, xian!, ...rest];
    const s = computeSchedule("2027-05-10", moved);
    expect(s.stops[1]).toMatchObject({ stop: { id: "ckg" }, arrive: "2027-05-14", depart: "2027-05-18" });
    expect(s.returnDate).toBe("2027-06-19");
  });

  it("rejects negative or fractional nights", () => {
    expect(() => computeSchedule("2027-05-10", [stop("x", "X", "JP", -1)])).toThrow(RangeError);
    expect(() => computeSchedule("2027-05-10", [stop("x", "X", "JP", 1.5)])).toThrow(RangeError);
  });

  it("handles an empty route", () => {
    const s = computeSchedule("2027-05-10", []);
    expect(s).toMatchObject({ totalNights: 0, returnDate: "2027-05-10", stops: [] });
  });
});

describe("China entries", () => {
  it("treats consecutive China stops as one 20-day entry on the Main route", () => {
    const result = runChecks("2027-05-10", MAIN);
    const china = result.visa.find((v) => v.countryIso === "CN")!;
    expect(china.entries).toHaveLength(1);
    expect(china.entries[0]).toMatchObject({
      arrive: "2027-05-14",
      depart: "2027-06-02",
      nights: 19,
      days: 20,
      overLimit: false,
    });
  });

  it("splits entries when Hong Kong sits between two China stops", () => {
    const route = [
      stop("a", "Shenzhen", "CN", 3),
      stop("b", "Hong Kong", "HK", 2),
      stop("c", "Guangzhou", "CN", 2),
    ];
    const entries = countryEntries(computeSchedule("2027-05-10", route)).filter((e) => e.countryIso === "CN");
    expect(entries.map((e) => e.days)).toEqual([4, 3]);

    const result = runChecks("2027-05-10", route);
    expect(result.checks.find((c) => c.kind === "visa-entries")).toMatchObject({ level: "warn", title: "2 entries into China" });
  });

  it("flags a 31-day entry against the 30-day limit", () => {
    const result = runChecks("2027-05-10", [stop("a", "Beijing", "CN", 15), stop("b", "Shanghai", "CN", 15)]);
    const check = result.checks.find((c) => c.kind === "visa-days")!;
    expect(check.level).toBe("error");
    expect(check.title).toBe("China entry 1: 31 of 30 days");
    expect(check.detail).toContain("1 day over");
    expect(result.level).toBe("error");
  });

  it("accepts exactly 30 days", () => {
    const result = runChecks("2027-05-10", [stop("a", "Beijing", "CN", 29)]);
    expect(result.checks.find((c) => c.kind === "visa-days")!.level).toBe("ok");
  });

  it("warns when the trip enters after the visa-free policy end date", () => {
    const result = runChecks("2027-05-10", MAIN);
    const policy = result.checks.find((c) => c.kind === "visa-policy");
    expect(policy).toMatchObject({ level: "warn" });
    // In words, with the year: the rule ends in one year and the trip is in the next.
    expect(policy!.detail).toContain("Dec 31, 2026");
    expect(policy!.detail).toContain("May 14, 2027");
  });

  it("does not warn about the policy when the entry is before its end date", () => {
    const result = runChecks("2026-11-20", [stop("a", "Beijing", "CN", 5)]);
    expect(result.checks.some((c) => c.kind === "visa-policy")).toBe(false);
  });
});

describe("fixed-date events", () => {
  it("fits the NPB game on Thu May 13 inside Tokyo May 10 to 14", () => {
    const result = runChecks("2027-05-10", MAIN);
    expect(result.events.find((e) => e.activityId === "act-npb")).toMatchObject({
      fits: true,
      stopArrive: "2027-05-10",
      stopDepart: "2027-05-14",
      whenLabel: "Thu May 13",
    });
  });

  it("counts an event on the arrival day and on the departure day", () => {
    expect(eventFits({ on: "2027-05-10" }, "2027-05-10", "2027-05-14")).toBe(true);
    expect(eventFits({ on: "2027-05-14" }, "2027-05-10", "2027-05-14")).toBe(true);
    expect(eventFits({ on: "2027-05-15" }, "2027-05-10", "2027-05-14")).toBe(false);
  });

  it("matches date windows that overlap the stop", () => {
    expect(eventFits({ from: "2027-05-09", to: "2027-05-23" }, "2027-05-10", "2027-05-14")).toBe(true);
    expect(eventFits({ from: "2027-05-15", to: "2027-05-23" }, "2027-05-10", "2027-05-14")).toBe(false);
  });

  it("matches recurring weekdays (Happy Valley races on Wednesdays)", () => {
    // Hong Kong on the Main route: Wed Jun 2 to Sat Jun 5.
    expect(eventFits({ weekdays: [3] }, "2027-06-02", "2027-06-05")).toBe(true);
    expect(eventFits({ weekdays: [3] }, "2027-06-03", "2027-06-05")).toBe(false);
    expect(whenLabel({ weekdays: [3] })).toBe("Every Wed");
  });

  it("flags a planned event that moves outside its stop after a reorder", () => {
    const [tokyo, beijing, ...rest] = MAIN;
    const result = runChecks("2027-05-10", [beijing!, tokyo!, ...rest]);
    const npb = result.checks.find((c) => c.activityId === "act-npb")!;
    expect(npb.level).toBe("error");
    expect(npb.title).toContain("outside your dates");
  });

  it("ignores planned activities without a fixed date", () => {
    const result = runChecks("2027-05-10", [stop("a", "Tokyo", "JP", 2, { planned: [{ id: "x", title: "Ramen", when: null }] })]);
    expect(result.events).toHaveLength(0);
  });
});

describe("runChecks summary", () => {
  it("reports total nights and the return date", () => {
    const result = runChecks("2027-05-10", MAIN);
    expect(result.checks.find((c) => c.kind === "total-nights")!.title).toBe("40 nights");
    expect(result.checks.find((c) => c.kind === "return-date")!.title).toBe("Home Jun 19");
    // The only non-ok item on Main is the policy end-date warning.
    expect(result.level).toBe("warn");
  });
});

describe("entry rules beyond visa-free days", () => {
  const stop = (id: string, iso: string, name: string, nights: number, visaRule: VisaRule | null): RuleStop => ({ id, nights, cityName: `${name} city`, countryIso: iso, countryName: name, visaRule });
  const JP: VisaRule = { visaFreeDays: 90, kind: "visa-free", passport: "CA" };
  const VN: VisaRule = { visaFreeDays: 90, kind: "e-visa", passport: "CA", note: "Get an e-visa before you go.", sourceUrl: "https://travel.gc.ca/destinations/vietnam", checkedOn: "2026-12-05" };
  const TH: VisaRule = { visaFreeDays: 30, kind: "visa-free", arrivalForm: "TDAC, within 3 days before arrival." };

  it("carries what a country needs into the summary, and treats an older rule as visa-free", () => {
    const schedule = computeSchedule("2027-05-10", [stop("a", "VN", "Vietnam", 4, VN), stop("b", "CN", "China", 3, { visaFreeDays: 30 })]);
    const [vn, cn] = visaSummaries(schedule);
    expect(vn).toMatchObject({ countryIso: "VN", kind: "e-visa", passport: "CA", note: "Get an e-visa before you go.", sourceUrl: "https://travel.gc.ca/destinations/vietnam", checkedOn: "2026-12-05", limitDays: 90 });
    expect(cn).toMatchObject({ countryIso: "CN", kind: "visa-free", limitDays: 30 });
    expect(cn).not.toHaveProperty("note");
    expect(entryKindLabel("e-visa")).toBe("E-visa before you go");
    expect(entryKindLabel("visa-on-arrival")).toBe("Visa on arrival");
  });

  it("warns about coming back only where each entry is short or needs a visa", () => {
    const entriesWarning = (stops: RuleStop[]) => runChecks("2027-05-10", stops).checks.filter((c) => c.kind === "visa-entries").map((c) => `${c.title}: ${c.detail}`);
    // Japan twice, 90 days visa-free each time: nothing to say.
    expect(entriesWarning([stop("a", "JP", "Japan", 3, JP), stop("b", "KR", "South Korea", 2, null), stop("c", "JP", "Japan", 3, JP)])).toEqual([]);
    // Thailand twice: each entry is its own 30 days.
    expect(entriesWarning([stop("a", "TH", "Thailand", 3, TH), stop("b", "KR", "South Korea", 2, null), stop("c", "TH", "Thailand", 3, TH)])).toEqual([
      "2 entries into Thailand: Each entry is its own visa-free stay; consider merging the visits.",
    ]);
    // Vietnam twice: a single-entry e-visa covers one.
    expect(entriesWarning([stop("a", "VN", "Vietnam", 3, VN), stop("b", "KR", "South Korea", 2, null), stop("c", "VN", "Vietnam", 3, VN)])).toEqual([
      "2 entries into Vietnam: Each entry needs its own visa unless you get a multiple-entry one; consider merging the visits.",
    ]);
    expect(reentryMatters({ limitDays: 90, kind: "visa-free" })).toBe(false);
    expect(reentryMatters({ limitDays: 90, kind: "visa-free", entriesUntil: "2026-12-31" })).toBe(true);
  });

  it("says what is known about a policy's end date, and words an overstay by what the country needs", () => {
    const cn: VisaRule = { visaFreeDays: 30, entriesUntil: "2026-12-31", untilNote: "An extension was reported; check before booking." };
    const policy = runChecks("2027-05-10", [stop("a", "CN", "China", 3, cn)]).checks.find((c) => c.kind === "visa-policy")!;
    expect(policy.detail).toBe("Entries qualify until Dec 31, 2026; this entry is on May 10, 2027. An extension was reported; check before booking.");
    const over = runChecks("2027-05-10", [stop("a", "VN", "Vietnam", 95, VN)]).checks.find((c) => c.kind === "visa-days")!;
    expect(over.level).toBe("error");
    expect(over.detail).toContain("6 days over the stay the visa allows");
  });
});

describe("areas that count days together (Schengen) and rolling windows", () => {
  const stop = (id: string, iso: string, name: string, nights: number, visaRule: VisaRule | null): RuleStop => ({ id, nights, cityName: `${name} city`, countryIso: iso, countryName: name, visaRule });
  const SCHENGEN: VisaRule = { visaFreeDays: 90, windowDays: 180, zone: "schengen", zoneName: "Schengen area", kind: "visa-free", passport: "CA" };
  const GB: VisaRule = { visaFreeDays: 180, kind: "eta", passport: "CA" };
  const TR: VisaRule = { visaFreeDays: 90, windowDays: 180, kind: "visa-free", passport: "CA" };
  const FR = (id: string, n: number) => stop(id, "FR", "France", n, SCHENGEN);
  const IT = (id: string, n: number) => stop(id, "IT", "Italy", n, SCHENGEN);
  const ES = (id: string, n: number) => stop(id, "ES", "Spain", n, SCHENGEN);
  const UK = (id: string, n: number) => stop(id, "GB", "United Kingdom", n, GB);

  it("treats France, Italy and Spain in a row as one Schengen entry", () => {
    const [area, ...rest] = visaSummaries(computeSchedule("2027-05-10", [FR("a", 4), IT("b", 5), ES("c", 3)]));
    expect(rest).toEqual([]);
    expect(area).toMatchObject({ countryIso: "SCHENGEN", countryName: "Schengen area", zone: "schengen", members: ["FR", "IT", "ES"], limitDays: 90, windowDays: 180 });
    expect(area!.entries).toHaveLength(1);
    expect(area!.entries[0]).toMatchObject({ stopIds: ["a", "b", "c"], cities: ["France city", "Italy city", "Spain city"], days: 13, usedDays: 13, overLimit: false });
    expect(runChecks("2027-05-10", [FR("a", 4), IT("b", 5), ES("c", 3)]).checks.find((c) => c.kind === "visa-days")!.title).toBe("Schengen area entry 1: 13 of 90 days in 180");
  });

  it("adds up the days across separate entries, with London in between", () => {
    const schedule = computeSchedule("2027-05-10", [FR("a", 50), UK("b", 10), IT("c", 45)]);
    const summaries = visaSummaries(schedule);
    const area = visaSummaryFor(summaries, "IT")!;
    expect(visaSummaryFor(summaries, "FR")).toBe(area);
    expect(area.entries.map((e) => [e.days, e.usedDays, e.overLimit])).toEqual([
      [51, 51, false],
      [46, 97, true],
    ]);
    const checks = runChecks("2027-05-10", [FR("a", 50), UK("b", 10), IT("c", 45)]).checks;
    const over = checks.find((c) => c.id === "visa-days-SCHENGEN-2")!;
    expect(over).toMatchObject({ level: "error", title: "Schengen area entry 2: 97 of 90 days in 180", stopId: "c" });
    expect(over.detail).toContain("7 days over the visa-free limit");
    // The UK's ETA is its own country, 11 of 180, and coming back to Schengen raises no separate entries warning.
    expect(checks.find((c) => c.id === "visa-days-GB-1")!.title).toBe("United Kingdom entry 1: 11 of 180 days");
    expect(checks.filter((c) => c.kind === "visa-entries")).toEqual([]);
  });

  it("counts a day once when one entry ends and the next starts on it", () => {
    // Paris to Rome via a day trip nowhere: two Schengen entries that touch on the same day.
    const area = visaSummaries(computeSchedule("2027-05-10", [FR("a", 2), stop("x", "CH", "Elsewhere", 0, null), IT("b", 2)]))[0]!;
    expect(area.entries.map((e) => e.usedDays)).toEqual([3, 5]);
  });

  it("forgets days that have left the 180-day window", () => {
    // 80 days in France, 120 days away, then 80 days in Italy: the first stay has left the window by the second's end.
    const area = visaSummaries(computeSchedule("2027-01-01", [FR("a", 79), stop("x", "CA", "Canada", 120, null), IT("b", 79)]))[0]!;
    expect(area.entries.map((e) => [e.usedDays, e.overLimit])).toEqual([
      [80, false],
      [80, false],
    ]);
    // With only 60 days away, part of the first stay is still inside the window.
    const tight = visaSummaries(computeSchedule("2027-01-01", [FR("a", 79), stop("x", "CA", "Canada", 60, null), IT("b", 79)]))[0]!;
    expect(tight.entries[1]!.overLimit).toBe(true);
  });

  it("applies a country's own rolling window across its entries (Turkiye)", () => {
    const tr = (id: string, n: number) => stop(id, "TR", "Turkiye", n, TR);
    const [summary] = visaSummaries(computeSchedule("2027-05-10", [tr("a", 50), UK("b", 5), tr("c", 45)]));
    expect(summary!.entries.map((e) => [e.usedDays, e.overLimit])).toEqual([
      [51, false],
      [97, true],
    ]);
  });

  it("finds a fix that brings the area back under its limit", () => {
    const stops = [FR("a", 50), UK("b", 10), IT("c", 45)];
    const check = runChecks("2027-05-10", stops).checks.find((c) => c.kind === "visa-days" && c.level === "error")!;
    const fixes = fixesFor("2027-05-10", stops, check);
    expect(fixes.length).toBeGreaterThan(0);
    for (const f of fixes) {
      const after = stops.map((s) => ({ ...s, nights: f.changes.find((c) => c.stopId === s.id)?.nights ?? s.nights }));
      expect(runChecks("2027-05-10", after).checks.some((c) => c.kind === "visa-days" && c.level === "error")).toBe(false);
    }
  });

  it("does not warn about coming back for an ETA or a rolling window", () => {
    expect(reentryMatters({ limitDays: 180, kind: "eta" })).toBe(false);
    expect(reentryMatters({ limitDays: 30, kind: "eta" })).toBe(true);
    expect(reentryMatters({ limitDays: 90, kind: "visa-free", windowDays: 180 })).toBe(false);
  });
});
