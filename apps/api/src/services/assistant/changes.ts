import {
  ASSISTANT_MAX_PROPOSALS,
  PROPOSAL_STALE_MESSAGE,
  type AssistantDiff,
  type AssistantProposal,
  type AssistantProposalTarget,
  type AssistantTurn,
  type FoundPlace,
  type Hub,
  type LibraryActivity,
  type RouteView,
} from "@gadaboo/contracts";
import { classifyLink, urlsIn } from "@gadaboo/rules";
import type { AppContext } from "../../app";
import type { AuthUser } from "../../auth";
import { badRequest, notFound } from "../../errors";
import { newId, nowIso } from "../../ids";
import type { AssistantRepository } from "../../repositories/assistant";
import { findPlacesWithin, LOOKUP_BUDGET_MS, type LookupCity, type LookupInput } from "../inbox/lookup";
import { MemberActionError, type MemberSession, type Pin } from "../members";
import {
  advanceVersions,
  checkProposal,
  describePlace,
  findProposal,
  hubKey,
  hubKind,
  markStale,
  openRouteIds,
  parseProposeInput,
  updateProposal,
  type CheckedProposal,
  type Dropped,
  type ProposalFacts,
  type ProposalInput,
} from "./proposals";
import { ToolError } from "../../ai";
import { diffFor, type DiffFacts } from "./diff";

/** What propose_changes needs while one question is answered. */
export interface ProposeContext {
  tripId: string;
  /** GETs as the asking member. */
  read: MemberSession["read"];
  currentRouteId: string | null;
  routeIds: string[];
  /** The member's question, for the place lookup's context. */
  question: string;
  /** Suggestions made so far in this answer; new ones are added here. */
  made: AssistantProposal[];
}

const enc = encodeURIComponent;

/** Station kinds that suit each travel mode, best first. */
const STATION_KIND: Record<string, string[]> = { hsr: ["hsr", "rail"], train: ["rail", "hsr"], maglev: ["maglev"], boat: ["ferry"], road: [] };

/** What proposals use of the app. */
export type ProposalsContext = Pick<AppContext, "repos" | "log" | "lookupModel" | "places" | "members">;

/**
 * Suggested changes, the part that talks to the API: checking suggestions as
 * the editor sees the trip (and finding the place behind new ideas), then
 * Apply and Dismiss. Apply is a Member action as the editor, so role checks,
 * validation, version locking and live updates behave exactly as if they had
 * made the change by hand.
 */
