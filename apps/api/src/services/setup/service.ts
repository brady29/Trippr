import type { SetupFlight, SetupStep, SetupStepKey, TripSetupResult, TripSetupStatus } from "@gadaboo/contracts";
import {
  STYLE_LABELS,
  addDays,
  mustDoDay,
  budgetPerPerson as quizBudget,
  daysBetween,
  distanceKm,
  fitRoute,
  groupInterests,
  flightClassFactor,
  travelEstimateCad,
  travelOptions,
  tripStyle,
  type PlaceFacts,
} from "@gadaboo/rules";
import type { GraphClient } from "../../db/graph";
import { badRequest, notFound } from "../../errors";
import { newId, nowIso } from "../../ids";
import type { Repositories } from "../../repositories";
import { buildRouteView } from "../route-view";
import { answered } from "../taste/profile";
import { plannerWhoIsGoing, tripTastes } from "../taste/prompt";
import { listOf } from "./rules-planner";
import { createPlannerTools, placeFacts, type KnownArea } from "./tools";
import type { HomePlace, Plan, Planner, PlannerInput, SavedAnswers } from "./types";

type Log = { warn(obj: unknown, msg?: string): void; info(obj: unknown, msg?: string): void };

export interface TripSetupDeps {
  db: GraphClient;
  repos: Repositories;
  /** The AI planner (Gemini on Vertex AI); null when none is configured. */
  planner: Planner | null;
  /** The planner that needs nothing: used when there is no AI planner, and when it fails. */
  rules: Planner;
  knownAreas: (cityCode: string) => KnownArea[];
  /** Looks up ideas (with photos) for cities with hardly any. */
  ensureIdeas: (tripId: string, cityCodes: string[]) => Promise<void> | void;
  notify: (tripId: string, kind: "trip" | "activities", by: string) => void;
  log: Log;
  /** How long the AI planner may take before the rules take over. */
  plannerTimeoutMs?: number;
}

const STEP_LABEL: Record<SetupStepKey, string> = {
  read: "Reading your answers",
  route: "Drafting a route",
  stays: "Finding places to stay",
  ideas: "Picking things to do",
  flights: "Estimating flights",
  budget: "Checking the budget",
};
const STEP_ORDER: SetupStepKey[] = ["read", "route", "stays", "ideas", "flights", "budget"];
const freshSteps = (): SetupStep[] => STEP_ORDER.map((key) => ({ key, label: STEP_LABEL[key], status: "waiting", detail: null }));

/** Tags an idea may carry: the same rules as a hand-made one (letters, numbers, spaces, dashes; 24 characters). */
const cleanTag = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .trim()
    .slice(0, 24);

const MAX_STAYS_PER_CITY = 2;
const MAX_IDEAS_PER_CITY = 5;
const MAX_IDEAS = 40;

