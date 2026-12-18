import { createActivityBody, createAreaBody } from "@gadaboo/contracts";
import type { MustDo } from "@gadaboo/rules";
import { describe, expect, it } from "vitest";
import {
  EMPTY_PLAN_MESSAGE,
  nextStep,
  report,
  type Attempt,
  type Brief,
  type Place,
  type Settled,
} from "../src/services/setup/core";
import type { KnownArea } from "../src/services/setup/tools";
import type { Plan } from "../src/services/setup/types";

const city = (
  code: string,
  name: string,
  lat: number,
  lon: number,
  countryIso = "JP",
): Place => ({ code, name, countryIso, lat, lon });
const TYO = city("TYO", "Tokyo", 35.68, 139.76);
const UKY = city("UKY", "Kyoto", 35.01, 135.77);
const OSA = city("OSA", "Osaka", 34.69, 135.5);
const FUK = city("FUK", "Fukuoka", 33.59, 130.4);
const YVR = city("YVR", "Vancouver", 49.28, -123.12, "CA");

const places = (extra: Record<string, Place | null> = {}) =>
  new Map<string, Place | null>([
    ["TYO", TYO],
    ["UKY", UKY],
    ["OSA", OSA],
    ["FUK", FUK],
    ["ZZZ", null],
    ["XXX", null],
    ["QQQ", null],
    ...Object.entries(extra),
  ]);

const areas: Record<string, KnownArea[]> = {
  TYO: [
    {
      city: "TYO",
      name: "Asakusa",
      vibes: ["culture"],
      lat: 35.71,
      lon: 139.79,
    },
  ],
};

const brief = (over: Partial<Brief> = {}): Brief => ({
  startDate: "2027-05-01",
  latestReturn: "2027-05-15",
  shape: "tour",
  travellers: 2,
  pace: "balanced",
  home: YVR,
  picked: { cityCodes: ["TYO", "OSA"], countries: [] },
  mustDos: [],
  budgetPerPerson: null,
  tripHasBudget: false,
  currentRoute: { id: "rt_1", stops: 0 },
  knownAreas: (code) => areas[code] ?? [],
  hasModel: true,
  ...over,
});

const plan = (over: Partial<Plan> = {}): Plan => ({
  summary: "A plan.",
  cities: [],
  stays: [],
  ideas: [],
  tips: [],
  ...over,
});
const gemini = (p: Plan): Attempt => ({
  planner: "gemini",
  model: "gemini-test",
  plan: p,
});
const rules = (p: Plan): Attempt => ({
  planner: "rules",
  model: null,
  plan: p,
});

function settled(b: Brief, attempts: Attempt[], p = places()): Settled {
  const next = nextStep(b, attempts, p);
  if (next.kind !== "settled")
    throw new Error(`expected settled, got ${next.kind}`);
  return next.plan;
}

/** Every must-do is placed on a stop or missed, once. */
function eachOnce(b: Brief, s: Settled) {
  const seen = [
    ...s.stops.flatMap((x) => x.mustDos.map((m) => m.title)),
    ...s.missed.map((m) => m.mustDo.title),
  ];
  expect([...seen].sort()).toEqual(b.mustDos.map((m) => m.title).sort());
}

const nights = (s: Settled) => s.stops.reduce((n, x) => n + x.nights, 0);

