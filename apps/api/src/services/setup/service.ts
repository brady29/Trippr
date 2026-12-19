import type { SetupFlight, SetupStep, SetupStepKey, TripRef, TripSetupAnswers, TripSetupDraft, TripSetupResult, TripSetupStatus } from "@gadaboo/contracts";
import { STYLE_LABELS, budgetPerPerson as quizBudget, daysBetween, groupInterests, homeTheWayItCame, quoteLeg, tripShape, tripStyle, type ArriveMode, type PlaceFacts } from "@gadaboo/rules";
import { ModelError } from "../../ai";
import { AppError, badRequest, notFound } from "../../errors";
import { newId, nowIso } from "../../ids";
import type { LiveHub } from "../../live";
import type { Repositories } from "../../repositories";
import { loadLegEvidence, pickArriveModes, placeFacts, type EvidenceLookup } from "../leg-evidence";
import { isSameIdea, MemberActionError, type At, type MemberActions, type MemberSession } from "../members";
import { answered } from "../taste/profile";
import { plannerWhoIsGoing, tripTastes } from "../taste/prompt";
import {
  nextStep,
  plural,
  report,
  SETUP_ROUTE_NAME,
  setupStops,
  type Attempt,
  type Brief,
  type FailReason,
  type Place,
  type Settled,
  type SettledIdea,
  type SettledStop,
  type Written,
} from "./core";
import { freshSteps, SETUP_GRACE_MS, statusOf, advance, type StepEvent } from "./progress";
import { createPlannerTools, homeFacts, hours, setupLeg, type KnownArea } from "./tools";
import type { HomePlace, Planner, PlannerInput, PlannerTools, SavedAnswers } from "./types";

/**
 * Trip setup's shell around the pure core (core.ts): it claims the run, looks up what the core needs, asks the
 * planner the core names, writes the settled plan as the owner through the app's own routes (members), prices it,
 * and records the progress and the result. What to plan, what to keep and what to say is the core's.
 */

type Log = { warn(obj: unknown, msg?: string): void; info(obj: unknown, msg?: string): void };

export interface TripSetupDeps {
  repos: Repositories;
  /** Writes the plan as the owner, under the rules the owner faces by hand. */
  members: Pick<MemberActions, "as">;
  /** One live update for everything the plan writes. */
  live: Pick<LiveHub, "hold">;
  /** The AI planner (the Model, Gemini on Vertex AI); null when none is configured. */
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
  /** The clock (tests move it); defaults to the real one. */
  now?: () => Date;
}

/** A claimed run, ready to plan. */
export interface PreparedSetup {
  tripId: string;
  userId: string;
  runId: string;
  trip: TripRef;
  answers: SavedAnswers;
  /** The planners' deadline (epoch ms, the real clock): the Model times its requests by it. */
  planBy: number;
  /** Why only the rules plan this run though an AI planner is set up (the caller's AI allowance is used); null: it may. */
  rulesBecause?: string | null;
}

/** Detail-only progress (the planner's running commentary) is written at most this often. */
const DETAIL_WRITE_MS = 750;

const placeOf = (c: Place): Place => ({ code: c.code, name: c.name, countryIso: c.countryIso, lat: c.lat, lon: c.lon });

/** How many neighbourhoods, or ideas, are written at once. */
const WRITE_CONCURRENCY = 4;

/** How each stop on a list of cities is reached, and what the pricing needs to quote those journeys. */
interface Arrivals {
  facts: Map<string, PlaceFacts>;
  evidence: EvidenceLookup;
  arriveModes: ArriveMode[];
}

/** Stops laid out on a route by the run. */
interface LaidRoute {
  routeId: string;
  /** In the plan's order. */
  stopIds: string[];
  /** The route's version once they were written: a later version means someone changed it since. */
  version: number;
  failedMustDos: number;
}

/** The draft as it was laid out: what was written, and the stops and arrivals it was written from. */
interface DraftRoute extends LaidRoute {
  stops: SettledStop[];
  arriveModes: ArriveMode[];
}

/** How drafting went: the rules' plan (null if they couldn't plan), and the draft on the route (null if none). */
interface Drafted {
  attempt: Attempt | null;
  laid: DraftRoute | null;
  /** A newer run took the trip over while the draft was being written. */
  takenOver: boolean;
}

