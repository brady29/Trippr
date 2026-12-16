import type { Part } from "@google/genai";
import type { RouteView, TripDetail, TripSetupResult, TripSetupStatus } from "@gadaboo/contracts";
import { addDays } from "@gadaboo/rules";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchPlace, type PlannerModel, type PlannerRequest, type PlannerTurn } from "../src/services/setup/gemini-planner";
import { signIn, startHarness, type Harness } from "./harness";

/** A scripted planner model: each turn answers from the script; the tools it asks for run for real. */
function scriptedModel() {
  const requests: PlannerRequest[] = [];
  let script: ((req: PlannerRequest) => PlannerTurn)[] = [];
  let fail: Error | null = null;
  const model: PlannerModel = {
    name: "gemini-test",
    async turn(request) {
      // The request is reused between turns, so keep a copy of what was sent each time.
      requests.push({ ...request, contents: [...request.contents] });
      if (fail) throw fail;
      const next = script.shift();
      if (!next) throw new Error("script ran out");
      return next(request);
    },
  };
  return {
    model,
    requests,
    play(turns: ((req: PlannerRequest) => PlannerTurn)[]) {
      script = turns;
      fail = null;
      requests.length = 0;
    },
    failWith(error: Error) {
      fail = error;
      requests.length = 0;
    },
  };
}

const toolUse = (id: string, name: string, args: Record<string, unknown>): Part => ({ functionCall: { id, name, args }, thoughtSignature: `sig-${id}` });
const text = (t: string): Part => ({ text: t });
/** The function responses in the last user turn of a request. */
const responses = (req: PlannerRequest) => (req.contents.at(-1)!.parts ?? []).map((p) => p.functionResponse!);

const START = "2027-05-01";
const quiz = {
  name: "Japan with friends",
  startDate: START,
  latestReturn: "2027-05-15",
  travellers: 4,
  homeCityCode: "HKG",
  styleStay: 3,
  styleFood: 2,
  styleActivities: 3,
  styleFlight: 2,
  mustDos: [{ cityCode: "UKY", title: "Aoi Matsuri", from: "2027-05-10", to: "2027-05-10" }],
  setup: {
    cityCodes: ["TYO"],
    countries: ["JP"],
    notes: "Somewhere with good food",
    interests: ["food", "culture"],
    pace: "balanced",
    budget: { mode: "set", amountCad: 12000, per: "group" },
    plan: true,
  },
};