export function createTripSetup(deps: TripSetupDeps) {
  const { repos } = deps;
  /** Steps of runs in progress, for GET while POST is still working. */
  const live = new Map<string, SetupStep[]>();

  async function status(tripId: string): Promise<TripSetupStatus> {
    const stored = await repos.setup.get(tripId);
    if (!stored) throw notFound("Trip");
    const steps = live.get(tripId);
    const state = (stored.state ?? (stored.answers ? "ready" : "none")) as TripSetupStatus["state"];
    return {
      state: steps ? "running" : state === "running" ? "failed" : state,
      answers: stored.answers ? (JSON.parse(stored.answers) as SavedAnswers) : null,
      steps: steps ?? (state === "done" ? freshSteps().map((s) => ({ ...s, status: "done" as const })) : freshSteps()),
      result: stored.result ? (JSON.parse(stored.result) as TripSetupResult) : null,
      error: stored.error,
    };
  }

  /**
   * Plans the trip from its saved answers and writes the plan: stops (on the current route when it's empty,
   * otherwise a new route), neighbourhoods to stay in, ideas, the flight estimates and the budget check.
   */
  async function run(tripId: string, userId: string): Promise<TripSetupResult> {
    const [trip, stored] = await Promise.all([repos.trips.get(tripId), repos.setup.get(tripId)]);
    if (!trip || !stored) throw notFound("Trip");
    if (!stored.answers) throw badRequest("This trip has no setup answers to plan from");
    if (!(await repos.setup.claim(tripId))) throw badRequest("Trip setup is already running");
    const steps = freshSteps();
    live.set(tripId, steps);
    const step = (key: SetupStepKey, status: SetupStep["status"], detail?: string | null) => {
      const s = steps.find((x) => x.key === key)!;
      s.status = status;
      if (detail !== undefined) s.detail = detail;
    };
    try {
      const answers = JSON.parse(stored.answers) as SavedAnswers;
      step("read", "working");
      // Who's going (spec feature 6): the members' quizzes, and their interests when the setup quiz named none.
      const people = await tripTastes(repos, tripId).catch(() => []);
      const group = plannerWhoIsGoing(people);
      if (!answers.interests.length) answers.interests = groupInterests(people.filter((p) => answered(p.taste)).map((p) => p.taste!));
      const style = tripStyle(trip);
      const travellers = trip.travellers ?? 1;
      const homeCity = trip.homeCityCode ? await repos.cities.get(trip.homeCityCode) : null;
      const home: HomePlace | null = homeCity ? { code: homeCity.code, name: homeCity.name, countryIso: homeCity.countryIso, lat: homeCity.lat, lon: homeCity.lon } : null;
      const mustDos = answers.mustDos ?? [];
      const mustCities = await repos.cities.getMany([...new Set(mustDos.map((m) => m.cityCode))]);
      const input: PlannerInput = {
        tripName: trip.name,
        startDate: trip.startDate,
        latestReturn: trip.latestReturn ?? null,
        totalNights: trip.latestReturn ? daysBetween(trip.startDate, trip.latestReturn) : null,
        travellers,
        homeName: trip.homeCity ?? null,
        home,
        answers,
        mustDos: mustDos.filter((m) => mustCities.has(m.cityCode)).map((m) => ({ ...m, cityName: mustCities.get(m.cityCode)!.name })),
        style,
        budgetPerPerson: trip.budgetPerPerson ?? quizBudget(answers.budget, travellers),
        ...(group.length ? { group } : {}),
      };
      const tools = createPlannerTools({ db: deps.db, repos, style, travellers, home, knownAreas: deps.knownAreas });
      step("read", "done", `${input.travellers} ${input.travellers === 1 ? "traveller" : "travellers"}${input.totalNights ? `, ${input.totalNights} nights` : ""}`);

      // --- plan --------------------------------------------------------------------------------------------
      step("route", "working", deps.planner ? "Asking the trip planner" : "Choosing cities");
      let planner = deps.planner ?? deps.rules;
      let fellBack: string | null = null;
      let plan: Plan;
      const onProgress = (detail: string) => step("route", "working", detail);
      try {
        plan = await withTimeout(deps.plannerTimeoutMs ?? 240_000, (signal) => planner.plan(input, tools, onProgress, signal));
      } catch (error) {
        if (planner === deps.rules) throw error;
        fellBack = error instanceof Error ? error.message : String(error);
        deps.log.warn({ err: error, tripId }, "trip setup planner failed; using the rules");
        planner = deps.rules;
        step("route", "working", "Choosing cities");
        plan = await deps.rules.plan(input, tools, onProgress, new AbortController().signal);
      }

      // Only places Gadaboo knows; the must-dos' cities come in through the fit.
      const planned = await repos.cities.getMany([...new Set([...plan.cities.map((c) => c.cityCode), ...plan.stays.map((s) => s.cityCode), ...plan.ideas.map((i) => i.cityCode)])]);
      const cities = plan.cities.filter((c) => planned.has(c.cityCode));
      if (!cities.length && (answers.cityCodes.length || answers.countries.length) && planner !== deps.rules) {
        // The model came back with nothing usable: the rules can at least use what the group picked.
        const fallback = await deps.rules.plan(input, tools, onProgress, new AbortController().signal);
        const extra = await repos.cities.getMany(fallback.cities.map((c) => c.cityCode));
        for (const [code, c] of extra) planned.set(code, c);
        cities.push(...fallback.cities.filter((c) => extra.has(c.cityCode)));
      }
      const fit = fitRoute({
        startDate: trip.startDate,
        latestReturn: trip.latestReturn ?? null,
        mustDos: input.mustDos,
        mustDoPlaces: Object.fromEntries([...mustCities].map(([code, c]) => [code, { lat: c.lat, lon: c.lon }])),
        cities: cities.map((c) => {
          const city = planned.get(c.cityCode)!;
          return { cityCode: c.cityCode, lat: city.lat, lon: city.lon, nights: c.nights ?? null };
        }),
        pace: answers.pace,
        home,
      });

      // The route: the current one when it's still empty, otherwise a new one beside it.
      const routeIds = await repos.trips.routeIds(tripId);
      const routes = (await Promise.all(routeIds.map((id) => repos.routes.load(id)))).filter((r) => r !== null);
      const current = routes.find((r) => r.route.isCurrent) ?? routes[0];
      const routeId = current && current.stops.length === 0 ? current.route.id : await repos.routes.create(tripId, "Gadaboo's plan", ["setup"]);
      const facts = await placeFacts(deps.db, [...new Set(fit.stops.map((s) => s.cityCode))]);
      let version = (await repos.routes.load(routeId))?.route.version ?? 0;
      const stopIds: string[] = [];
      let prev: PlaceFacts | null = null;
      for (const [order, stop] of fit.stops.entries()) {
        const id = newId("st");
        const here = facts.get(stop.cityCode) ?? null;
        const arriveMode = order === 0 || !prev || !here ? "flight" : (travelOptions(prev, here, [], { travellers })[0]?.arriveMode ?? "flight");
        stopIds.push(id);
        const next = await repos.routes.addStop(routeId, version, { id, cityCode: stop.cityCode, nights: stop.nights, arriveMode, order }, stopIds.map((sid, i) => ({ id: sid, order: i })));
        if (next === null) throw new Error("Someone changed the route while it was being set up");
        version = next;
        prev = here;
        for (const m of stop.mustDos) {
          const activityId = await repos.activities.create(userId, {
            tripId,
            cityCode: m.cityCode,
            title: m.title,
            tags: ["must-do"],
            when: m.from === m.to ? { on: m.from } : { from: m.from, to: m.to },
          });
          const arrive = addDays(trip.startDate, fit.stops.slice(0, order).reduce((n, x) => n + x.nights, 0));
          await repos.routes.plan(id, activityId, { day: mustDoDay(arrive, stop.nights, m.from) });
        }
      }
      const stopCities = new Set(fit.stops.map((s) => s.cityCode));
      step("route", "done", fit.stops.length ? `${fit.stops.length} stops: ${listOf(fit.stops.map((s) => planned.get(s.cityCode)?.name ?? mustCities.get(s.cityCode)?.name ?? s.cityCode))}` : "No cities to start from yet");

      // --- stays --------------------------------------------------------------------------------------------
      step("stays", "working");
      const stays: TripSetupResult["stays"] = [];
      const perCity = new Map<string, number>();
      for (const s of plan.stays) {
        if (!stopCities.has(s.cityCode) || (perCity.get(s.cityCode) ?? 0) >= MAX_STAYS_PER_CITY) continue;
        if (stays.some((x) => x.cityCode === s.cityCode && x.name.toLowerCase() === s.name.toLowerCase())) continue;
        const known = deps.knownAreas(s.cityCode).find((a) => a.name.toLowerCase() === s.name.toLowerCase());
        const city = planned.get(s.cityCode) ?? mustCities.get(s.cityCode);
        const lat = s.lat ?? known?.lat ?? null;
        const lon = s.lon ?? known?.lon ?? null;
        // A pin far from the city is a mistake: leave it off rather than mislead.
        const placed = city && lat != null && lon != null && distanceKm(city, { lat, lon }) < 60;
        const vibes = s.vibes.map(cleanTag).filter(Boolean).slice(0, 4);
        const areaId = await repos.explorer.createArea(userId, {
          tripId,
          cityCode: s.cityCode,
          name: s.name,
          vibes,
          lat: placed ? lat : null,
          lon: placed ? lon : null,
          note: `Suggested by trip setup: ${s.why}`,
        });
        perCity.set(s.cityCode, (perCity.get(s.cityCode) ?? 0) + 1);
        stays.push({ areaId, cityCode: s.cityCode, cityName: city?.name ?? s.cityCode, name: s.name, why: s.why, vibes });
      }
      step("stays", stays.length ? "done" : "skipped", stays.length ? `${stays.length} neighbourhoods to vote on` : "None known yet for these cities");

      // --- ideas --------------------------------------------------------------------------------------------
      step("ideas", "working");
      const ideas: TripSetupResult["ideas"] = [];
      const ideasPer = new Map<string, number>();
      for (const idea of plan.ideas) {
        if (ideas.length >= MAX_IDEAS || !stopCities.has(idea.cityCode) || (ideasPer.get(idea.cityCode) ?? 0) >= MAX_IDEAS_PER_CITY) continue;
        const tags = [...new Set(["suggested", ...idea.tags.map(cleanTag).filter((t) => /^[a-z0-9][a-z0-9 -]*$/.test(t))])].slice(0, 4);
        const activityId = await repos.activities.create(userId, { tripId, cityCode: idea.cityCode, title: idea.title.slice(0, 120), tags, url: idea.mapsUrl ?? null });
        ideasPer.set(idea.cityCode, (ideasPer.get(idea.cityCode) ?? 0) + 1);
        ideas.push({ activityId, cityCode: idea.cityCode, title: idea.title, why: idea.why ?? null });
      }
      // Cities with hardly any ideas get their best-known sights (with photos) in the background.
      void Promise.resolve(deps.ensureIdeas(tripId, [...stopCities])).catch(() => undefined);
      step("ideas", "done", ideas.length ? `${ideas.length} ideas to swipe on` : "Ideas are on their way to Gadaboo Taste");

      // --- flights ------------------------------------------------------------------------------------------
      step("flights", "working");
      const cabin = STYLE_LABELS.flight[style.flight - 1]!;
      const factor = flightClassFactor(style.flight);
      const flights: SetupFlight[] = [];
      const loaded = await repos.routes.load(routeId);
      const view = loaded ? buildRouteView(loaded, "owner") : null;
      const viewStops = view?.stops ?? [];
      const flight = (kind: SetupFlight["kind"], a: { name: string; lat: number; lon: number }, b: { name: string; lat: number; lon: number; countryIso: string }) => {
        const km = Math.round(distanceKm(a, b));
        const each = Math.round(travelEstimateCad("flight", km, b.countryIso) * factor);
        flights.push({ kind, from: a.name, to: b.name, km, hours: Math.round((km / 750 + 0.5) * 10) / 10, perPersonCad: each, groupCad: each * travellers, cabin });
      };
      viewStops.forEach((s, i) => {
        const city = { name: s.city.name, lat: s.city.lat, lon: s.city.lon, countryIso: s.city.countryIso };
        if (i === 0) {
          if (home) flight("out", home, city);
        } else if (s.arriveMode === "flight") {
          const p = viewStops[i - 1]!.city;
          flight("between", { name: p.name, lat: p.lat, lon: p.lon }, city);
        }
      });
      const last = viewStops.at(-1);
      if (home && last) flight("home", { name: last.city.name, lat: last.city.lat, lon: last.city.lon }, { ...home, countryIso: home.countryIso });
      step("flights", flights.length ? "done" : "skipped", flights.length ? `${flights.length} flight${flights.length === 1 ? "" : "s"} in ${cabin.toLowerCase()}` : home ? "No flights on this route" : "Add where you fly from to estimate flights");

      // --- budget -------------------------------------------------------------------------------------------
      step("budget", "working");
      const estimate = view?.estimate;
      const budget = input.budgetPerPerson;
      const perPerson = Math.round(estimate?.perPerson.total ?? 0);
      const overBy = budget != null && perPerson > budget ? perPerson - budget : null;
      if (budget != null && trip.budgetPerPerson == null) await repos.trips.patch(tripId, { budgetPerPerson: budget });
      step(
        "budget",
        "done",
        budget == null
          ? `About $${perPerson.toLocaleString("en-CA")} per person`
          : overBy
            ? `About $${overBy.toLocaleString("en-CA")} over your budget per person`
            : `Inside your budget, about $${perPerson.toLocaleString("en-CA")} per person`,
      );

      const stopsOut: TripSetupResult["stops"] = fit.stops.map((s, i) => {
        const city = planned.get(s.cityCode) ?? mustCities.get(s.cityCode);
        const arrive = addDays(trip.startDate, fit.stops.slice(0, i).reduce((n, x) => n + x.nights, 0));
        return {
          stopId: stopIds[i]!,
          cityCode: s.cityCode,
          cityName: city?.name ?? s.cityCode,
          countryIso: city?.countryIso ?? "",
          nights: s.nights,
          arrive,
          why: cities.find((c) => c.cityCode === s.cityCode)?.why ?? (s.mustDos.length ? `For ${listOf(s.mustDos.map((m) => m.title))}.` : null),
          mustDos: s.mustDos.map((m) => m.title),
        };
      });
      const tips = [...plan.tips];
      if (overBy) tips.unshift(`The estimate is about $${overBy.toLocaleString("en-CA")} per person over the budget. The cost panel on the route shows where it goes and ways back under.`);
      const result: TripSetupResult = {
        planner: planner.kind,
        model: planner.model,
        fellBack,
        summary: plan.summary,
        routeId,
        stops: stopsOut,
        dropped: fit.dropped.map((code) => ({ cityCode: code, cityName: planned.get(code)?.name ?? code })),
        missed: fit.missed.map((m) => m.title),
        stays,
        ideas,
        flights,
        estimate: {
          perPerson,
          low: Math.round(estimate?.low ?? 0),
          high: Math.round(estimate?.high ?? 0),
          group: Math.round(estimate?.group.total ?? 0),
          travellers,
          budgetPerPerson: budget,
          overBy,
        },
        tips: tips.slice(0, 8),
        createdAt: nowIso(),
      };
      await repos.setup.save(tripId, { state: "done", result: JSON.stringify(result) });
      deps.notify(tripId, "trip", userId);
      deps.notify(tripId, "activities", userId);
      return result;
    } catch (error) {
      await repos.setup.save(tripId, { state: "failed", error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
      throw error;
    } finally {
      live.delete(tripId);
    }
  }

  // Whether plans come from a model (and so count against the AI budget) or from the rules alone.
  return { status, run, usesModel: deps.planner != null };
}

export type TripSetup = ReturnType<typeof createTripSetup>;

async function withTimeout<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("The planner took too long")), ms);
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason ?? new Error("The planner took too long")))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