/** What drafting needs from the run. */
interface DraftContext {
  tripId: string;
  runId: string;
  owner: MemberSession;
  brief: Brief;
  input: PlannerInput;
  tools: PlannerTools;
  places: ReadonlyMap<string, Place | null>;
  lookUp: (codes: string[]) => Promise<void>;
  arrivals: (codes: string[]) => Promise<Arrivals>;
  stillOwned: () => Promise<void>;
  planBy: number;
  startDate: string;
}

/** Whether a plan's stops are the draft's: the same cities, nights, ways in and must-dos, in the same order. */
function sameStops(drafted: DraftRoute, stops: readonly SettledStop[], arriveModes: readonly ArriveMode[]): boolean {
  const titles = (s: SettledStop) => s.mustDos.map((m) => `${m.title}@${m.day}`).join("\n");
  return (
    drafted.stops.length === stops.length &&
    stops.every((s, i) => {
      const d = drafted.stops[i]!;
      return d.cityCode === s.cityCode && d.nights === s.nights && d.arrive === s.arrive && drafted.arriveModes[i] === arriveModes[i] && titles(d) === titles(s);
    })
  );
}

/** `work` on every item, at most `limit` at once; the answers are in the items' order. */
async function inBatches<T, R>(items: readonly T[], limit: number, work: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}

/** Thrown when a newer run took the trip over: this run writes nothing more and leaves the end to that run. */
class TakenOver extends Error {
  constructor() {
    super("A newer trip setup run took over this trip");
    this.name = "TakenOver";
  }
}