describe("trip setup with the Gemini planner", () => {
  let h: Harness;
  let owner: Awaited<ReturnType<typeof signIn>>;
  const fake = scriptedModel();

  beforeAll(async () => {
    h = await startHarness({ plannerModel: fake.model });
    owner = await signIn(h.app, "Setup Owner");
  });
  afterAll(async () => {
    await h?.close();
  });

  let tripId: string;

  it("saves the quiz without drafting anything when the planner will run", async () => {
    const res = await owner.api.post<{ id: string; routeId: string; setup?: string }>("/trips", quiz);
    expect(res.status).toBe(201);
    expect(res.body.setup).toBe("ready");
    tripId = res.body.id;
    const trip = (await owner.api.get<TripDetail>(`/trips/${tripId}`)).body;
    expect(trip.trip).toMatchObject({ homeCity: "Hong Kong", homeCityCode: "HKG", styleFlight: 2, budgetPerPerson: 3000, budgetMode: "set", travellers: 4 });
    expect(trip.routes[0]!.stopCount).toBe(0);
    const status = (await owner.api.get<TripSetupStatus>(`/trips/${tripId}/setup`)).body;
    expect(status.state).toBe("ready");
    expect(status.answers).toMatchObject({ pace: "balanced", interests: ["food", "culture"], mustDos: [{ cityCode: "UKY" }] });
  });

  it("runs the agent: its tool calls are answered from Gadaboo's data, then the plan is written to the trip", async () => {
    fake.play([
      () => ({
        finishReason: "STOP",
        parts: [toolUse("t1", "cities_in_country", { country_iso: "JP", limit: 10 }), toolUse("t2", "travel_between", { from: "HOME", to: "TYO" })],
      }),
      (req) => {
        // The model's turn went back unchanged (signatures too), then both answers in one user turn, before the plan.
        expect(req.contents.at(-2)).toMatchObject({ role: "model", parts: [{ thoughtSignature: "sig-t1" }, { thoughtSignature: "sig-t2" }] });
        const results = responses(req);
        expect(results.map((r) => [r.id, r.name])).toEqual([
          ["t1", "cities_in_country"],
          ["t2", "travel_between"],
        ]);
        expect(JSON.stringify(results[0]!.response)).toContain("Osaka");
        expect(results[1]!.response!.output).toMatchObject({ from: "Hong Kong", to: "Tokyo" });
        return {
          parts: [toolUse("t3", "city_details", { city_codes: ["TYO", "OSA", "XXX"] })],
          // Google Maps grounding found the market: its idea gets the link.
          places: [{ title: "Kuromon Ichiba Market", uri: "https://maps.google.com/?cid=123", placeId: "places/abc" }],
        };
      },
      (req) => {
        const details = responses(req)[0]!.response!.output as { code: string; knownAreas: { name: string }[]; dailyPerPersonCad: number }[];
        expect(details.map((d: { code: string }) => d.code)).toEqual(["TYO", "OSA"]);
        expect(details[0]!.knownAreas.map((a: { name: string }) => a.name)).toContain("Asakusa");
        expect(details[0]!.dailyPerPersonCad).toBeGreaterThan(50);
        return {
          finishReason: "STOP",
          parts: [
            text(
              JSON.stringify({
                summary: "Tokyo first, Kyoto for the festival, then Osaka to eat.",
                cities: [
                  { cityCode: "TYO", nights: 5, why: "The big city first." },
                  { cityCode: "UKY", nights: 3, why: "For Aoi Matsuri." },
                  { cityCode: "OSA", nights: 4, why: "Street food." },
                  { cityCode: "ZZZ", nights: 2, why: "Not a real place." },
                ],
                stays: [
                  { cityCode: "TYO", name: "Asakusa", why: "Old Tokyo, near temples.", vibes: ["culture", "quiet"] },
                  { cityCode: "OSA", name: "Namba", why: "Right by Dotonbori's food stalls.", vibes: ["food", "nightlife!"] },
                  { cityCode: "SEL", name: "Hongdae", why: "Not on this route.", vibes: [] },
                ],
                ideas: [
                  { cityCode: "TYO", title: "Tsukiji outer market breakfast", tags: ["food"], why: "You like food." },
                  { cityCode: "OSA", title: "Kuromon Market", tags: ["Food", "markets"], why: "Grazing." },
                  { cityCode: "UKY", title: "Fushimi Inari at sunrise", tags: ["culture"], why: "Before the crowds." },
                ],
                tips: ["A 7-day Japan Rail Pass rarely pays off on this route; buy single tickets."],
              }),
            ),
          ],
        };
      },
    ]);
    const res = await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`);
    expect(res.status).toBe(200);
    const r = res.body;
    expect(r).toMatchObject({ planner: "gemini", model: "gemini-test", fellBack: null });
    expect(fake.requests).toHaveLength(3);
    // The system prompt and tools are the same every turn (so they cache), with Maps and Search grounding, and the
    // output is structured.
    expect(fake.requests[0]!.functions.map((t) => t.name)).toEqual(["search_places", "cities_in_country", "city_details", "travel_between"]);
    expect(fake.requests[0]!.functions.every((t) => t.parametersJsonSchema)).toBe(true);
    expect(fake.requests[0]!.grounding).toEqual([{ googleMaps: {} }, { googleSearch: {} }]);
    expect(fake.requests[0]!.toolMode).toBe("AUTO");
    expect(fake.requests[0]!.outputSchema).toMatchObject({ required: ["summary", "cities", "stays", "ideas", "tips"] });
    expect(fake.requests[0]!.contents[0]!.parts![0]!.text).toContain("Aoi Matsuri");

    // Unknown places are left out; the must-do stays on its day and the dates fill exactly.
    expect(r.stops.map((s) => s.cityCode)).toEqual(["TYO", "UKY", "OSA"]);
    expect(r.stops.reduce((n, s) => n + s.nights, 0)).toBe(14);
    const kyoto = r.stops.find((s) => s.cityCode === "UKY")!;
    expect(kyoto.arrive <= "2027-05-10" && addDays(kyoto.arrive, kyoto.nights) > "2027-05-10").toBe(true);
    expect(kyoto.mustDos).toEqual(["Aoi Matsuri"]);

    // Stays only for cities on the route, with tidy vibes.
    expect(r.stays.map((s) => `${s.cityCode}:${s.name}`)).toEqual(["TYO:Asakusa", "OSA:Namba"]);
    expect(r.stays[1]!.vibes).toEqual(["food", "nightlife"]);
    expect(r.ideas.map((i) => i.title)).toEqual(["Tsukiji outer market breakfast", "Kuromon Market", "Fushimi Inari at sunrise"]);

    // Flights from home and back, in premium economy, for four.
    expect(r.flights.map((f) => f.kind)).toEqual(["out", "home"]);
    expect(r.flights[0]).toMatchObject({ from: "Hong Kong", to: "Tokyo", cabin: "Premium economy" });
    expect(r.flights[0]!.groupCad).toBe(r.flights[0]!.perPersonCad * 4);
    expect(r.estimate).toMatchObject({ travellers: 4, budgetPerPerson: 3000 });
    expect(r.estimate.perPerson).toBeGreaterThan(0);
    expect(r.tips[0]).toMatch(r.estimate.overBy ? /over the budget/ : /Rail Pass/);

    // It's all in the trip: stops on the current route, the must-do planned, areas and ideas in the library.
    const view = (await owner.api.get<RouteView>(`/routes/${r.routeId}`)).body;
    expect(view.route.isCurrent).toBe(true);
    expect(view.stops.map((s) => s.city.code)).toEqual(["TYO", "UKY", "OSA"]);
    expect(view.stops[0]!.arriveMode).toBe("flight");
    expect(view.stops[1]!.planned.map((p) => p.title)).toEqual(["Aoi Matsuri"]);
    expect(view.stops[1]!.planned[0]!.day).not.toBeNull();
    // The estimate now counts the flight from home (the trip knows where home is).
    expect(view.estimate.notIncluded).toEqual([]);
    const tokyo = (await owner.api.get<{ name: string; note: string | null }[]>(`/cities/TYO/areas?tripId=${tripId}`)).body;
    const osaka = (await owner.api.get<{ name: string; note: string | null }[]>(`/cities/OSA/areas?tripId=${tripId}`)).body;
    expect(tokyo.map((a) => a.name)).toEqual(["Asakusa"]);
    expect(osaka[0]!.note).toContain("Dotonbori");
    const ideas = (await owner.api.get<{ title: string; tags: string[]; url: string | null }[]>(`/trips/${tripId}/activities`)).body;
    expect([...ideas.find((a) => a.title === "Kuromon Market")!.tags].sort()).toEqual(["food", "markets", "suggested"]);
    expect(ideas.find((a) => a.title === "Kuromon Market")!.url).toBe("https://maps.google.com/?cid=123");
    expect(ideas.find((a) => a.title === "Fushimi Inari at sunrise")!.url ?? null).toBeNull();

    const status = (await owner.api.get<TripSetupStatus>(`/trips/${tripId}/setup`)).body;
    expect(status.state).toBe("done");
    expect(status.result?.summary).toBe("Tokyo first, Kyoto for the festival, then Osaka to eat.");
    expect(status.steps.every((s) => s.status === "done")).toBe(true);
  });

  it("falls back to the rules when the model fails, and plans again on a new route", async () => {
    fake.failWith(new Error("Vertex AI is unavailable"));
    const res = await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`, {
      answers: { ...quiz.setup, cityCodes: ["TYO", "OSA"], countries: [] },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ planner: "rules", fellBack: "Vertex AI is unavailable" });
    // The first plan's route had stops, so this one is new and the must-do is kept.
    const trip = (await owner.api.get<TripDetail>(`/trips/${tripId}`)).body;
    expect(trip.routes).toHaveLength(2);
    expect(res.body.routeId).not.toBe(trip.routes.find((r) => r.isCurrent)!.id);
    expect(new Set(res.body.stops.map((s) => s.cityCode))).toEqual(new Set(["TYO", "UKY", "OSA"]));
    expect(res.body.tips.join(" ")).toContain("Somewhere with good food");
    // Tokyo's known neighbourhoods, best match for food and culture first.
    expect(res.body.stays.filter((s) => s.cityCode === "TYO").map((s) => s.name)).toContain("Asakusa");
  });

  it("only lets the owner plan, and anyone on the trip read the result", async () => {
    const friend = await signIn(h.app, "Setup Friend");
    // Someone not on the trip can't even see that it exists.
    expect((await friend.api.get(`/trips/${tripId}/setup`)).status).toBe(404);
    const invite = await owner.api.post(`/trips/${tripId}/invites`, { role: "editor" });
    await friend.api.post(`/invites/${invite.body.token}/accept`);
    expect((await friend.api.get<TripSetupStatus>(`/trips/${tripId}/setup`)).body.state).toBe("done");
    expect((await friend.api.post(`/trips/${tripId}/setup`)).status).toBe(403);
  });

  it("tells the planner who's going from their taste quizzes, and fills empty interests from them", async () => {
    const pal = await signIn(h.app, "Setup Pal");
    const invite = await owner.api.post(`/trips/${tripId}/invites`, { role: "viewer" });
    await pal.api.post(`/invites/${invite.body.token}/accept`);
    await owner.api.put("/me/taste", { pace: "packed", tags: ["nightlife"], diet: ["vegetarian"], allergies: "peanuts", persona: "Night owl with a sweet tooth" });
    await pal.api.put("/me/taste", { tags: ["art", "nightlife"] });
    fake.failWith(new Error("Vertex AI is unavailable"));
    const res = await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`, { answers: { ...quiz.setup, interests: [] } });
    expect(res.status).toBe(200);
    const brief = JSON.parse(fake.requests[0]!.contents[0]!.parts![0]!.text!.slice(fake.requests[0]!.contents[0]!.parts![0]!.text!.indexOf("{")));
    expect(brief.interests).toEqual(["Nightlife", "Art and design"]);
    expect(brief.whoIsGoing).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Setup Owner", persona: "Night owl with a sweet tooth", interests: ["Nightlife"], diet: ["Vegetarian"] }),
        expect.objectContaining({ name: "Setup Pal", interests: ["Art and design", "Nightlife"] }),
      ]),
    );
    expect(JSON.stringify(brief)).not.toContain("peanuts");
  });

  it("finds countries by name", async () => {
    const res = await owner.api.get<{ iso: string; name: string }[]>("/countries?q=jap");
    expect(res.body[0]).toMatchObject({ iso: "JP", name: "Japan" });
  });

  it("still drafts must-dos straight away when the planner isn't asked to run", async () => {
    const res = await owner.api.post<{ id: string; routeId: string; setup?: string }>("/trips", { ...quiz, setup: { ...quiz.setup, plan: false } });
    expect(res.body.setup).toBeUndefined();
    const view = (await owner.api.get<RouteView>(`/routes/${res.body.routeId}`)).body;
    expect(view.stops.map((s) => s.city.code)).toEqual(["UKY"]);
    expect((await owner.api.get<TripSetupStatus>(`/trips/${res.body.id}/setup`)).body.state).toBe("ready");
  });
});

describe("trip setup with the rules planner alone", () => {
  let h: Harness;
  let owner: Awaited<ReturnType<typeof signIn>>;

  beforeAll(async () => {
    h = await startHarness();
    owner = await signIn(h.app, "Rules Owner");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("picks well-known cities in the countries named, in order from home", async () => {
    const created = await owner.api.post<{ id: string }>("/trips", {
      name: "Vietnam",
      startDate: START,
      latestReturn: "2027-05-13",
      travellers: 2,
      homeCityCode: "HKG",
      setup: { countries: ["VN"], interests: ["food"], pace: "balanced", budget: { mode: "flexible" } },
    });
    const r = (await owner.api.post<TripSetupResult>(`/trips/${created.body.id}/setup`)).body;
    expect(r.planner).toBe("rules");
    expect(r.fellBack).toBeNull();
    expect(r.stops.length).toBeGreaterThanOrEqual(3);
    expect(r.stops.every((s) => s.countryIso === "VN")).toBe(true);
    expect(r.stops.reduce((n, s) => n + s.nights, 0)).toBe(12);
    // Hanoi is the nearest to Hong Kong, so it comes first.
    expect(r.stops[0]!.cityCode).toBe("HAN");
    expect(r.estimate.budgetPerPerson).toBeNull();
    const trip = (await owner.api.get<TripDetail>(`/trips/${created.body.id}`)).body.trip;
    expect(trip.budgetMode).toBe("flexible");
    expect(trip.budgetPerPerson ?? null).toBeNull();
  });

  it("leaves the route empty, and says so, when there's nothing to start from", async () => {
    const created = await owner.api.post<{ id: string }>("/trips", { name: "Somewhere", startDate: START, setup: { notes: "beaches?" } });
    const r = (await owner.api.post<TripSetupResult>(`/trips/${created.body.id}/setup`)).body;
    expect(r.stops).toEqual([]);
    expect(r.summary).toMatch(/Add your first stop/);
    expect(r.flights).toEqual([]);
  });

  it("refuses to plan a trip made without the quiz", async () => {
    const created = await owner.api.post<{ id: string }>("/trips", { name: "Plain", startDate: START });
    expect((await owner.api.get<TripSetupStatus>(`/trips/${created.body.id}/setup`)).body.state).toBe("none");
    expect((await owner.api.post(`/trips/${created.body.id}/setup`)).status).toBe(400);
  });
});

describe("Maps links for planned ideas", () => {
  const places = [
    { title: "Kuromon Ichiba Market", uri: "https://maps.google.com/?cid=1", placeId: null },
    { title: "Fushimi Inari-taisha", uri: "https://maps.google.com/?cid=2", placeId: null },
    { title: "Tokyo Tower", uri: "https://maps.google.com/?cid=3", placeId: null },
  ];

  it("matches an idea to the place with the same name, or every word of one name in the other", () => {
    expect(matchPlace("Tokyo Tower", places)?.uri).toBe("https://maps.google.com/?cid=3");
    expect(matchPlace("Sunset at Tokyo Tower", places)?.uri).toBe("https://maps.google.com/?cid=3");
    expect(matchPlace("Fushimi Inari-taisha", places)?.uri).toBe("https://maps.google.com/?cid=2");
    expect(matchPlace("Kuromon Market", places)?.uri).toBe("https://maps.google.com/?cid=1");
  });

  it("leaves ideas it can't match without a link", () => {
    expect(matchPlace("Tokyo Skytree", places)).toBeNull();
    expect(matchPlace("Fushimi Inari at sunrise", places)).toBeNull();
    expect(matchPlace("Market", places)).toBeNull();
    expect(matchPlace("Inn", places)).toBeNull();
  });
});
