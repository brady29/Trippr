import type { RouteView, TripDetail, TripSetupDraft, TripSetupResult, TripSetupStatus } from "@gadaboo/contracts";
import { addDays } from "@gadaboo/rules";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RoundRequest, ToolResult } from "../src/ai";
import { createScriptedAdapter } from "../src/ai/scripted";
import { MemberActionError, type MemberSession } from "../src/services/members";
import { EMPTY_PLAN_MESSAGE } from "../src/services/setup/core";
import { matchPlace } from "../src/services/setup/model-planner";
import { client, signIn, startHarness, startInstance, type Harness } from "./harness";
import { memberText } from "./model-kit";
import { STOPPED_MESSAGE } from "../src/services/setup/progress";

/** The tool results in the last entry of a round request's transcript. */
const results = (req: RoundRequest): ToolResult[] => {
  const last = req.transcript.at(-1);
  return last?.role === "tool" ? last.results : [];
};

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
  const fake = createScriptedAdapter();

  beforeAll(async () => {
    // These tests run far more setups than a member's daily allowance (AI_MEMBER_SETUPS), which has its own tests.
    h = await startHarness({ modelAdapter: fake, env: { PLANNER_MODEL: "gemini-test", AI_MEMBER_SETUPS: "1000" } });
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
    let toolFare: number | undefined;
    fake.script("planner", [
      {
        calls: [
          { id: "t1", name: "cities_in_country", args: { country_iso: "JP", limit: 10 } },
          { id: "t2", name: "travel_between", args: { from: "HOME", to: "TYO" } },
        ],
        carry: { signed: "turn-1" },
      },
      (req) => {
        // The model's turn went back unchanged (its carry too), then both answers in one tool turn, before the plan.
        expect(req.transcript.at(-2)).toMatchObject({ role: "model", carry: { signed: "turn-1" }, calls: [{ id: "t1" }, { id: "t2" }] });
        const done = results(req);
        expect(done.map((r) => [r.id, r.name])).toEqual([
          ["t1", "cities_in_country"],
          ["t2", "travel_between"],
        ]);
        expect(JSON.stringify(done[0]!.output)).toContain("Osaka");
        expect(done[1]!.output).toMatchObject({ from: "Hong Kong", to: "Tokyo" });
        const travel = done[1]!.output as { options: { mode: string; perPersonCad: number; priced: string }[] };
        toolFare = travel.options.find((o) => o.mode === "flight")?.perPersonCad;
        return {
          call: { id: "t3", name: "city_details", args: { city_codes: ["TYO", "OSA", "XXX"] } },
          // Google Maps grounding found the market: its idea gets the link.
          places: [{ title: "Kuromon Ichiba Market", url: "https://maps.google.com/?cid=123", placeId: "places/abc" }],
        };
      },
      (req) => {
        const details = results(req)[0]!.output as { code: string; knownAreas: { name: string }[]; dailyPerPersonCad: number }[];
        expect(details.map((d: { code: string }) => d.code)).toEqual(["TYO", "OSA"]);
        expect(details[0]!.knownAreas.map((a: { name: string }) => a.name)).toContain("Asakusa");
        expect(details[0]!.dailyPerPersonCad).toBeGreaterThan(50);
        return {
          answer: {
            summary: "Tokyo first, Kyoto for the festival, then Osaka to eat.",
            cities: [
              { cityCode: "TYO", nights: 5, why: "The big city first." },
              { cityCode: "UKY", nights: 3, why: "For Aoi Matsuri." },
              { cityCode: "OSA", nights: 4, why: "Street food." },
              { cityCode: "ZZZ", nights: 2, why: "Not a real place." },
            ],
            stays: [
              { cityCode: "TYO", name: "Asakusa", why: "Old Tokyo, near temples.", vibes: ["temples", "Quiet", "hipster"] },
              { cityCode: "OSA", name: "Namba", why: "Right by Dotonbori's food stalls.", vibes: ["street food", "nightlife!", "bars"] },
              { cityCode: "SEL", name: "Hongdae", why: "Not on this route.", vibes: [] },
            ],
            ideas: [
              { cityCode: "TYO", title: "Tsukiji outer market breakfast", tags: ["food"], why: "You like food." },
              { cityCode: "OSA", title: "Kuromon Market", tags: ["Food", "markets"], why: "Grazing." },
              { cityCode: "UKY", title: "Fushimi Inari at sunrise", tags: ["culture"], why: "Before the crowds." },
            ],
            tips: ["A 7-day Japan Rail Pass rarely pays off on this route; buy single tickets."],
          },
        };
      },
    ]);
    const res = await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`);
    expect(res.status).toBe(200);
    const r = res.body;
    expect(r).toMatchObject({ planner: "gemini", model: "gemini-test", fellBack: null });
    const requests = fake.requests("planner");
    expect(requests).toHaveLength(3);
    // The instructions and tools are the same every round (so they cache), with map and web grounding, and the
    // output is structured.
    expect(requests[0]!.tools.map((t) => t.name)).toEqual(["search_places", "cities_in_country", "city_details", "travel_between"]);
    expect(requests[0]!.tools.every((t) => t.jsonSchema)).toBe(true);
    expect(requests[2]!.instructions).toEqual(requests[0]!.instructions);
    expect(requests[0]!.ground).toEqual(["maps", "web"]);
    expect(requests[0]!.toolChoice).toBe("auto");
    expect(requests[0]!.outputJsonSchema).toMatchObject({ required: ["summary", "cities", "stays", "ideas", "tips"] });
    // The model never writes Maps links: Gadaboo adds them from the places grounding showed.
    expect(JSON.stringify(requests[0]!.outputJsonSchema)).not.toContain("mapsUrl");
    expect(memberText(requests[0]!)).toContain("Aoi Matsuri");
    // What it nearly always looks up first is in the quiz already: the picked and must-do cities' details, and the
    // wanted country's best-known cities.
    const quizText = JSON.parse(memberText(requests[0]!).slice(memberText(requests[0]!).indexOf("{"))) as {
      cityDetails: { code: string; knownAreas: { name: string }[] }[];
      citiesInCountries: Record<string, { code: string; name: string }[]>;
    };
    expect(quizText.cityDetails.map((c) => c.code).sort()).toEqual(["TYO", "UKY"]);
    expect(quizText.cityDetails.find((c) => c.code === "TYO")!.knownAreas.map((a) => a.name)).toContain("Asakusa");
    expect(quizText.citiesInCountries.JP!.map((c) => c.name)).toContain("Osaka");
    // Each round has the run's deadline, less what has gone by.
    expect(requests[0]!.remainingMs).toBeGreaterThan(0);
    expect(requests[0]!.remainingMs).toBeLessThanOrEqual(h.config.PLANNER_TIMEOUT_MS);

    // Unknown places are left out; the must-do stays on its day and the dates fill exactly.
    expect(r.stops.map((s) => s.cityCode)).toEqual(["TYO", "UKY", "OSA"]);
    expect(r.stops.reduce((n, s) => n + s.nights, 0)).toBe(14);
    const kyoto = r.stops.find((s) => s.cityCode === "UKY")!;
    expect(kyoto.arrive <= "2027-05-10" && addDays(kyoto.arrive, kyoto.nights) > "2027-05-10").toBe(true);
    expect(kyoto.mustDos).toEqual(["Aoi Matsuri"]);

    // Stays only for cities on the route, with the planner's words turned into the vibes Gadaboo knows.
    expect(r.stays.map((s) => `${s.cityCode}:${s.name}`)).toEqual(["TYO:Asakusa", "OSA:Namba"]);
    expect(r.stays.map((s) => s.vibes)).toEqual([
      ["culture", "quiet"],
      ["food", "nightlife"],
    ]);
    expect(r.ideas.map((i) => i.title)).toEqual(["Tsukiji outer market breakfast", "Kuromon Market", "Fushimi Inari at sunrise"]);

    // Flights from home and back, in premium economy, for four.
    expect(r.flights.map((f) => f.kind)).toEqual(["out", "home"]);
    expect(r.flights[0]).toMatchObject({ from: "Hong Kong", to: "Tokyo", cabin: "Premium economy" });
    expect(r.flights[0]!.groupCad).toBe(r.flights[0]!.perPersonCad * 4);
    // The planner was shown the same fare the result shows (one Leg estimate, the same Evidence and Cabin).
    expect(toolFare).toBeGreaterThan(0);
    expect(r.flights[0]!.perPersonCad).toBe(toolFare);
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
    // ...and the budget's Estimate counts that same fare for the flight in.
    expect(view.estimate.stops[0]!.travel).toBe(r.flights[0]!.perPersonCad);
    const tokyo = (await owner.api.get<{ name: string; note: string | null; vibes: string[] }[]>(`/cities/TYO/areas?tripId=${tripId}`)).body;
    const osaka = (await owner.api.get<{ name: string; note: string | null }[]>(`/cities/OSA/areas?tripId=${tripId}`)).body;
    expect(tokyo.map((a) => a.name)).toEqual(["Asakusa"]);
    expect(tokyo[0]!.vibes).toEqual(["culture", "quiet"]);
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
    fake.script("planner", [{ fail: "unavailable", message: "Vertex AI is unavailable" }]);
    const res = await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`, {
      answers: { ...quiz.setup, cityCodes: ["TYO", "OSA"], countries: [] },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ planner: "rules", fellBack: "Vertex AI is unavailable" });
    // The rules' draft, written while the model was asked, stands as it was: the same route and the same stops.
    const [row] = await h.db.query<{ draft: string }>("MATCH (t:Trip {id: $tripId}) RETURN t.setupDraft AS draft", { tripId });
    const drafted = JSON.parse(row!.draft) as TripSetupDraft;
    expect(drafted.planner).toBe("rules");
    expect(res.body.routeId).toBe(drafted.routeId);
    expect(res.body.stops.map((s) => s.stopId)).toEqual(drafted.stops.map((s) => s.stopId));
    // Once the run is done the result is what shows, not the draft.
    expect((await owner.api.get<TripSetupStatus>(`/trips/${tripId}/setup`)).body.draft).toBeNull();
    // The first plan's route had stops, so this one is new and the must-do is kept.
    const trip = (await owner.api.get<TripDetail>(`/trips/${tripId}`)).body;
    expect(trip.routes).toHaveLength(2);
    expect(res.body.routeId).not.toBe(trip.routes.find((r) => r.isCurrent)!.id);
    expect(new Set(res.body.stops.map((s) => s.cityCode))).toEqual(new Set(["TYO", "UKY", "OSA"]));
    expect(res.body.tips.join(" ")).toContain("Somewhere with good food");
    // Tokyo's known neighbourhoods, best match for food and culture first.
    expect(res.body.stays.filter((s) => s.cityCode === "TYO").map((s) => s.name)).toContain("Asakusa");
  });

  it("plans with the rules when the model names no city Gadaboo knows, keeping its ideas for the route's cities", async () => {
    fake.script("planner", [
      {
        answer: {
          summary: "Somewhere made up.",
          cities: [{ cityCode: "ZZZ", nights: 5, why: "Not a real place." }],
          stays: [],
          ideas: [{ cityCode: "TYO", title: "Shibuya crossing at night", tags: ["city"], why: "The classic." }],
          tips: [],
        },
      },
    ]);
    const res = await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`, { answers: { ...quiz.setup, cityCodes: ["TYO"], countries: [] } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ planner: "rules", model: null, fellBack: EMPTY_PLAN_MESSAGE });
    expect(res.body.stops.map((s) => s.cityCode)).toContain("TYO");
    expect(res.body.ideas.map((i) => i.title)).toEqual(["Shibuya crossing at night"]);
  });

  it("finishes with a tip when some ideas can't be added, rather than failing the run", async () => {
    const real = h.members.as.bind(h.members);
    const spy = vi.spyOn(h.members, "as").mockImplementation(async (member) => {
      const session = await real(member);
      const addIdea: MemberSession["addIdea"] = (id, idea) =>
        idea.title.startsWith("Broken") ? Promise.reject(new MemberActionError("invalid", "Invalid request")) : session.addIdea(id, idea);
      return { ...session, addIdea };
    });
    try {
      fake.script("planner", [
        {
          answer: {
            summary: "Tokyo and Osaka.",
            cities: [
              { cityCode: "TYO", nights: 7 },
              { cityCode: "OSA", nights: 4 },
            ],
            stays: [],
            ideas: [
              { cityCode: "TYO", title: "Broken idea one", tags: [] },
              { cityCode: "TYO", title: "Meiji Shrine", tags: ["culture"] },
              { cityCode: "OSA", title: "Broken idea two", tags: [] },
            ],
            tips: ["Book the festival seats early."],
          },
        },
      ]);
      const res = await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`, { answers: { ...quiz.setup, cityCodes: ["TYO", "OSA"], countries: [] } });
      expect(res.status).toBe(200);
      expect(res.body.ideas.map((i) => i.title)).toEqual(["Meiji Shrine"]);
      expect(res.body.tips).toContain("2 ideas couldn't be added. Add them by hand if you want.");
      const status = (await owner.api.get<TripSetupStatus>(`/trips/${tripId}/setup`)).body;
      expect(status.state).toBe("done");
      expect(status.steps.find((x) => x.key === "ideas")?.status).toBe("done");
    } finally {
      spy.mockRestore();
    }
  });

  it("only lets the owner plan, and anyone on the trip read the result", async () => {
    const viewer = await signIn(h.app, "Setup Viewer");
    const asViewer = await owner.api.post(`/trips/${tripId}/invites`, { role: "viewer" });
    await viewer.api.post(`/invites/${asViewer.body.token}/accept`);
    expect((await viewer.api.get<TripSetupStatus>(`/trips/${tripId}/setup`)).body.state).toBe("done");
    expect((await viewer.api.post(`/trips/${tripId}/setup`)).status).toBe(403);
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
    fake.script("planner", [{ fail: "unavailable", message: "Vertex AI is unavailable" }]);
    const res = await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`, { answers: { ...quiz.setup, interests: [] } });
    expect(res.status).toBe(200);
    const first = fake.requests("planner")[0]!.transcript[0]!;
    const asked = first.role === "member" ? first.parts.filter((p): p is string => typeof p === "string").join("") : "";
    const brief = JSON.parse(asked.slice(asked.indexOf("{")));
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
    expect(view.stops[0]!.planned.map((p) => p.title)).toEqual(["Aoi Matsuri"]);
    expect((await owner.api.get<TripSetupStatus>(`/trips/${res.body.id}/setup`)).body.state).toBe("ready");
  });

  it("answers a new trip with the conflict when its first route can't be laid out, and keeps nothing of it", async () => {
    const real = h.members.as.bind(h.members);
    const spy = vi.spyOn(h.members, "as").mockImplementation(async (member) => {
      const session = await real(member);
      const layOut: MemberSession["layOut"] = () => Promise.reject(new MemberActionError("conflict", "That route already has stops", { currentVersion: 1 }));
      return { ...session, layOut };
    });
    const name = "Never laid out";
    try {
      const res = await owner.api.post("/trips", { ...quiz, name, setup: { ...quiz.setup, plan: false } });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ code: "version_conflict", message: "That route already has stops" });
    } finally {
      spy.mockRestore();
    }
    // The caller never got its id, so the trip and its empty route are gone.
    const trips = (await owner.api.get<{ name: string }[]>("/trips")).body;
    expect(trips.map((t) => t.name)).not.toContain(name);
    expect(await h.db.query("MATCH (t:Trip {name: $name}) RETURN t.id AS id", { name })).toEqual([]);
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

  it("lists a must-do in a city Gadaboo doesn't know as missed, and plans the rest", async () => {
    const created = await owner.api.post<{ id: string }>("/trips", {
      name: "Unknown must-do",
      startDate: START,
      latestReturn: "2027-05-10",
      setup: { cityCodes: ["TYO"], pace: "balanced", budget: { mode: "flexible" } },
    });
    // Saved before the city went away (the trip form only takes cities Gadaboo knows).
    const answers = (await owner.api.get<TripSetupStatus>(`/trips/${created.body.id}/setup`)).body.answers;
    await h.db.query("MATCH (t:Trip {id: $id}) SET t.setupAnswers = $answers", {
      id: created.body.id,
      answers: JSON.stringify({ ...answers, mustDos: [{ cityCode: "QQQ", title: "Lost festival", from: "2027-05-03", to: "2027-05-03" }] }),
    });
    const r = (await owner.api.post<TripSetupResult>(`/trips/${created.body.id}/setup`)).body;
    expect(r.stops.map((s) => s.cityCode)).toEqual(["TYO"]);
    expect(r.missed).toEqual(["Lost festival"]);
    expect(r.missedMustDos).toEqual([{ title: "Lost festival", why: "unknown-city" }]);
  });

  it("plans a must-do once, however many times the trip is planned", async () => {
    const created = await owner.api.post<{ id: string }>("/trips", {
      name: "Planned twice",
      startDate: START,
      latestReturn: "2027-05-15",
      mustDos: quiz.mustDos,
      setup: { cityCodes: ["TYO"], pace: "balanced", budget: { mode: "flexible" } },
    });
    const tripId = created.body.id;
    const first = (await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`)).body;
    // The first plan's route has stops now, so the second goes on a new route: the must-do is planned there too.
    const second = (await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`)).body;
    expect(second.routeId).not.toBe(first.routeId);
    const ideas = (await owner.api.get<{ id: string; title: string }[]>(`/trips/${tripId}/activities`)).body;
    const festival = ideas.filter((a) => a.title === "Aoi Matsuri");
    expect(festival).toHaveLength(1);
    for (const routeId of [first.routeId, second.routeId]) {
      const view = (await owner.api.get<RouteView>(`/routes/${routeId}`)).body;
      expect(view.stops.flatMap((s) => s.planned.map((p) => p.id))).toEqual([festival[0]!.id]);
    }
  });

  it("refuses to plan a trip made without the quiz", async () => {
    const created = await owner.api.post<{ id: string }>("/trips", { name: "Plain", startDate: START });
    expect((await owner.api.get<TripSetupStatus>(`/trips/${created.body.id}/setup`)).body.state).toBe("none");
    expect((await owner.api.post(`/trips/${created.body.id}/setup`)).status).toBe(400);
  });
});

/**
 * A scripted model whose planner answers with a plan at once, or waits inside its round while held. Each round's plan
 * has an idea of its own, so a run's ideas can be told from another's.
 */
function heldModel() {
  let gate: Promise<void> | null = null;
  let release = () => {};
  let entered = () => {};
  let inside: Promise<void> = Promise.resolve();
  let round = 0;
  const plan = (n: number) => ({
    summary: "Tokyo, then Osaka.",
    cities: [
      { cityCode: "TYO", nights: 7, why: "The big city first." },
      { cityCode: "OSA", nights: 7, why: "Street food." },
    ],
    stays: [{ cityCode: "TYO", name: "Asakusa", why: "Old Tokyo.", vibes: ["culture"] }],
    ideas: [{ cityCode: "OSA", title: `Ramen crawl ${n}`, tags: ["food"], why: "Street food." }],
    tips: [],
  });
  const model = createScriptedAdapter();
  model.script("planner", async () => {
    const n = ++round;
    entered();
    // Only the run that came in first waits: one that starts while it is held goes straight through.
    const wait = gate;
    gate = null;
    if (wait) await wait;
    return { answer: plan(n) };
  });
  return {
    model,
    /** Holds the next run to reach the planner there; resolves `inside` once it gets there. */
    hold() {
      gate = new Promise<void>((resolve) => (release = resolve));
      inside = new Promise<void>((resolve) => (entered = resolve));
    },
    get inside() {
      return inside;
    },
    release() {
      gate = null;
      release();
    },
  };
}

describe("trip setup once the AI allowance is used", () => {
  let h: Harness;
  let owner: Awaited<ReturnType<typeof signIn>>;
  const fake = createScriptedAdapter();

  beforeAll(async () => {
    h = await startHarness({ modelAdapter: fake, env: { PLANNER_MODEL: "gemini-test", AI_MEMBER_SETUPS: "1" } });
    owner = await signIn(h.app, "Allowance Owner");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("plans with the rules instead of refusing, and says why", async () => {
    const plan = {
      summary: "Tokyo, then Osaka.",
      cities: [
        { cityCode: "TYO", nights: 7, why: "The big city first." },
        { cityCode: "OSA", nights: 7, why: "Street food." },
      ],
      stays: [],
      ideas: [],
      tips: [],
    };
    fake.script("planner", [{ answer: plan }]);
    const tripId = (await owner.api.post<{ id: string }>("/trips", quiz)).body.id;
    const first = await owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`);
    expect(first.status).toBe(200);
    expect(first.body.planner).toBe("gemini");
    const asked = fake.requests("planner").length;

    // Today's one AI setup is used: the next plan is the rules', not a 429, and the model isn't asked.
    const again = await owner.api.post<TripSetupResult & { error?: unknown }>(`/trips/${tripId}/setup`, { answers: { ...quiz.setup, cityCodes: ["OSA"], countries: [] } });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ planner: "rules", model: null });
    expect(again.body.fellBack).toMatch(/daily limit/);
    expect(again.body.stops.map((s) => s.cityCode)).toContain("OSA");
    expect(fake.requests("planner")).toHaveLength(asked);
    // No draft either: the rules' plan is the plan.
    const [row] = await h.db.query<{ draft: string | null }>("MATCH (t:Trip {id: $tripId}) RETURN t.setupDraft AS draft", { tripId });
    expect(row!.draft ?? null).toBeNull();
  });
});