export function createTripSetup(deps: TripSetupDeps) {
  const { repos } = deps;
  const now = deps.now ?? (() => new Date());
  const plannerTimeoutMs = deps.plannerTimeoutMs ?? 90_000;

  /** The trip's setup, from storage alone: a poll can land on any API instance. */
  async function status(tripId: string): Promise<TripSetupStatus> {
    const stored = await repos.setup.get(tripId);
    if (!stored) throw notFound("Trip");
    return statusOf(stored, now());
  }

  /**
   * Claims the trip for a run, from its saved answers or `newAnswers` (saved by the claim, keeping the must-dos). One
   * statement claims it, so two instances can't both start a run: a 409 while another run is going.
   */
  async function prepare(tripId: string, userId: string, newAnswers?: TripSetupAnswers, options: { rulesBecause?: string | null } = {}): Promise<PreparedSetup> {
    const [trip, stored] = await Promise.all([repos.trips.get(tripId), repos.setup.get(tripId)]);
    if (!trip || !stored) throw notFound("Trip");
    const previous = stored.answers ? (JSON.parse(stored.answers) as SavedAnswers) : null;
    const answers: SavedAnswers | null = newAnswers ? { ...newAnswers, mustDos: previous?.mustDos ?? [] } : previous;
    if (!answers) throw badRequest("This trip has no setup answers to plan from");
    const runId = newId("su");
    const startedAt = now();
    const planBy = Date.now() + plannerTimeoutMs;
    const claimed = await repos.setup.claim(tripId, {
      runId,
      deadline: new Date(startedAt.getTime() + plannerTimeoutMs + SETUP_GRACE_MS).toISOString(),
      steps: JSON.stringify(freshSteps()),
      answers: newAnswers ? JSON.stringify(answers) : null,
      now: startedAt.toISOString(),
    });
    if (!claimed) throw new AppError(409, "conflict", "Trip setup is already running");
    return { tripId, userId, runId, trip, answers, planBy, rulesBecause: options.rulesBecause ?? null };
  }

  /**
   * Plans the claimed trip and writes the plan: stops (on the current route when it's empty, otherwise a new route),
   * must-dos planned on their day, neighbourhoods to stay in, ideas, the flight estimates and the budget check.
   */
  async function run({ tripId, userId, runId, trip, answers, planBy, rulesBecause = null }: PreparedSetup): Promise<TripSetupResult> {
    const progress = stepWriter(
      (steps) => repos.setup.progress(tripId, runId, JSON.stringify(steps)),
      (err) => deps.log.warn({ err, tripId }, "trip setup: couldn't save progress"),
    );
    const step = (key: SetupStepKey, status: SetupStep["status"], detail?: string | null) =>
      progress.apply(detail === undefined ? { key, status } : { key, status, detail });
    // Started before the AI planner, so it is awaited (and its failure seen) whatever happens to the run.
    let drafting: Promise<Drafted> | null = null;
    try {
      step("read", "working");
      const mustDos = answers.mustDos ?? [];

      // Every city the must-dos and the planners name, looked up once: null for one Gadaboo doesn't know.
      const places = new Map<string, Place | null>();
      const lookUp = async (codes: string[]) => {
        const missing = [...new Set(codes)].filter((c) => !places.has(c));
        if (!missing.length) return;
        const found = await repos.cities.getMany(missing);
        for (const code of missing) {
          const city = found.get(code);
          places.set(code, city ? placeOf(city) : null);
        }
      };
      // The lookups don't depend on each other, so they go out together.
      const [people, homeCity, [owner, current]] = await Promise.all([
        // Who's going (spec feature 6): the members' quizzes, and their interests when the setup quiz named none.
        tripTastes(repos, tripId).catch(() => []),
        trip.homeCityCode ? repos.cities.get(trip.homeCityCode) : Promise.resolve(null),
        deps.members.as({ id: userId, name: null }).then(async (owner) => [owner, await owner.currentRoute(tripId)] as const),
        lookUp(mustDos.map((m) => m.cityCode)),
      ]);
      const group = plannerWhoIsGoing(people);
      if (!answers.interests.length) answers.interests = groupInterests(people.filter((p) => answered(p.taste)).map((p) => p.taste!));
      const style = tripStyle(trip);
      const travellers = trip.travellers ?? 1;
      const home: HomePlace | null = homeCity ? placeOf(homeCity) : null;
      const budgetPerPerson = trip.budgetPerPerson ?? quizBudget(answers.budget, travellers);
      const brief: Brief = {
        startDate: trip.startDate,
        latestReturn: trip.latestReturn ?? null,
        shape: tripShape(trip),
        travellers,
        pace: answers.pace,
        home,
        picked: { cityCodes: answers.cityCodes, countries: answers.countries },
        mustDos,
        budgetPerPerson,
        tripHasBudget: trip.budgetPerPerson != null,
        currentRoute: current ? { id: current.route.id, stops: current.stops.length } : null,
        knownAreas: deps.knownAreas,
        hasModel: deps.planner != null && !rulesBecause,
      };
      const input: PlannerInput = {
        tripName: trip.name,
        startDate: trip.startDate,
        latestReturn: trip.latestReturn ?? null,
        totalNights: trip.latestReturn ? daysBetween(trip.startDate, trip.latestReturn) : null,
        travellers,
        homeName: trip.homeCity ?? null,
        home,
        answers,
        mustDos: mustDos.flatMap((m) => {
          const city = places.get(m.cityCode);
          return city ? [{ ...m, cityName: city.name }] : [];
        }),
        style,
        budgetPerPerson,
        ...(group.length ? { group } : {}),
      };
      const tools = createPlannerTools({ repos, style, travellers, home, date: trip.startDate, knownAreas: deps.knownAreas });
      step("read", "done", `${plural(travellers, "traveller", "travellers")}${input.totalNights ? `, ${input.totalNights} nights` : ""}`);

      // How each stop on a list of cities is reached, home included, priced as the planner's travel tool prices it:
      // the same places, Evidence and Cabin, so the way each stop is reached and the flight fares match what the
      // planner was shown. Worked out once for each list (the draft's is often the plan's).
      const local = tripShape(trip) !== "tour";
      const arrivalsFor = new Map<string, Promise<Arrivals>>();
      const arrivals = (codes: string[]): Promise<Arrivals> => {
        const key = codes.join(" ");
        let found = arrivalsFor.get(key);
        if (!found) {
          found = workOutArrivals(codes);
          arrivalsFor.set(key, found);
          found.catch(() => arrivalsFor.delete(key));
        }
        return found;
      };
      async function workOutArrivals(codes: string[]): Promise<Arrivals> {
        const ends = [...(home ? [home.code] : []), ...codes, ...(home ? [home.code] : [])];
        const [facts, evidence] = await Promise.all([
          placeFacts(repos.travel, [...new Set([...codes, ...(home ? [home.code] : [])])]),
          loadLegEvidence(
            repos.travel,
            ends.slice(1).map((to, i) => ({ from: ends[i]!, to })),
            { date: trip.startDate },
          ),
        ]);
        const arriveModes = pickArriveModes(codes, facts, evidence, { travellers, cabin: style.flight });
        // A stay or a day trip is reached from home, often in the group's own car; a tour's first stop is flown to.
        const firstFacts = codes[0] ? facts.get(codes[0]) : undefined;
        if (local && home && firstFacts && firstFacts.code !== home.code) {
          const out = quoteLeg(facts.get(home.code) ?? homeFacts(home), firstFacts, { travellers, cabin: style.flight, evidence: evidence(home.code, firstFacts.code), ownCar: true });
          arriveModes[0] = out.best.arriveMode;
        }
        return { facts, evidence, arriveModes };
      }

      const stillOwned = async () => {
        if (!(await repos.setup.owns(tripId, runId))) throw new TakenOver();
      };

      // --- a first route, while the AI planner works ----------------------------------------------------------
      // The rules plan in a moment, so their plan goes on the route at once and the group has a trip to look at
      // while the AI planner takes its minute. Its plan then replaces the draft's stops; if it fails, the draft stands.
      const first = nextStep(brief, [], places);
      if (first.kind === "ask" && first.planner === "gemini") {
        drafting = draft({ tripId, runId, owner, brief, input, tools, places, lookUp, arrivals, stillOwned, planBy, startDate: trip.startDate });
      }

      // --- plan: ask the planner the core names until it settles ------------------------------------------------
      const attempts: Attempt[] = [];
      let failure: unknown = null;
      const onProgress = (detail: string) => step("route", "working", detail);
      let settled: Settled;
      for (;;) {
        const next = nextStep(brief, attempts, places);
        if (next.kind === "stop") throw failure ?? new Error(next.error);
        if (next.kind === "settled") {
          settled = next.plan;
          break;
        }
        const planner = next.planner === "gemini" && deps.planner ? deps.planner : deps.rules;
        if (planner === deps.rules && drafting) {
          // The rules already planned the draft: the same plan, not a second run of them.
          const drafted = await drafting;
          if (drafted.attempt) {
            attempts.push(drafted.attempt);
            continue;
          }
        }
        step("route", "working", planner === deps.rules ? "Choosing cities" : "Asking the trip planner");
        try {
          const plan = await planner.plan(input, tools, onProgress, { deadline: planBy });
          await lookUp([...plan.cities, ...plan.stays, ...plan.ideas].map((x) => x.cityCode));
          attempts.push({ planner: planner.kind, model: planner.model, plan });
        } catch (error) {
          // Only the AI planner's failures are the core's to judge: the rules don't fail.
          if (planner === deps.rules) throw error;
          failure = error;
          const failed: FailReason = error instanceof ModelError ? error.reason : "error";
          if (failed !== "aborted") deps.log.warn({ err: error, tripId }, "trip setup planner failed; using the rules");
          attempts.push({ planner: "gemini", model: planner.model ?? "", failed, message: error instanceof Error ? error.message : String(error) });
        }
      }
      // Planned by the rules alone because the AI allowance is used: the result says so, as it does when the AI fails.
      if (rulesBecause && !settled.fellBack) settled = { ...settled, fellBack: { reason: "error", message: rulesBecause } };
      const drafted = drafting ? await drafting : null;
      if (drafted?.takenOver) throw new TakenOver();

      const codes = settled.stops.map((s) => s.cityCode);
      const { facts, evidence, arriveModes } = await arrivals(codes);
      const quote = (a: PlaceFacts, b: PlaceFacts) => setupLeg(a, b, { travellers, style }, evidence(a.code, b.code));

      // --- write, as the owner, while this run still owns the trip ----------------------------------------
      const plan = settled;
      const written = await deps.live.hold(() =>
        write(owner, plan, arriveModes, { tripId, startDate: trip.startDate }, step, stillOwned, drafted?.laid ?? null),
      );
      // Cities with hardly any ideas get their best-known sights (with photos) in the background.
      void Promise.resolve(deps.ensureIdeas(tripId, [...new Set(codes)])).catch(() => undefined);

      // --- price it -----------------------------------------------------------------------------------------
      step("flights", "working");
      const view = await owner.route(written.ids.routeId);
      const cabin = STYLE_LABELS.flight[style.flight - 1]!;
      const factsOf = (c: Place): PlaceFacts => facts.get(c.code) ?? { ...placeOf(c), airport: true, hsr: false, rail: false };
      const flights: SetupFlight[] = [];
      const flight = (kind: SetupFlight["kind"], a: PlaceFacts, b: PlaceFacts) => {
        const q = quote(a, b);
        const f = q.as("flight");
        flights.push({ kind, from: a.name, to: b.name, km: q.km, hours: hours(f.minutes), perPersonCad: f.perPersonCad, groupCad: f.groupCad, cabin });
      };
      view.stops.forEach((s, i) => {
        if (i === 0) {
          if (home && (!local || s.arriveMode === "flight")) flight("out", homeFacts(home), factsOf(s.city));
        } else if (s.arriveMode === "flight") {
          flight("between", factsOf(view.stops[i - 1]!.city), factsOf(s.city));
        }
      });
      const last = view.stops.at(-1);
      const sameWayHome = homeTheWayItCame(tripShape(trip), view.stops.length);
      if (home && last && (!sameWayHome || view.stops[0]?.arriveMode === "flight")) flight("home", factsOf(last.city), homeFacts(home));
      step("budget", "working");
      const estimate = view.estimate;

      const { result, steps } = report(written.settled, written.ids, {
        flights,
        estimate: { perPerson: estimate.perPerson.total, low: estimate.low, high: estimate.high, group: estimate.group.total },
        createdAt: nowIso(),
      });
      for (const event of steps) progress.apply(event);
      const finalSteps = await progress.close();
      if (!(await repos.setup.finish(tripId, runId, { state: "done", steps: JSON.stringify(finalSteps), result: JSON.stringify(result) }))) {
        deps.log.warn({ tripId }, "trip setup: a newer run took over; this run's plan is written but not its result");
      }
      deps.notify(tripId, "trip", userId);
      deps.notify(tripId, "activities", userId);
      return result;
    } catch (error) {
      // A draft still being written finishes (or fails) before the run's end is recorded.
      if (drafting) await drafting;
      const steps = await progress.close();
      if (error instanceof TakenOver) {
        // The newer run writes its own plan and ends the setup; this one ends here without a word in storage.
        deps.log.warn({ tripId, runId }, "trip setup: a newer run took over; this run stopped writing its plan");
        throw new AppError(409, "conflict", error.message);
      }
      await repos.setup
        .finish(tripId, runId, { state: "failed", steps: JSON.stringify(steps), error: error instanceof Error ? error.message : String(error) })
        .catch(() => undefined);
      throw error;
    }
  }

  /**
   * The rules' plan for the run, written straight onto the route the run's plan will use (the current route while it
   * is empty, otherwise a new one) and saved as the run's draft, so the group sees a trip in seconds. Only the stops
   * (and the must-dos on their days): neighbourhoods and ideas wait for the run's plan. It never fails the run:
   * without a draft the run goes on as before.
   */
  async function draft(ctx: DraftContext): Promise<Drafted> {
    const { tripId, runId, owner, brief, input, tools, places, lookUp, arrivals, stillOwned, planBy, startDate } = ctx;
    let attempt: Attempt | null = null;
    try {
      const plan = await deps.rules.plan(input, tools, () => undefined, { deadline: planBy });
      await lookUp([...plan.cities, ...plan.stays, ...plan.ideas].map((x) => x.cityCode));
      attempt = { planner: deps.rules.kind, model: deps.rules.model, plan };
      // The draft as if the rules were the only planner: the same plan the run settles on if the AI planner fails.
      const next = nextStep({ ...brief, hasModel: false }, [attempt], places);
      if (next.kind !== "settled" || !next.plan.stops.length) return { attempt, laid: null, takenOver: false };
      const settled = next.plan;
      const { arriveModes } = await arrivals(settled.stops.map((s) => s.cityCode));
      await stillOwned();
      const laid = await deps.live.hold(() => layOutRoute(owner, settled, arriveModes, settled.target, { tripId, startDate }));
      const saved: TripSetupDraft = {
        routeId: laid.routeId,
        planner: settled.planner,
        summary: settled.summary,
        stops: setupStops(settled.stops, laid.stopIds),
        createdAt: nowIso(),
      };
      if (!(await repos.setup.draft(tripId, runId, JSON.stringify(saved)))) throw new TakenOver();
      return { attempt, laid: { ...laid, stops: settled.stops, arriveModes }, takenOver: false };
    } catch (error) {
      if (error instanceof TakenOver) return { attempt, laid: null, takenOver: true };
      deps.log.warn({ err: error, tripId }, "trip setup: couldn't write a first route; planning goes on without one");
      return { attempt, laid: null, takenOver: false };
    }
  }

  /** A settled plan's stops onto a route (new, or one with no stops), with the must-dos on their days. */
  async function layOutRoute(
    owner: MemberSession,
    settled: Settled,
    arriveModes: ArriveMode[],
    target: Settled["target"],
    { tripId, startDate }: { tripId: string; startDate: string },
  ): Promise<LaidRoute> {
    const routeId = "use" in target ? target.use : (await owner.createRoute(tripId, { name: target.create, tags: ["setup"] })).route.id;
    const laid = await owner.layOut(
      routeId,
      { startDate, stops: settled.stops.map((s, i) => ({ cityCode: s.cityCode, nights: s.nights, arriveMode: arriveModes[i], mustDos: s.mustDos })) },
      "latest",
    );
    for (const { error } of laid.mustDos.failed) deps.log.warn({ err: error, tripId }, "trip setup: couldn't add a must-do");
    return { routeId, stopIds: laid.stopIds, version: laid.version, failedMustDos: laid.mustDos.failed.length };
  }

  /**
   * Takes the draft's stops off its route so the run's plan can be laid out there: the route id once it is empty,
   * or null (leaving it as it is) when the route changed since the draft was written. Whoever changed it, it is
   * theirs now, so the plan goes on a new route beside it.
   */
  async function clearDraft(owner: MemberSession, laid: DraftRoute, tripId: string): Promise<string | null> {
    try {
      const view = await owner.route(laid.routeId);
      const untouched = view.route.version === laid.version && view.stops.map((s) => s.id).join(" ") === laid.stopIds.join(" ");
      if (!untouched) return null;
      let at: At = { version: laid.version };
      for (const stopId of laid.stopIds) at = { version: (await owner.removeStop(stopId, at)).version };
      return laid.routeId;
    } catch (error) {
      if (!(error instanceof MemberActionError && (error.kind === "conflict" || error.kind === "not_found" || error.kind === "gone"))) throw error;
      deps.log.info({ tripId, routeId: laid.routeId }, "trip setup: the first route changed while the planner worked; the plan goes on a new route");
      return null;
    }
  }

  /**
   * Writes a settled plan as the owner: the route laid out (its stops, each reached as `arriveModes` says, and the
   * must-dos planned on their day), the neighbourhoods, the ideas, and the quiz budget when the core says so. With a
   * draft on the route, its stops are kept when the plan's are the same and replaced when they aren't. An idea,
   * must-do or neighbourhood that can't be added is left out (with a tip saying how many); anything else stops the
   * run. `stillOwned` throws once a newer run has the trip; it is asked before each part of the plan is written.
   */
  async function write(
    owner: MemberSession,
    settled: Settled,
    arriveModes: ArriveMode[],
    { tripId, startDate }: { tripId: string; startDate: string },
    step: (key: SetupStepKey, status: SetupStep["status"], detail?: string | null) => void,
    stillOwned: () => Promise<void>,
    drafted: DraftRoute | null,
  ): Promise<{ settled: Settled; ids: Written }> {
    await stillOwned();
    let laid: Pick<LaidRoute, "routeId" | "stopIds" | "failedMustDos">;
    if (drafted && sameStops(drafted, settled.stops, arriveModes)) laid = drafted;
    else {
      const cleared = drafted ? await clearDraft(owner, drafted, tripId) : null;
      const target: Settled["target"] = cleared ? { use: cleared } : drafted ? { create: SETUP_ROUTE_NAME } : settled.target;
      laid = await layOutRoute(owner, settled, arriveModes, target, { tripId, startDate });
    }
    const { routeId, stopIds } = laid;

    let failedIdeas = laid.failedMustDos;
    const tolerate = async <T>(what: string, work: () => Promise<T>): Promise<T | null> => {
      try {
        return await work();
      } catch (error) {
        deps.log.warn({ err: error, tripId }, `trip setup: couldn't add ${what}`);
        return null;
      }
    };

    step("stays", "working");
    await stillOwned();
    const areas = await inBatches(settled.stays, WRITE_CONCURRENCY, (s) =>
      tolerate("a neighbourhood", () => owner.addArea(tripId, { cityCode: s.cityCode, name: s.name, vibes: s.vibes, lat: s.lat, lon: s.lon, note: s.note })),
    );
    const stays = settled.stays.filter((_, i) => areas[i]);
    const areaIds = areas.flatMap((a) => (a ? [a.id] : []));
    const failedStays = settled.stays.length - stays.length;

    step("ideas", "working");
    await stillOwned();
    // An idea that is the Same idea as an earlier one in its city waits for it, so it fills that one in rather than
    // racing it to be added twice.
    const repeat = settled.ideas.map((x, i) => settled.ideas.slice(0, i).some((y) => y.cityCode === x.cityCode && isSameIdea(y, x)));
    const addIdea = (x: SettledIdea) => tolerate("an idea", () => owner.addIdea(tripId, { cityCode: x.cityCode, title: x.title, tags: x.tags, url: x.url }));
    const added = await inBatches(settled.ideas, WRITE_CONCURRENCY, (x, i) => (repeat[i] ? Promise.resolve(null) : addIdea(x)));
    for (const [i, x] of settled.ideas.entries()) if (repeat[i]) added[i] = await addIdea(x);
    const ideas = settled.ideas.filter((_, i) => added[i]);
    const activityIds = added.flatMap((x) => (x ? [x.activityId] : []));
    failedIdeas += settled.ideas.length - ideas.length;

    if (settled.patchBudget != null) {
      await stillOwned();
      await owner.patchTrip(tripId, { budgetPerPerson: settled.patchBudget });
    }

    const tips = [...settled.tips];
    if (failedStays) tips.push(`${plural(failedStays, "neighbourhood", "neighbourhoods")} couldn't be added. Add ${failedStays === 1 ? "it" : "them"} from the city's areas if you want.`);
    if (failedIdeas) tips.push(`${plural(failedIdeas, "idea", "ideas")} couldn't be added. Add ${failedIdeas === 1 ? "it" : "them"} by hand if you want.`);
    return { settled: { ...settled, stays, ideas, tips }, ids: { routeId, stopIds, areaIds, activityIds } };
  }

  // Whether plans come from a model (and so count against the AI budget) or from the rules alone.
  return { status, prepare, run, usesModel: deps.planner != null };
}

export type TripSetup = ReturnType<typeof createTripSetup>;

/**
 * A run's progress writes, in order: at once when a step moves on, and at most every `everyMs` when only a detail
 * changed. `close` stops it and hands back the last steps, for the run's end (written with its result).
 */
function stepWriter(write: (steps: SetupStep[]) => Promise<unknown>, onError: (error: unknown) => void, everyMs = DETAIL_WRITE_MS) {
  let steps = freshSteps();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastWrite = 0;
  let closed = false;
  let chain: Promise<void> = Promise.resolve();
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (closed) return;
    lastWrite = Date.now();
    const snapshot = steps;
    chain = chain.then(() => write(snapshot)).then(() => undefined, onError);
  };
  return {
    apply(event: StepEvent) {
      if (closed) return;
      const next = advance(steps, event);
      if (next.change === "none") return;
      steps = next.steps;
      if (next.change === "status") flush();
      else timer ??= setTimeout(flush, Math.max(0, lastWrite + everyMs - Date.now()));
    },
    async close(): Promise<SetupStep[]> {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await chain;
      return steps;
    },
  };
}