describe("nextStep: the plan", () => {
  it("fits the model's known cities around a must-do and lists the unknown ones", () => {
    const festival: MustDo = {
      cityCode: "UKY",
      title: "Aoi Matsuri",
      from: "2027-05-08",
      to: "2027-05-08",
    };
    const b = brief({ mustDos: [festival] });
    expect(nextStep(b, [], places())).toEqual({
      kind: "ask",
      planner: "gemini",
    });
    const s = settled(b, [
      gemini(
        plan({
          cities: [
            { cityCode: "TYO", nights: 5 },
            { cityCode: "UKY", nights: 3 },
            { cityCode: "OSA", nights: 4 },
            { cityCode: "ZZZ", nights: 2 },
          ],
        }),
      ),
    ]);
    expect(s.stops.map((x) => x.cityCode)).toEqual(["TYO", "UKY", "OSA"]);
    expect(nights(s)).toBe(14);
    const kyoto = s.stops.find((x) => x.cityCode === "UKY")!;
    expect(kyoto.mustDos).toEqual([{ ...festival, day: 2 }]);
    expect(kyoto.arrive).toBe("2027-05-07");
    expect(s.unknown).toEqual(["ZZZ"]);
    expect(s).toMatchObject({
      planner: "gemini",
      model: "gemini-test",
      fellBack: null,
      target: { use: "rt_1" },
      missed: [],
    });
    eachOnce(b, s);
  });

  it("asks the rules when the model fails, and says why it fell back", () => {
    const b = brief();
    const failed: Attempt = {
      planner: "gemini",
      model: "gemini-test",
      failed: "timeout",
      message: "The planner took too long",
    };
    expect(nextStep(b, [failed], places())).toEqual({
      kind: "ask",
      planner: "rules",
    });
    const s = settled(b, [
      failed,
      rules(
        plan({
          summary: "Rules.",
          cities: [{ cityCode: "TYO" }, { cityCode: "OSA" }],
        }),
      ),
    ]);
    expect(s).toMatchObject({
      planner: "rules",
      model: null,
      summary: "Rules.",
      fellBack: { reason: "timeout", message: "The planner took too long" },
    });
    expect(s.stops.map((x) => x.cityCode)).toEqual(["TYO", "OSA"]);
    expect(nights(s)).toBe(14);
  });

  it("asks the rules when the model names no known city but the group picked some, keeping its ideas on the route", () => {
    const b = brief();
    const model = gemini(
      plan({
        summary: "The model's.",
        cities: [{ cityCode: "XXX", nights: 4 }],
        ideas: [
          {
            cityCode: "TYO",
            title: "Tsukiji Outer Market",
            tags: ["Food", "markets!"],
            why: "Breakfast.",
          },
          { cityCode: "XXX", title: "Nowhere", tags: [] },
        ],
      }),
    );
    expect(nextStep(b, [model], places())).toEqual({
      kind: "ask",
      planner: "rules",
    });
    const s = settled(b, [
      model,
      rules(
        plan({
          summary: "Rules.",
          cities: [{ cityCode: "TYO" }, { cityCode: "OSA" }],
        }),
      ),
    ]);
    expect(s).toMatchObject({
      planner: "rules",
      model: null,
      summary: "Rules.",
      fellBack: { reason: "empty", message: EMPTY_PLAN_MESSAGE },
    });
    expect(s.stops.map((x) => x.cityCode)).toEqual(["TYO", "OSA"]);
    expect(s.ideas).toEqual([
      {
        cityCode: "TYO",
        title: "Tsukiji Outer Market",
        why: "Breakfast.",
        tags: ["suggested", "food", "markets"],
        url: null,
      },
    ]);
    expect(s.unknown).toEqual(["XXX"]);
  });

  it("settles on an empty route when nothing was picked and the model named no cities", () => {
    const b = brief({
      picked: { cityCodes: [], countries: [] },
      currentRoute: { id: "rt_1", stops: 3 },
    });
    const s = settled(b, [gemini(plan({ summary: "Nothing yet." }))]);
    expect(s).toMatchObject({
      planner: "gemini",
      fellBack: null,
      summary: "Nothing yet.",
      stops: [],
      target: { create: "Gadaboo's plan" },
    });
  });

  it("asks the rules first when there is no model, and settles on their plan without a fallback", () => {
    const b = brief({ hasModel: false, currentRoute: null });
    expect(nextStep(b, [], places())).toEqual({
      kind: "ask",
      planner: "rules",
    });
    const s = settled(b, [rules(plan({ cities: [{ cityCode: "OSA" }] }))]);
    expect(s).toMatchObject({
      planner: "rules",
      fellBack: null,
      target: { create: "Gadaboo's plan" },
    });
  });

  it("lists must-dos in unknown cities and after the home-by date as missed, each must-do once", () => {
    const inside: MustDo = {
      cityCode: "UKY",
      title: "Aoi Matsuri",
      from: "2027-05-08",
      to: "2027-05-08",
    };
    const unknown: MustDo = {
      cityCode: "QQQ",
      title: "Secret gig",
      from: "2027-05-05",
      to: "2027-05-05",
    };
    const late: MustDo = {
      cityCode: "OSA",
      title: "Late show",
      from: "2027-05-20",
      to: "2027-05-20",
    };
    const b = brief({ mustDos: [inside, unknown, late] });
    const s = settled(b, [
      gemini(plan({ cities: [{ cityCode: "TYO" }, { cityCode: "UKY" }] })),
    ]);
    expect(s.missed).toEqual([
      { mustDo: unknown, why: "unknown-city" },
      { mustDo: late, why: "outside-dates" },
    ]);
    eachOnce(b, s);
    expect(nights(s)).toBe(14);
  });

  it("cleans the stays: one per name, pins near their city, known vibes, the cap, route cities only", () => {
    const b = brief();
    const s = settled(b, [
      gemini(
        plan({
          cities: [{ cityCode: "TYO" }, { cityCode: "OSA" }],
          stays: [
            {
              cityCode: "TYO",
              name: "Shibuya",
              why: "Lively.",
              vibes: ["nightlife!", "party", "beaches"],
              lat: 35.66,
              lon: 139.7,
            },
            { cityCode: "TYO", name: "shibuya", why: "Again.", vibes: [] },
            {
              cityCode: "TYO",
              name: "Asakusa",
              why: "Old Tokyo.",
              vibes: ["Temples", "rooftop"],
              lat: 37.48,
              lon: 139.79,
            },
            { cityCode: "TYO", name: "Ginza", why: "One too many.", vibes: [] },
            {
              cityCode: "OSA",
              name: "Namba",
              why: "Food.",
              vibes: ["markets"],
              lat: 36.49,
              lon: 135.5,
            },
            {
              cityCode: "FUK",
              name: "Tenjin",
              why: "Not on the route.",
              vibes: [],
            },
          ],
          ideas: Array.from({ length: 7 }, (_, i) => ({
            cityCode: "TYO",
            title: `Idea ${i + 1}`,
            tags: [],
          })),
        }),
      ),
    ]);
    expect(
      s.stays.map((x) => [x.cityCode, x.name, x.vibes, x.lat, x.lon]),
    ).toEqual([
      ["TYO", "Shibuya", ["nightlife", "beach"], 35.66, 139.7],
      // 200 km off: Gadaboo's own pin for Asakusa.
      ["TYO", "Asakusa", ["culture"], 35.71, 139.79],
      // 200 km off and not an area Gadaboo knows: no pin.
      ["OSA", "Namba", ["food"], null, null],
    ]);
    expect(s.ideas).toHaveLength(5);
    for (const x of s.stays)
      expect(createAreaBody.safeParse({ tripId: "tr_1", ...x }).success).toBe(
        true,
      );
    for (const x of s.ideas)
      expect(
        createActivityBody.safeParse({ tripId: "tr_1", ...x }).success,
      ).toBe(true);
  });

  it("stops when the model was stopped", () => {
    const b = brief();
    expect(
      nextStep(
        b,
        [
          {
            planner: "gemini",
            model: "gemini-test",
            failed: "aborted",
            message: "Stopped",
          },
        ],
        places(),
      ),
    ).toEqual({ kind: "stop", error: "Stopped" });
  });

  it("throws when a named city wasn't looked up", () => {
    const b = brief();
    const p = places();
    p.delete("OSA");
    expect(() =>
      nextStep(b, [gemini(plan({ cities: [{ cityCode: "OSA" }] }))], p),
    ).toThrow(/OSA/);
  });
});