export function createProposals(ctx: ProposalsContext, repo: AssistantRepository) {
  const { repos } = ctx;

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

  /**
   * The propose_changes tool. Writes nothing: checks each suggestion against
   * the route and library as the editor sees them, drops the ones that don't
   * fit (with the reason, for the model), and records the rest as open
   * proposals on this answer. Returns what the model reads.
   */
  async function propose(input: unknown, pc: ProposeContext): Promise<unknown> {
    const parsed = parseProposeInput(input, ASSISTANT_MAX_PROPOSALS - pc.made.length);
    if ("error" in parsed) throw new ToolError(parsed.error);
    const routeId = parsed.routeId ?? pc.currentRouteId;
    if (!routeId) throw new ToolError("This trip has no routes yet.");
    if (!pc.routeIds.includes(routeId)) throw new ToolError(`No route ${routeId} in this trip. Route ids: ${pc.routeIds.join(", ")}.`);
    const items = parsed.items.map((i) => i.proposal);
    const needsLibrary = items.some((p) => p.kind === "add_activity" || p.kind === "plan_activity");
    const [view, activities] = await Promise.all([
      pc.read<RouteView>(`/routes/${enc(routeId)}`),
      needsLibrary ? pc.read<LibraryActivity[]>(`/trips/${enc(pc.tripId)}/activities`) : Promise.resolve([] as LibraryActivity[]),
    ]);
    const codes = new Set<string>();
    for (const p of items) {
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
    const facts: ProposalFacts = { view, activities, cities, hubs: await hubsFor(items) };

    const dropped: Dropped[] = [...parsed.dropped];
    const accepted: { n: number; checked: CheckedProposal }[] = [];
    for (const { n, proposal } of parsed.items) {
      const checked = checkProposal(proposal, facts);
      if ("reason" in checked) dropped.push({ n, kind: proposal.kind, reason: checked.reason });
      else accepted.push({ n, checked });
    }
    const places = await lookUp(accepted, view, pc.question);

    const made = accepted.map(({ checked }): AssistantProposal => {
      const place = places.get(checked);
      const change = checked.change.kind === "add_activity" && place ? { ...checked.change, place } : checked.change;
      return {
        id: newId("prop"),
        kind: checked.kind,
        routeId: checked.routeId,
        version: checked.version,
        summary: checked.summary,
        detail: describePlace(place),
        diff: diffFor(change, facts),
        status: "open",
        note: null,
        change,
      };
    });
    pc.made.push(...made);
    dropped.sort((a, b) => a.n - b.n);
    return {
      suggested: made.map((p) => ({ id: p.id, summary: p.summary, detail: p.detail })),
      dropped,
      note: made.length
        ? "The member sees each suggestion as a card with Apply and Dismiss. Nothing has changed yet: don't say it has. Mention briefly what you suggested."
        : "Nothing was suggested.",
    };
  }

  // --- apply and dismiss --------------------------------------------------------

  /** Saves a change to the member's thread, on top of whatever is stored now. */
  async function save(user: AuthUser, tripId: string, change: (turns: AssistantTurn[]) => AssistantTurn[]): Promise<AssistantTurn[]> {
    const next = change(await repo.turns(user.id, tripId));
    await repo.save(user.id, tripId, next);
    return next;
  }

  type Outcome = { note: string | null; target: AssistantProposalTarget; view?: RouteView };

  const pinNote = (pin: Pin) => (pin === "check" ? " Check the pin on the map." : pin === "not_found" ? " Couldn't find it on the map." : "");

  /** Makes the change as the member, at the route version it was suggested against. */
  async function run(session: MemberSession, tripId: string, p: AssistantProposal): Promise<Outcome> {
    const change = p.change;
    const routeId = p.routeId!;
    const at = { version: p.version! };
    switch (change.kind) {
      case "add_activity": {
        const added = await session.addIdea(tripId, {
          cityCode: change.cityCode,
          title: change.title,
          tags: change.tags,
          url: change.url,
          found: change.place ?? null,
          note: change.note,
        });
        const target: AssistantProposalTarget = { kind: "map", focus: [`act:${added.activityId}`] };
        // Suggested again after someone added it: the existing idea gets what's missing.
        if (added.existed) return { note: `"${added.title}" is already one of ${added.cityName}'s ideas; filled in missing links.${pinNote(added.pin)}`, target };
        return { note: `Added to ${added.cityName}'s ideas.${pinNote(added.pin)}`, target };
      }
      case "plan_activity": {
        const { view } = await session.plan(
          change.stopId,
          change.activityId,
          {
            ...(change.day !== undefined ? { day: change.day } : {}),
            ...(change.startTime !== undefined ? { startTime: change.startTime } : {}),
            ...(change.durationMin !== undefined ? { durationMin: change.durationMin } : {}),
          },
          at,
        );
        return { note: null, target: { kind: "itinerary", routeId }, view };
      }
      case "set_nights": {
        const { view } = await session.setNights(change.stopId, change.nights, at);
        return { note: null, target: { kind: "route", routeId }, view };
      }
      case "add_stop": {
        const { view } = await session.addStop(routeId, { cityCode: change.cityCode, nights: change.nights, ...(change.afterStopId ? { after: change.afterStopId } : {}) }, at);
        return { note: null, target: { kind: "route", routeId }, view };
      }
      case "add_leg": {
        const { view, existed } = await session.addLeg(
          change.stopId,
          { mode: change.mode, from: change.from, to: change.to, operator: change.operator, number: change.number, departAt: change.departAt, arriveAt: change.arriveAt, status: "idea" },
          at,
        );
        return { note: existed ? `${change.number} is already on that stop.` : null, target: { kind: "route", routeId }, view };
      }
    }
  }

  /**
   * Before/after views for suggestions still open, worked out again from the
   * plan as it is now (after another suggestion was applied), so each card
   * shows what Apply would do from here. `view` is the route as it is now;
   * null when only new ideas are shown again.
   */
  async function rediff(
    session: MemberSession,
    tripId: string,
    view: RouteView | null,
    proposals: AssistantProposal[],
  ): Promise<Map<string, AssistantDiff | null>> {
    const out = new Map<string, AssistantDiff | null>();
    if (!proposals.length) return out;
    const changes = proposals.map((p) => p.change);
    const needsLibrary = changes.some((c) => c.kind === "plan_activity" || c.kind === "add_activity");
    const cityCodes = [...new Set(changes.flatMap((c) => (c.kind === "add_stop" || c.kind === "add_activity" ? [c.cityCode] : [])))];
    const hubIds = [...new Set(changes.flatMap((c) => (c.kind === "add_leg" ? [c.from.id, c.to.id] : [])))];
    const [activities, cities, hubs] = await Promise.all([
      needsLibrary ? session.read<LibraryActivity[]>(`/trips/${enc(tripId)}/activities`) : Promise.resolve([] as LibraryActivity[]),
      Promise.all(cityCodes.map(async (code) => [code, await repos.cities.get(code)] as const)),
      hubIds.length ? repos.explorer.getHubs(hubIds) : Promise.resolve(new Map<string, Hub>()),
    ]);
    const facts: DiffFacts = {
      view,
      activities,
      cities: new Map(cities.flatMap(([code, city]) => (city ? [[code, { code: city.code, name: city.name }] as const] : []))),
      hubs,
    };
    for (const p of proposals) out.set(p.id, diffFor(p.change, facts));
    return out;
  }

  return {
    propose,

    /**
     * Applies one of the member's open suggestions as them, at the route
     * version it was made against. A conflict (the route changed since) or a
     * route or stop that is gone marks it stale; a refusal (invalid, not
     * found) marks it failed with the API's message.
     */
    async apply(user: AuthUser, tripId: string, proposalId: string): Promise<AssistantProposal> {
      const proposal = findProposal(await repo.turns(user.id, tripId), proposalId);
      if (!proposal) throw notFound("Suggestion");
      if (proposal.status === "applied" || proposal.status === "stale") return proposal;
      if (proposal.status !== "open") throw badRequest(proposal.status === "dismissed" ? "That suggestion was dismissed. Ask again." : "That suggestion couldn't be applied. Ask again.");

      let result: AssistantProposal;
      let outcome: Outcome | null = null;
      const session = await ctx.members.as({ id: user.id, name: user.name ?? null, isDemo: user.isDemo });
      try {
        outcome = await run(session, tripId, proposal);
        result = { ...proposal, status: "applied", note: outcome.note, target: outcome.target, appliedAt: nowIso() };
      } catch (e) {
        if (!(e instanceof MemberActionError) || e.kind === "forbidden") throw e;
        if (e.kind === "conflict" || e.kind === "gone") {
          const deleted = e.kind === "gone" && proposal.routeId != null && !(await repos.access.routeRole(proposal.routeId, user.id));
          result = { ...proposal, status: "stale", note: deleted ? "That route was deleted." : PROPOSAL_STALE_MESSAGE };
        } else {
          result = { ...proposal, status: "failed", note: e.message };
        }
      }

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
          diffs = await rediff(session, tripId, outcome.view ?? null, siblings);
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
