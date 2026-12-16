import {
  ASSISTANT_MAX_PROPOSALS,
  PROPOSAL_STALE_MESSAGE,
  type AssistantChange,
  type AssistantChangeCard,
  type AssistantDiff,
  type AssistantProposal,
  type AssistantProposalTarget,
  type AssistantTurn,
  type ChangeSetVia,
  type FoundPlace,
  type Hotel,
  type Hub,
  type LibraryActivity,
  type RouteView,
} from "@gadaboo/contracts";
import { classifyLink, urlsIn } from "@gadaboo/rules";
import type { AppContext } from "../../app";
import type { AuthUser } from "../../auth";
import { AppError, badRequest, notFound } from "../../errors";
import { newId, nowIso } from "../../ids";
import type { AssistantRepository } from "../../repositories/assistant";
import { changeSummary, createChangeSets, RunFailed, type Call } from "../changesets/service";
import { findPlacesWithin, LOOKUP_BUDGET_MS, type LookupCity, type LookupInput } from "../inbox/lookup";
import {
  advanceVersions,
  askFirstReason,
  checkProposal,
  describePlace,
  findProposal,
  hubKey,
  hubKind,
  markStale,
  openRouteIds,
  parseChangeInput,
  parseProposeInput,
  pastTense,
  SUGGEST_TOOL_NAME,
  updateProposal,
  type CheckedProposal,
  type Dropped,
  type ProposalFacts,
  type ProposalInput,
} from "./proposals";
import { diffFor, type DiffFacts } from "./diff";
import { trimRoute, type Seen } from "./helpers";
import { ToolError } from "../../ai";
import type { MemberSession } from "../members";

/** What propose_changes and change_plan need while one question is answered. */
export interface ProposeContext {
  tripId: string;
  /** GETs as the asking member. */
  read: MemberSession["read"];
  currentRouteId: string | null;
  routeIds: string[];
  /** The member's question, for the place lookup's context and for "the member named that route". */
  question: string;
  /** Suggestions made so far in this answer; new ones are added here. */
  made: AssistantProposal[];
}

/** change_plan also needs who is asking, and keeps what it changed. */
export interface ChangeContext extends ProposeContext {
  user: AuthUser;
  /** The member's name, for "Changed by Gadaboo for Sam". */
  actorName: string;
  seen: Seen;
  via: ChangeSetVia;
  /** False when every change must come back as a card ("Ask me first", or direct changes switched off). */
  direct: boolean;
  /** The route versions the agent was shown (the current route at the start of the question), by route id. */
  versions: Map<string, number>;
  /** Changes made straight away in this answer; new ones are added here. */
  changed: AssistantChangeCard[];
}

const enc = encodeURIComponent;

/** Station kinds that suit each travel mode, best first. */
const STATION_KIND: Record<string, string[]> = { hsr: ["hsr", "rail"], train: ["rail", "hsr"], maglev: ["maglev"], boat: ["ferry"], road: [] };

/** What proposals use of the app: change sets write as the member through its own routes. */
export type ProposalsContext = Pick<AppContext, "repos" | "log" | "lookupModel" | "places" | "members" | "auth" | "inject" | "notify" | "guards">;

/** What the tool says when the route moved on while the agent was working out the change. */
const PLAN_CHANGED = "Someone changed the plan while you were working on this.";

/** Kinds whose check reads the city's ideas (titles, cities, must-do tags). */
const NEEDS_LIBRARY = new Set<AssistantChange["kind"]>(["add_activity", "plan_activity", "schedule_activity", "unplan_activity"]);

/**
 * Changes to the plan, the part that talks to the API: checking changes as
 * the editor sees the trip (and finding the place behind new ideas), making
 * them straight away through change sets (change_plan), and suggestions with
 * Apply and Dismiss (propose_changes, and change_plan when it must ask
 * first). Every write is the normal API request, made in-process as the
 * editor, so role checks, validation, version locking and live updates
 * behave exactly as if they had made the change by hand.
 */