describe("report", () => {
  const derived = (perPerson: number) => ({
    flights: [
      {
        kind: "out" as const,
        from: "Vancouver",
        to: "Tokyo",
        km: 7500,
        hours: 13,
        perPersonCad: 900,
        groupCad: 1800,
        cabin: "Economy",
      },
    ],
    estimate: {
      perPerson,
      low: perPerson * 0.8,
      high: perPerson * 1.2,
      group: perPerson * 2,
    },
    createdAt: "2027-01-01T00:00:00.000Z",
  });

  it("puts the over-budget tip first, and saves the quiz budget only onto a trip without one", () => {
    const tips = ["Get a rail pass."];
    const fresh = settled(
      brief({ budgetPerPerson: 3000, tripHasBudget: false }),
      [gemini(plan({ tips, cities: [{ cityCode: "TYO" }] }))],
    );
    expect(fresh.patchBudget).toBe(3000);
    const { result, steps } = report(
      fresh,
      { routeId: "rt_1", stopIds: ["st_1"], areaIds: [], activityIds: [] },
      derived(3400),
    );
    expect(result.estimate).toMatchObject({
      perPerson: 3400,
      budgetPerPerson: 3000,
      overBy: 400,
      travellers: 2,
      group: 6800,
    });
    expect(result.tips[0]).toMatch(/about \$400 per person over the budget/);
    expect(result.tips[1]).toBe("Get a rail pass.");
    expect(result.stops[0]).toMatchObject({
      stopId: "st_1",
      cityCode: "TYO",
      nights: 14,
      arrive: "2027-05-01",
    });
    expect(steps.find((x) => x.key === "budget")!.detail).toBe(
      "About $400 over your budget per person",
    );
    expect(steps.find((x) => x.key === "flights")!.detail).toBe(
      "1 flight in economy",
    );

    const set = settled(brief({ budgetPerPerson: 3000, tripHasBudget: true }), [
      gemini(plan({ tips, cities: [{ cityCode: "TYO" }] })),
    ]);
    expect(set.patchBudget).toBeNull();
    const under = report(
      set,
      { routeId: "rt_1", stopIds: ["st_1"], areaIds: [], activityIds: [] },
      derived(2500),
    );
    expect(under.result.estimate.overBy).toBeNull();
    expect(under.result.tips).toEqual(tips);
  });

  it("reports missed must-dos and the fallback message", () => {
    const b = brief({
      mustDos: [
        {
          cityCode: "QQQ",
          title: "Secret gig",
          from: "2027-05-05",
          to: "2027-05-05",
        },
      ],
    });
    const s = settled(b, [
      {
        planner: "gemini",
        model: "gemini-test",
        failed: "unavailable",
        message: "Vertex AI is unavailable",
      },
      rules(plan({ cities: [{ cityCode: "OSA" }] })),
    ]);
    const { result } = report(
      s,
      { routeId: "rt_2", stopIds: ["st_1"], areaIds: [], activityIds: [] },
      { flights: [], estimate: null, createdAt: "2027-01-01T00:00:00.000Z" },
    );
    expect(result).toMatchObject({
      planner: "rules",
      model: null,
      fellBack: "Vertex AI is unavailable",
      missed: ["Secret gig"],
    });
    expect(result.estimate).toMatchObject({ perPerson: 0, overBy: null });
  });
});