describe("trip setup across API instances", () => {
  let h: Harness;
  let b: Awaited<ReturnType<typeof startInstance>>;
  let owner: Awaited<ReturnType<typeof signIn>>;
  let onB: ReturnType<typeof client>;
  let tripId: string;
  const held = heldModel();
  const status = async (api: ReturnType<typeof client>) => (await api.get<TripSetupStatus>(`/trips/${tripId}/setup`)).body;
  const stored = async () =>
    (
      await h.db.query<{ state: string; run: string; answers: string; steps: string }>(
        "MATCH (t:Trip {id: $tripId}) RETURN t.setupState AS state, t.setupRun AS run, t.setupAnswers AS answers, t.setupSteps AS steps",
        { tripId },
      )
    )[0]!;

  beforeAll(async () => {
    h = await startHarness({ modelAdapter: held.model, env: { AI_MEMBER_SETUPS: "1000" } });
    // A second instance on the same graph, as with API_MAX_INSTANCES > 1: nothing is shared but the database.
    b = await startInstance(h, { modelAdapter: held.model });
    owner = await signIn(h.app, "Instances Owner");
    onB = client(b.app, owner.token);
    tripId = (await owner.api.post<{ id: string }>("/trips", quiz)).body.id;
  });
  afterAll(async () => {
    held.release();
    await b?.close();
    await h?.close();
  });

  it("shows a run's progress on another instance, refuses a second run without touching the first, then both see it done", async () => {
    held.hold();
    const first = owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`);
    await held.inside;

    // Instance B never saw the run start, yet reads it as running, with A's steps.
    await vi.waitFor(
      async () => {
        const s = await status(onB);
        expect(s.state).toBe("running");
        expect(s.steps.find((x) => x.key === "route")).toMatchObject({ status: "working", detail: "Asking the trip planner" });
      },
      { timeout: 5_000, interval: 50 },
    );
    // The rules' draft is on the trip's (empty) current route within moments, while the planner is still working.
    await vi.waitFor(
      async () => {
        expect((await status(onB)).draft).toBeTruthy();
      },
      { timeout: 5_000, interval: 50 },
    );
    const s = await status(onB);
    const draft = s.draft!;
    expect(draft).toMatchObject({ planner: "rules" });
    expect(draft.stops.length).toBeGreaterThan(0);
    expect(draft.stops.reduce((n, x) => n + x.nights, 0)).toBe(14);
    expect(draft.stops.find((x) => x.cityCode === "UKY")?.mustDos).toEqual(["Aoi Matsuri"]);
    const drafted = (await onB.get<RouteView>(`/routes/${draft.routeId}`)).body;
    expect(drafted.route.isCurrent).toBe(true);
    expect(drafted.stops.map((x) => x.id)).toEqual(draft.stops.map((x) => x.stopId));
    expect(s.steps.find((x) => x.key === "read")).toMatchObject({ status: "done", detail: "4 travellers, 14 nights" });
    expect(s.steps.filter((x) => x.status === "waiting").map((x) => x.key)).toEqual(["stays", "ideas", "flights", "budget"]);
    const before = await stored();

    // A second run, on either instance and with new answers or none, is turned away and changes nothing.
    for (const api of [owner.api, onB]) {
      const again = await api.post(`/trips/${tripId}/setup`, { answers: { ...quiz.setup, cityCodes: ["OSA"], countries: [] } });
      expect(again.status).toBe(409);
      expect(again.body.error).toMatchObject({ code: "conflict", message: "Trip setup is already running" });
      expect((await api.post(`/trips/${tripId}/setup`)).status).toBe(409);
    }
    expect(await stored()).toEqual(before);
    expect((await status(owner.api)).answers).toMatchObject({ cityCodes: ["TYO"], countries: ["JP"] });
    expect((await status(onB)).state).toBe("running");

    held.release();
    const res = await first;
    expect(res.status).toBe(200);
    expect(res.body.stops.map((x) => x.cityCode)).toEqual(["TYO", "UKY", "OSA"]);
    // The planner's plan took the draft's place on the same route: its stops replaced, the must-do planned once.
    expect(res.body.routeId).toBe(draft.routeId);
    const planned = (await owner.api.get<RouteView>(`/routes/${draft.routeId}`)).body;
    expect(planned.stops.map((x) => x.city.code)).toEqual(["TYO", "UKY", "OSA"]);
    expect(planned.stops.some((x) => draft.stops.some((d) => d.stopId === x.id))).toBe(false);
    expect(planned.stops.flatMap((x) => x.planned.map((p) => p.title))).toEqual(["Aoi Matsuri"]);
    const ideas = (await owner.api.get<{ title: string }[]>(`/trips/${tripId}/activities`)).body;
    expect(ideas.filter((i) => i.title === "Aoi Matsuri")).toHaveLength(1);
    for (const api of [owner.api, onB]) {
      const done = await status(api);
      expect(done.state).toBe("done");
      expect(done.result?.summary).toBe("Tokyo, then Osaka.");
      expect(done.steps.find((x) => x.key === "route")).toMatchObject({ status: "done" });
      expect(done.steps.some((x) => x.status === "waiting" || x.status === "working")).toBe(false);
      expect(done.draft).toBeNull();
    }
  });

  it("leaves a draft the group changed while the planner worked as it is, and puts the plan on a new route", async () => {
    // The trip's current route has stops now, so the draft goes on a new route of its own.
    const routesBefore = (await owner.api.get<TripDetail>(`/trips/${tripId}`)).body.routes.length;
    held.hold();
    const run = owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`);
    await held.inside;
    await vi.waitFor(
      async () => {
        expect((await status(owner.api)).draft).toBeTruthy();
      },
      { timeout: 5_000, interval: 50 },
    );
    const draft = (await status(owner.api)).draft!;
    const view = (await owner.api.get<RouteView>(`/routes/${draft.routeId}`)).body;
    const first = view.stops[0]!;
    const changed = await owner.api.patch<RouteView>(`/stops/${first.id}`, { nights: first.nights + 1, version: view.route.version });
    expect(changed.status).toBe(200);

    held.release();
    const res = await run;
    expect(res.status).toBe(200);
    expect(res.body.routeId).not.toBe(draft.routeId);
    expect(res.body.stops.map((x) => x.cityCode)).toEqual(["TYO", "UKY", "OSA"]);
    // The changed draft is just as the group left it.
    const kept = (await owner.api.get<RouteView>(`/routes/${draft.routeId}`)).body;
    expect(kept.route.version).toBe(changed.body.route.version);
    expect(kept.stops.map((x) => x.id)).toEqual(draft.stops.map((x) => x.stopId));
    expect(kept.stops[0]!.nights).toBe(first.nights + 1);
    expect((await owner.api.get<TripDetail>(`/trips/${tripId}`)).body.routes).toHaveLength(routesBefore + 2);
  });

  it("reads a run whose instance went away as failed once its deadline passes, and lets the owner run it again", async () => {
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const steps = (await status(owner.api)).steps.map((x) => (x.key === "read" ? x : { ...x, status: x.key === "route" ? "working" : "waiting", detail: null }));
    const crash = (deadline: string) =>
      h.db.query("MATCH (t:Trip {id: $tripId}) SET t.setupState = 'running', t.setupRun = 'su_gone', t.setupDeadline = $deadline, t.setupSteps = $steps", {
        tripId,
        deadline,
        steps: JSON.stringify(steps),
      });

    // Still inside its time: it counts as going (no instance has it in memory), so a new run waits.
    await crash(at(60_000));
    expect((await status(onB)).state).toBe("running");
    expect((await owner.api.post(`/trips/${tripId}/setup`)).status).toBe(409);

    // Past it: it stopped. Both instances say so, with the steps it got to, and a new run can start straight away.
    await crash(at(-1_000));
    for (const api of [owner.api, onB]) {
      const s = await status(api);
      expect(s).toMatchObject({ state: "failed", error: STOPPED_MESSAGE });
      expect(s.steps.find((x) => x.key === "route")!.status).toBe("working");
    }
    const again = await onB.post<TripSetupResult>(`/trips/${tripId}/setup`);
    expect(again.status).toBe(200);
    expect((await stored()).run).not.toBe("su_gone");
    expect((await status(owner.api)).state).toBe("done");
  });

  it("stops a run that another instance took over after its deadline: it writes no stops, areas or ideas after that", async () => {
    const written = async () =>
      (
        await h.db.query<{ routes: number; stops: number; areas: number; ideas: number }>(
          `MATCH (t:Trip {id: $tripId})
           OPTIONAL MATCH (t)-[:HAS_ROUTE]->(r:Route)
           OPTIONAL MATCH (r)-[:HAS_STOP]->(s:Stop)
           WITH t, count(DISTINCT r) AS routes, count(DISTINCT s) AS stops
           OPTIONAL MATCH (a:Area)-[:FOR]->(t)
           WITH t, routes, stops, count(DISTINCT a) AS areas
           OPTIONAL MATCH (i:Activity)-[:FOR]->(t)
           RETURN routes, stops, areas, count(DISTINCT i) AS ideas`,
          { tripId },
        )
      )[0]!;
    const before = await written();
    held.hold();
    const late = owner.api.post<{ error: { code: string; message: string } }>(`/trips/${tripId}/setup`);
    await held.inside;
    // Its draft is written first, on a route of its own.
    await vi.waitFor(
      async () => {
        expect((await status(owner.api)).draft).toBeTruthy();
      },
      { timeout: 5_000, interval: 50 },
    );
    // Its deadline passes while it plans (as if its instance had gone), so a run on instance B takes the trip over.
    await h.db.query("MATCH (t:Trip {id: $tripId}) SET t.setupDeadline = $past", { tripId, past: new Date(Date.now() - 1_000).toISOString() });
    const newer = await onB.post<TripSetupResult>(`/trips/${tripId}/setup`);
    expect(newer.status).toBe(200);
    const taken = await stored();
    const after = await written();
    // The newer run wrote a route with stops (the late run's draft is one more), a neighbourhood and an idea...
    expect(after.routes).toBe(before.routes + 2);
    expect(after.stops).toBeGreaterThan(before.stops);
    expect(after.areas).toBe(before.areas + 1);
    expect(after.ideas).toBe(before.ideas + 1);

    // ...and the late run, once its planner answers, writes nothing and leaves the newer run's end alone.
    held.release();
    const res = await late;
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "conflict", message: "A newer trip setup run took over this trip" });
    expect(await written()).toEqual(after);
    expect(await stored()).toEqual(taken);
    expect((await status(owner.api)).result?.routeId).toBe(newer.body.routeId);
  });

  it("doesn't let a run that was taken over overwrite the newer run", async () => {
    held.hold();
    const late = owner.api.post<TripSetupResult>(`/trips/${tripId}/setup`);
    await held.inside;
    // Another run takes the trip (as if this one had passed its deadline) and is still going.
    await h.db.query("MATCH (t:Trip {id: $tripId}) SET t.setupRun = 'su_newer', t.setupDeadline = $deadline, t.setupSteps = '[]'", {
      tripId,
      deadline: new Date(Date.now() + 60_000).toISOString(),
    });
    held.release();
    expect((await late).status).toBe(409);
    // Neither its progress nor its end landed: the newer run's state, id and steps are as it left them.
    expect(await stored()).toMatchObject({ state: "running", run: "su_newer", steps: "[]" });
    expect((await status(onB)).state).toBe("running");
  });
});

describe("Maps links for planned ideas", () => {
  const places = [
    { title: "Kuromon Ichiba Market", url: "https://maps.google.com/?cid=1", placeId: null },
    { title: "Fushimi Inari-taisha", url: "https://maps.google.com/?cid=2", placeId: null },
    { title: "Tokyo Tower", url: "https://maps.google.com/?cid=3", placeId: null },
  ];

  it("matches an idea to the place with the same name, or every word of one name in the other", () => {
    expect(matchPlace("Tokyo Tower", places)?.url).toBe("https://maps.google.com/?cid=3");
    expect(matchPlace("Sunset at Tokyo Tower", places)?.url).toBe("https://maps.google.com/?cid=3");
    expect(matchPlace("Fushimi Inari-taisha", places)?.url).toBe("https://maps.google.com/?cid=2");
    expect(matchPlace("Kuromon Market", places)?.url).toBe("https://maps.google.com/?cid=1");
  });

  it("leaves ideas it can't match without a link", () => {
    expect(matchPlace("Tokyo Skytree", places)).toBeNull();
    expect(matchPlace("Fushimi Inari at sunrise", places)).toBeNull();
    expect(matchPlace("Market", places)).toBeNull();
    expect(matchPlace("Inn", places)).toBeNull();
  });
});