export function createProposals(ctx: ProposalsContext, repo: AssistantRepository) {
  const { repos } = ctx;
  const changeSets = createChangeSets(ctx);

  async function hubsFor(items: ProposalInput[]): Promise<Map<string, Hub>> {
    const hubs = new Map<string, Hub>();
    const legs = items.filter((p) => p.kind === "add_leg");
    const ids = [...new Set(legs.flatMap((p) => [p.from.hubId, p.to.hubId]).filter((x): x is string => Boolean(x)))];
    if (ids.length) for (const [hubId, hub] of await repos.explorer.getHubs(ids)) hubs.set(`hub:${hubId}`, hub);
    for (const p of legs) {
      for (const side of [p.from, p.to]) {
        if (side.hubId || !side.cityCode) continue;
        const key = hubKey(side, p.mode);
        if (hubs.has(key)) continue;
        const found = await repos.explorer.searchHubs({ q: "", city: side.cityCode.toUpperCase(), kind: hubKind(p.mode), limit: 50 });
        const preferred = STATION_KIND[p.mode] ?? [];
        const best = preferred.map((k) => found.find((h) => h.stationKind === k)).find(Boolean) ?? found[0];
        if (best) hubs.set(key, best);
      }
    }
    return hubs;
  }

  /** Runs the Feature 4 place lookup for new ideas, side by side, within the inbox's time budget. */
  async function lookUp(found: { checked: CheckedProposal }[], view: RouteView, question: string): Promise<Map<CheckedProposal, FoundPlace>> {
    const out = new Map<CheckedProposal, FoundPlace>();
    const model = ctx.lookupModel;
    const ideas = found.filter((f) => f.checked.change.kind === "add_activity");
    if (!model || !ideas.length) return out;
    const deadline = Date.now() + LOOKUP_BUDGET_MS;
    const routeCities: LookupCity[] = [...new Map(view.stops.map((s) => [s.city.code, { code: s.city.code, name: s.city.name, countryName: s.country.name }])).values()];
    const jobs: { checked: CheckedProposal; input: LookupInput; cityCode: string }[] = [];
    for (const { checked } of ideas) {
      const change = checked.change;
      if (change.kind !== "add_activity") continue;
      const city = await repos.cities.get(change.cityCode);
      if (!city) continue;
      jobs.push({
        checked,
        cityCode: city.code,
        input: {
          kind: "activity",
          title: change.title,
          city: { code: city.code, name: city.name, countryName: city.countryName },
          routeCities,
          link: change.url ? { url: change.url, kind: classifyLink(change.url), title: null, author: null } : null,
          note: change.note,
          message: question.slice(0, 4000),
        },
      });
    }
    const results = await findPlacesWithin(
      deadline,
      { model, places: ctx.places, repos },
      // Only links the member wrote back up what the lookup reports.
      jobs.map(({ input, cityCode }) => ({ input, messageUrls: urlsIn(question), knownCities: new Set([cityCode]) })),
      (err) => ctx.log.warn({ err }, "assistant place lookup failed"),
    );
    jobs.forEach(({ checked }, i) => {
      const place = results[i]?.place;
      if (place) out.set(checked, place);
    });
    return out;
  }

  interface Checked {
    view: RouteView;
    facts: ProposalFacts;
    accepted: { n: number; checked: CheckedProposal }[];
    dropped: Dropped[];
  }

  /** Checks each change against the route and library as the editor sees them now. */
  async function checkAll(routeId: string, items: { n: number; proposal: ProposalInput }[], dropped: Dropped[], pc: ProposeContext): Promise<Checked> {
    const inputs = items.map((i) => i.proposal);
    const needsLibrary = inputs.some((p) => NEEDS_LIBRARY.has(p.kind));
    const needsHotels = inputs.some((p) => p.kind === "choose_stay");
    const [view, activities, hotels] = await Promise.all([
      pc.read<RouteView>(`/routes/${enc(routeId)}`),
      needsLibrary ? pc.read<LibraryActivity[]>(`/trips/${enc(pc.tripId)}/activities`) : Promise.resolve([] as LibraryActivity[]),
      needsHotels ? pc.read<Hotel[]>(`/trips/${enc(pc.tripId)}/hotels`) : Promise.resolve([] as Hotel[]),
    ]);
    const codes = new Set<string>();
    for (const p of inputs) {
      if (p.kind === "add_activity" || p.kind === "add_stop") codes.add(p.cityCode.toUpperCase());
      if (p.kind === "add_leg") for (const side of [p.from, p.to]) if (side.cityCode) codes.add(side.cityCode.toUpperCase());
    }
    const cities = new Map<string, { code: string; name: string }>();
    await Promise.all(
      [...codes].map(async (c) => {
        const city = await repos.cities.get(c);
        if (city) cities.set(c, { code: city.code, name: city.name });
      }),
    );
    const facts: ProposalFacts = {
      view,
      activities,
      cities,
      hubs: await hubsFor(inputs),
      hotels: new Map(hotels.map((h) => [h.id, { id: h.id, name: h.name, cityCode: h.cityCode, cityName: h.cityName }])),
    };
    const out: Dropped[] = [...dropped];
    const accepted: { n: number; checked: CheckedProposal }[] = [];
    for (const { n, proposal } of items) {
      const checked = checkProposal(proposal, facts);
      if ("reason" in checked) out.push({ n, kind: proposal.kind, reason: checked.reason });
      else accepted.push({ n, checked });
    }
    out.sort((a, b) => a.n - b.n);
    return { view, facts, accepted, dropped: out };
  }

  function pickRoute(wanted: string | undefined, pc: ProposeContext): string {
    const routeId = wanted ?? pc.currentRouteId;
    if (!routeId) throw new ToolError("This trip has no routes yet.");
    if (!pc.routeIds.includes(routeId)) throw new ToolError(`No route ${routeId} in this trip. Route ids: ${pc.routeIds.join(", ")}.`);
    return routeId;
  }

  /** Records checked changes as open cards on this answer, as many as there is room for; returns the cards and what didn't fit. */
  async function makeCards(found: Checked, pc: ProposeContext, ask: string | null): Promise<{ made: AssistantProposal[]; dropped: Dropped[] }> {
    const room = Math.max(ASSISTANT_MAX_PROPOSALS - pc.made.length, 0);
    const fits = found.accepted.slice(0, room);
    const dropped = [
      ...found.dropped,
      ...found.accepted.slice(room).map(({ n, checked }) => ({ n, kind: checked.kind, reason: `That's the limit of ${ASSISTANT_MAX_PROPOSALS} suggestions per answer.` })),
    ].sort((a, b) => a.n - b.n);
    const places = await lookUp(fits, found.view, pc.question);
    const made = fits.map(({ checked }): AssistantProposal => {
      const place = places.get(checked);
      const change = checked.change.kind === "add_activity" && place ? { ...checked.change, place } : checked.change;
      return {
        id: newId("prop"),
        kind: checked.kind,
        routeId: checked.routeId,
        version: checked.version,
        summary: checked.summary,
        detail: describePlace(place),
        diff: diffFor(change, found.facts),
        status: "open",
        note: null,
        change,
        ...(ask ? { ask } : {}),
      };
    });
    pc.made.push(...made);
    return { made, dropped };
  }

  /**
   * The propose_changes tool. Writes nothing: checks each suggestion against
   * the route and library as the editor sees them, drops the ones that don't
   * fit (with the reason, for the model), and records the rest as open
   * proposals on this answer. Returns what the model reads.
   */
  async function propose(input: unknown, pc: ProposeContext, forEditors = false): Promise<unknown> {
    const parsed = forEditors
      ? parseProposeInput(input, ASSISTANT_MAX_PROPOSALS - pc.made.length, {
          name: SUGGEST_TOOL_NAME,
          list: "proposals",
          limit: `That's the limit of ${ASSISTANT_MAX_PROPOSALS} suggestions per answer.`,
        })
      : parseProposeInput(input, ASSISTANT_MAX_PROPOSALS - pc.made.length);
    if ("error" in parsed) throw new ToolError(parsed.error);
    const routeId = pickRoute(parsed.routeId, pc);
    const found = await checkAll(routeId, parsed.items, parsed.dropped, pc);
    const { made, dropped } = await makeCards(found, pc, null);
    return {
      suggested: made.map((p) => ({ id: p.id, summary: p.summary, detail: p.detail })),
      dropped,
      note: !made.length
        ? "Nothing was suggested."
        : forEditors
          ? "Nothing has changed: this member can't change the plan. Each suggestion is a card for an editor to apply from trip chat. Say briefly what you suggested and that an editor can apply it."
          : "The member sees each suggestion as a card with Apply and Dismiss. Nothing has changed yet: don't say it has. Mention briefly what you suggested.",
    };
  }

  /** The member's name on this trip, for "Changed by Gadaboo for Sam". */
  async function nameOf(user: AuthUser, tripId: string): Promise<string> {
    return (await repos.trips.members(tripId)).find((m) => m.id === user.id)?.name ?? user.name ?? "a member";
  }

  /**
   * The change_plan tool. Checks the changes like propose_changes, then
   * either makes them straight away as one change set (with an Undo), or,
   * when a change must be approved first, returns cards instead. The result
   * says which happened, so the model never claims a change that wasn't made.
   */
  async function changePlan(input: unknown, pc: ChangeContext): Promise<unknown> {
    const parsed = parseChangeInput(input);
    if ("error" in parsed) throw new ToolError(parsed.error);
    const routeId = pickRoute(parsed.routeId, pc);
    let found = await checkAll(routeId, parsed.items, parsed.dropped, pc);
    const shown = pc.versions.get(routeId);
    let moved = shown != null && shown !== found.view.route.version;
    const changedNote = () => (moved ? { planChanged: `${PLAN_CHANGED} The changes were checked again against the plan as it is now.` } : {});

    const asCards = async (ask: string) => {
      const { made, dropped } = await makeCards(found, pc, ask);
      return {
        applied: false,
        ...changedNote(),
        asked: ask,
        suggested: made.map((p) => ({ id: p.id, summary: p.summary, detail: p.detail })),
        dropped,
        note: made.length
          ? `Nothing has changed. ${ask} So each change is a card the member applies or dismisses. Ask them in one short question whether to go ahead; don't say it's done.`
          : "Nothing was changed.",
      };
    };

    for (let attempt = 0; ; attempt++) {
      if (!found.accepted.length) return { applied: false, ...changedNote(), dropped: found.dropped, note: "Nothing was changed. Fix the changes or explain why they can't be made." };
      // Ids that no longer fit the plan after someone else's edit: ask rather than guess.
      if (moved && found.dropped.length > parsed.dropped.length) return asCards(PLAN_CHANGED);
      const checked = found.accepted.map((a) => a.checked);
      const ask = pc.direct
        ? askFirstReason(checked, found.facts, { currentRouteId: pc.currentRouteId, question: pc.question })
        : "The member asked to approve every change first.";
      if (ask) return asCards(ask);

      const places = await lookUp(found.accepted, found.view, pc.question);
      const changes = checked.map((c) => (c.change.kind === "add_activity" && places.get(c) ? { ...c.change, place: places.get(c)! } : c.change));
      const call = await changeSets.asUser(pc.user);
      try {
        const run = await changeSets.execute(call, { by: pc.user.id, tripId: pc.tripId, routeId, expectVersion: found.view.route.version, steps: changes.map((change) => ({ change })) });
        const lines = checked.map((c) => pastTense(c.summary));
        const summary = changeSummary(lines, run.before, run.after);
        const changeSetId = await changeSets.record(pc.user, { tripId: pc.tripId, routeId, via: pc.via, lines, summary, run, actorName: pc.actorName });
        const diffs = changes.map((change) => diffFor(change, found.facts)).filter((d): d is AssistantDiff => d !== null);
        const note = run.notes.join(" ") || null;
        pc.changed.push({ changeSetId, routeId, summary, lines, diffs, status: "applied", via: pc.via, note });
        if (run.after) pc.versions.set(routeId, run.after.route.version);
        return {
          applied: true,
          ...changedNote(),
          changeSetId,
          summary,
          changes: lines,
          ...(note ? { notes: note } : {}),
          dropped: found.dropped,
          route: run.after ? trimRoute(run.after, pc.seen) : null,
          note: "Done: the plan is changed, and the member sees it with an Undo button. Say what you changed in one line, then answer from this route (the plan as it is now: dates, checks and cost).",
        };
      } catch (e) {
        if (!(e instanceof RunFailed)) throw e;
        // The plan moved between the check and the write: check again once against the plan as it is now.
        if (e.reason.status === 409 && e.ranBefore === 0 && attempt === 0) {
          found = await checkAll(routeId, parsed.items, parsed.dropped, pc);
          moved = true;
          continue;
        }
        if (e.reason.status === 409) return asCards(PLAN_CHANGED);
        if (e.reason.status >= 500) throw e.reason;
        return {
          applied: false,
          error: `${e.reason.message} ${e.rolledBack ? "Nothing was changed." : "Part of it may have changed; look at the route before saying anything."}`,
          dropped: found.dropped,
        };
      }
    }
  }

  type Outcome = { note: string | null; target: AssistantProposalTarget; view?: RouteView; changeSetId: string };

  /** Makes one suggestion's change as the member, recorded as a change set (so History can undo it). */
  async function run(call: Call, user: AuthUser, tripId: string, p: AssistantProposal, via: ChangeSetVia = "agent"): Promise<Outcome> {
    let result;
    try {
      result = await changeSets.execute(call, { by: user.id, tripId, routeId: p.routeId, expectVersion: p.version, steps: [{ change: p.change }] });
    } catch (e) {
      if (e instanceof RunFailed) throw e.reason;
      throw e;
    }
    const lines = [pastTense(p.summary)];
    const changeSetId = await changeSets.record(user, {
      tripId,
      routeId: p.routeId,
      via,
      lines,
      summary: changeSummary(lines, result.before, result.after),
      run: result,
      actorName: await nameOf(user, tripId),
    });
    const kind = p.change.kind;
    const target: AssistantProposalTarget =
      kind === "add_activity"
        ? { kind: "map", focus: result.createdActivityIds.map((id) => `act:${id}`) }
        : kind === "plan_activity" || kind === "schedule_activity" || kind === "unplan_activity"
          ? { kind: "itinerary", routeId: p.routeId! }
          : { kind: "route", routeId: p.routeId! };
    return { note: result.notes.join(" ") || null, target, view: kind === "add_activity" ? undefined : (result.after ?? undefined), changeSetId };
  }

  /** Saves a change to the member's thread, on top of whatever is stored now. */
  async function save(user: AuthUser, tripId: string, change: (turns: AssistantTurn[]) => AssistantTurn[]): Promise<AssistantTurn[]> {
    const next = change(await repo.turns(user.id, tripId));
    await repo.save(user.id, tripId, next);
    return next;
  }

  /**
   * Before/after views for suggestions still open, worked out again from the
   * plan as it is now (after another suggestion was applied), so each card
   * shows what Apply would do from here. `view` is the route as it is now;
   * null when only new ideas are shown again.
   */
  async function rediff(
    call: Call,
    tripId: string,
    view: RouteView | null,
    proposals: AssistantProposal[],
  ): Promise<Map<string, AssistantDiff | null>> {
    const out = new Map<string, AssistantDiff | null>();
    if (!proposals.length) return out;
    const changes = proposals.map((p) => p.change);
    const needsLibrary = changes.some((c) => NEEDS_LIBRARY.has(c.kind));
    const cityCodes = [...new Set(changes.flatMap((c) => (c.kind === "add_stop" || c.kind === "add_activity" ? [c.cityCode] : [])))];
    const hubIds = [...new Set(changes.flatMap((c) => (c.kind === "add_leg" ? [c.from.id, c.to.id] : [])))];
    const [activities, cities, hubs, hotels] = await Promise.all([
      needsLibrary ? call<LibraryActivity[]>("GET", `/trips/${enc(tripId)}/activities`) : Promise.resolve([] as LibraryActivity[]),
      Promise.all(cityCodes.map(async (code) => [code, await repos.cities.get(code)] as const)),
      hubIds.length ? repos.explorer.getHubs(hubIds) : Promise.resolve(new Map<string, Hub>()),
      changes.some((c) => c.kind === "choose_stay") ? call<Hotel[]>("GET", `/trips/${enc(tripId)}/hotels`) : Promise.resolve([] as Hotel[]),
    ]);
    const facts: DiffFacts = {
      view,
      activities,
      cities: new Map(cities.flatMap(([code, city]) => (city ? [[code, { code: city.code, name: city.name }] as const] : []))),
      hubs,
      hotels: new Map(hotels.map((h) => [h.id, { id: h.id, name: h.name }])),
    };
    for (const p of proposals) out.set(p.id, diffFor(p.change, facts));
    return out;
  }

  /**
   * Makes one open suggestion's change as `user`, recorded as a change set. A version conflict (the route changed
   * since) gives it back stale; any other refusal gives it back failed with the API's message.
   */
  async function applyOne(user: AuthUser, tripId: string, proposal: AssistantProposal, via: ChangeSetVia): Promise<{ result: AssistantProposal; outcome: Outcome | null }> {
    let result: AssistantProposal;
    let outcome: Outcome | null = null;
    try {
      const call = await changeSets.asUser(user);
      if (proposal.routeId) {
        // The route it was made against must still be at that version.
        const view = await call<RouteView>("GET", `/routes/${enc(proposal.routeId)}`).catch((e: unknown) => {
          if (e instanceof AppError && e.status === 404) throw new AppError(409, "version_conflict", "That route was deleted.");
          throw e;
        });
        if (view.route.version !== proposal.version) throw new AppError(409, "version_conflict", PROPOSAL_STALE_MESSAGE);
      }
      outcome = await run(call, user, tripId, proposal, via);
      result = { ...proposal, status: "applied", note: outcome.note, target: outcome.target, appliedAt: nowIso(), changeSetId: outcome.changeSetId };
    } catch (e) {
      if (!(e instanceof AppError) || e.status >= 500 || e.status === 401 || e.status === 403) throw e;
      result =
        e.status === 409
          ? { ...proposal, status: "stale", note: e.message === "That route was deleted." ? e.message : PROPOSAL_STALE_MESSAGE }
          : { ...proposal, status: "failed", note: e.message };
    }
    return { result, outcome };
  }

  return {
    propose,
    changePlan,
    /** Applies a suggestion that isn't in the member's own thread (a card in trip chat), as `user`. */
    applyCard: async (user: AuthUser, tripId: string, proposal: AssistantProposal, via: ChangeSetVia) => (await applyOne(user, tripId, proposal, via)).result,
    nameOf,
    /** When each change set was undone (null: not undone). */
    undoneAt: (ids: string[]) => changeSets.undoneAt(ids),

    /**
     * Applies one of the member's open suggestions as them. A version conflict
     * (the route changed since) marks it stale; any other refusal marks it
     * failed with the API's message.
     */
    async apply(user: AuthUser, tripId: string, proposalId: string): Promise<AssistantProposal> {
      const proposal = findProposal(await repo.turns(user.id, tripId), proposalId);
      if (!proposal) throw notFound("Suggestion");
      if (proposal.status === "applied" || proposal.status === "stale") return proposal;
      if (proposal.status !== "open") throw badRequest(proposal.status === "dismissed" ? "That suggestion was dismissed. Ask again." : "That suggestion couldn't be applied. Ask again.");

      const { result, outcome } = await applyOne(user, tripId, proposal, "agent");

      const newVersion = outcome?.view?.route.version;
      // Open suggestions on the same route stay open on the new version: show them against the route as it is now.
      // A new idea changes the city's list of ideas: other open new-idea cards for that city show it too.
      let diffs = new Map<string, AssistantDiff | null>();
      const applied = proposal.change;
      const sameCityIdea = (p: AssistantProposal) =>
        applied.kind === "add_activity" && p.change.kind === "add_activity" && p.change.cityCode === applied.cityCode;
      const onSameRoute = (p: AssistantProposal) => Boolean(outcome?.view && proposal.routeId) && p.routeId === proposal.routeId && p.version === proposal.version;
      if (result.status === "applied" && outcome) {
        const siblings = (await repo.turns(user.id, tripId))
          .flatMap((t) => t.proposals ?? [])
          .filter((p) => p.id !== proposalId && p.status === "open" && (onSameRoute(p) || sameCityIdea(p)));
        try {
          diffs = await rediff(await changeSets.asUser(user), tripId, outcome.view ?? null, siblings);
        } catch (err) {
          // The change is applied either way; the other cards keep their earlier view.
          ctx.log.warn({ err }, "assistant before/after refresh failed");
        }
      }
      const saved = await save(user, tripId, (turns) => {
        // A second click that lost the race keeps the first one's result.
        let next = updateProposal(turns, proposalId, (stored) => (stored.status === "open" ? result : stored));
        for (const [id, diff] of diffs) next = updateProposal(next, id, (stored) => (stored.status === "open" ? { ...stored, diff } : stored));
        return proposal.routeId && proposal.version != null && newVersion != null
          ? advanceVersions(next, proposal.routeId, proposal.version, newVersion)
          : next;
      });
      return findProposal(saved, proposalId) ?? result;
    },

    async dismiss(user: AuthUser, tripId: string, proposalId: string): Promise<AssistantProposal> {
      const turns = await repo.turns(user.id, tripId);
      const proposal = findProposal(turns, proposalId);
      if (!proposal) throw notFound("Suggestion");
      if (proposal.status !== "open" && proposal.status !== "stale") return proposal;
      const result: AssistantProposal = { ...proposal, status: "dismissed" };
      const saved = await save(user, tripId, (latest) =>
        updateProposal(latest, proposalId, (stored) => (stored.status === "open" || stored.status === "stale" ? result : stored)),
      );
      return findProposal(saved, proposalId) ?? result;
    },

    /** Marks open suggestions stale where their route moved on; saves when anything changed. */
    async refresh(user: AuthUser, tripId: string, turns: AssistantTurn[]): Promise<AssistantTurn[]> {
      const ids = openRouteIds(turns);
      if (!ids.length) return turns;
      const versions = new Map<string, number | null>();
      await Promise.all(
        ids.map(async (routeId) => {
          const stored = await repos.routes.load(routeId);
          versions.set(routeId, stored && stored.trip.id === tripId ? stored.route.version : null);
        }),
      );
      const next = markStale(turns, versions);
      if (!next) return turns;
      await repo.save(user.id, tripId, next);
      return next;
    },
  };
}

export type Proposals = ReturnType<typeof createProposals>;
