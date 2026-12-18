import {
  hasRole,
  UNDO_CONFLICT_MESSAGE,
  type AssistantChange,
  type ChangeSetUndoResult,
  type ChangeSetVia,
  type ChangeSetView,
  type Role,
  type RouteView,
} from "@gadaboo/contracts";
import { daysBetween, listNames, shortDate } from "@gadaboo/rules";
import type { AppContext } from "../../app";
import type { AuthUser } from "../../auth";
import { AppError, notFound } from "../../errors";
import { newId, nowIso } from "../../ids";
import type { StoredChangeSet } from "../../repositories/changesets";
import { MemberActionError, type At, type LegTarget, type MemberSession } from "../members";
import { bookedLosses, findLeg, inverseOf, legDraft, legsLosingPrivate, opsFor, stayDraft, StaleChange, type Op } from "./ops";

/** How long an undo's claim holds before another undo may take it over (one that crashed part way). */
const UNDO_CLAIM_MS = 2 * 60_000;

/** One step of a run: a change (its operations worked out when it runs) or an operation as stored. */
export type Step = { change: AssistantChange } | { op: Op };

export interface RunResult {
  /** The operations that ran, in order. */
  ran: Op[];
  /** What undoes them, in the order to run. */
  inverse: Op[];
  before: RouteView | null;
  after: RouteView | null;
  /** Things worth saying: a pin to check, an idea kept because someone voted on it. */
  notes: string[];
  /** Ideas a create_activity made. */
  createdActivityIds: string[];
  /** Ideas a create_activity made or, finding the same idea already there, filled in: what the map shows. */
  focusActivityIds: string[];
}

/**
 * A run that failed part way. What had run was put back (rolledBack), unless
 * that failed too. `cause` is the API's refusal.
 */
export class RunFailed extends Error {
  constructor(
    readonly reason: AppError,
    readonly ranBefore: number,
    readonly rolledBack: boolean,
  ) {
    super(reason.message);
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "You're now home on Jun 14, one day later." when the home date moved; null when it didn't. */
export function homeShift(before: string | null | undefined, after: string | null | undefined): string | null {
  if (!before || !after || before === after) return null;
  const days = daysBetween(before, after);
  const n = Math.abs(days);
  const amount = n === 1 ? "one day" : `${n} days`;
  return `You're now home on ${shortDate(after)}, ${amount} ${days > 0 ? "later" : "earlier"}.`;
}

/** "Added Chengdu for 2 nights after Chongqing. You're now home on Jun 14, one day later." */
export function changeSummary(lines: string[], before: RouteView | null, after: RouteView | null): string {
  const said = lines.map((l) => (/[.!?]$/.test(l) ? l : `${l}.`));
  const shown = said.length > 3 ? [...said.slice(0, 2), `And ${plural(said.length - 2, "more change")}.`] : said;
  const home = homeShift(before?.checks.returnDate, after?.checks.returnDate);
  return [...shown, ...(home ? [home] : [])].join(" ");
}

/**
 * Change sets, the part that writes: runs a list of changes as a member,
 * each operation a Member action (so guards, validation, version checks
 * and live updates all apply), works out each step's inverse from the route
 * just before it, puts things back when a step fails, records what ran, and
 * undoes it later.
 */
/**
 * The route version a change set can be undone at: the version it left,
 * moved on by each later change on the route that was undone since (newest
 * last). So after undoing the later change, the one before it can be undone.
 */
export function undoVersion(cs: StoredChangeSet, all: StoredChangeSet[]): number | null {
  let version = cs.versionAfter;
  const seen = new Set([cs.id]);
  for (;;) {
    const next = all.find(
      (o) => !seen.has(o.id) && o.routeId === cs.routeId && o.undoneAt && o.undoneVersion != null && o.versionBefore === version && o.versionAfter !== version,
    );
    if (!next) return version;
    seen.add(next.id);
    version = next.undoneVersion;
  }
}

/** What change sets use of the app: they write only as the member, through Member actions. */
export type ChangeSetsContext = Pick<AppContext, "repos" | "members" | "live" | "notify" | "log" | "guards">;

export function createChangeSets(ctx: ChangeSetsContext) {
  const { repos } = ctx;

  /** One operation as a Member action; returns the route after it (null when it doesn't return one) and anything worth saying. */
  async function runOp(
    session: MemberSession,
    op: Op,
    view: RouteView | null,
  ): Promise<{ view: RouteView | null; note?: string; createdActivityId?: string; filledActivityId?: string }> {
    // Route writes are for the route as this run last saw it (no route: version 0, which nothing is at).
    const at: At = { version: view?.route.version ?? 0 };
    /** Where the leg is on the route as it stands: on a stop, or among the legs home. */
    const legTarget = (legId: string): LegTarget => {
      if (!view) throw new MemberActionError("gone", "That route is gone.");
      return findLeg(view, legId)?.stopId ?? { home: view.route.id };
    };

    switch (op.op) {
      case "patch_stop":
        return { view: (await session.patchStop(op.stopId, op.fields, at)).view };
      case "add_stop":
        return { view: (await session.addStop(op.routeId, { cityCode: op.cityCode, nights: op.nights, position: op.position }, at)).view };
      case "delete_stop":
        return { view: (await session.removeStop(op.stopId, at)).view };
      case "order":
        return { view: (await session.reorder(op.routeId, op.stopIds, at)).view };
      case "nights":
        return { view: (await session.setStopNights(op.routeId, op.nights, at)).view };
      case "plan":
        return { view: (await session.plan(op.stopId, op.activityId, op.when)).view };
      case "unplan":
        return { view: (await session.unplan(op.stopId, op.activityId)).view };
      case "add_leg":
        // Always added, even next to one with the same number: an undo puts back exactly what was there.
        return { view: (await session.addLeg(op.stopId ?? { home: op.routeId }, legDraft(op), at, { evenIfSame: true })).view };
      case "patch_leg":
        return { view: (await session.patchLeg(legTarget(op.legId), op.legId, op.fields, at)).view };
      case "delete_leg":
        return { view: (await session.removeLeg(legTarget(op.legId), op.legId, at)).view };
      case "set_stay":
        return { view: (await session.putStay(op.stopId, op.hotelId, stayDraft(op.stay), at)).view };
      case "delete_stay":
        return { view: (await session.removeStay(op.stopId, op.hotelId, at)).view };

      case "create_activity": {
        // The Same idea already there (someone added it meanwhile) has its gaps filled instead. Nothing is created,
        // so Undo leaves that idea alone.
        const idea = await session.addIdea(op.tripId, { cityCode: op.cityCode, title: op.title, tags: op.tags, url: op.url, note: op.note, found: op.place ?? null });
        if (idea.existed) {
          const filled = idea.filled ? "; filled in missing links" : "";
          return { view, note: `"${idea.title}" is already one of ${idea.cityName}'s ideas${filled}.`, filledActivityId: idea.activityId };
        }
        let note = `Added to ${idea.cityName}'s ideas.`;
        if (idea.pin === "check") note += " Check the pin on the map.";
        if (idea.pin === "not_found") note += " Couldn't find it on the map.";
        return { view, note, createdActivityId: idea.activityId };
      }

      case "remove_activity": {
        const idea = (await session.ideas(op.tripId)).find((a) => a.id === op.activityId);
        if (!idea) return { view };
        const touched = idea.votes !== 0 || (idea.ups ?? 0) > 0 || (idea.downs ?? 0) > 0 || idea.commentCount > op.comments || idea.plannedIn.length > 0;
        if (touched) return { view, note: `Kept "${idea.title}" in the ideas: someone voted, commented or planned it since.` };
        await session.removeIdea(op.activityId);
        return { view };
      }

      case "restore_stop": {
        const { stop } = op;
        const restored = await session.restoreStop(
          op.routeId,
          op.position,
          {
            cityCode: stop.cityCode,
            nights: stop.nights,
            arriveMode: stop.arriveMode,
            arriveNote: stop.arriveNote,
            notes: stop.notes,
            stayCadPerNight: stop.stayCadPerNight,
            arriveCostCad: stop.arriveCostCad,
            legs: stop.legs.map((leg) => legDraft({ op: "add_leg", routeId: op.routeId, stopId: null, leg })),
            stays: stop.stays.map(({ hotelId, ...stay }) => ({ hotelId, ...stayDraft(stay) })),
            plans: stop.plans.map((p) => ({ activityId: p.activityId, day: p.day, startTime: p.startTime, durationMin: p.durationMin })),
          },
          at,
        );
        const gone = restored.missingIdeas.length;
        return { view: restored.view, ...(gone ? { note: `${plural(gone, "planned idea")} in ${stop.cityName} no longer exist.` } : {}) };
      }
    }
  }

  /** Booking references and seats of tickets about to be deleted, so an undo can put them back. */
  async function privatesFor(session: MemberSession, op: Op, view: RouteView | null) {
    const ids = legsLosingPrivate(op, view);
    const out = new Map<string, { bookingRef?: string | null; seat?: string | null }>();
    for (const id of ids) {
      try {
        const p = await session.legPrivate(id);
        out.set(id, { bookingRef: p.bookingRef ?? null, seat: p.seat ?? null });
      } catch {
        // Not allowed or gone: the ticket comes back without them.
      }
    }
    return out;
  }

  /** A session for the member a run is made as. */
  const sessionFor = (user: AuthUser) => ctx.members.as({ id: user.id, name: user.name ?? null, isDemo: user.isDemo });

  /**
   * Runs the steps in order as the member. `expectVersion` is the route
   * version the changes were checked against: a different one is a 409
   * before anything runs. On the first failure, what already ran is put back
   * by running its inverses, newest first, and RunFailed says how that went.
   */
  function execute(session: MemberSession, input: { tripId: string; routeId: string | null; expectVersion: number | null; steps: Step[] }): Promise<RunResult> {
    // One live update per run, sent when it ends: each Member action's own are held back, and so is a rollback's.
    return ctx.live.hold(() => executeHeld(session, input));
  }

  async function executeHeld(session: MemberSession, input: { tripId: string; routeId: string | null; expectVersion: number | null; steps: Step[] }): Promise<RunResult> {
    let view = input.routeId ? await session.route(input.routeId) : null;
    if (input.expectVersion != null && view && view.route.version !== input.expectVersion) {
      throw new RunFailed(new AppError(409, "version_conflict", "The plan changed."), 0, true);
    }
    const before = view;
    const ran: Op[] = [];
    const inverses: Op[][] = [];
    const notes: string[] = [];
    const createdActivityIds: string[] = [];
    const focusActivityIds: string[] = [];
    try {
      for (const step of input.steps) {
        let ops: Op[];
        try {
          ops = "change" in step ? opsFor(step.change, view, input.tripId) : [step.op];
        } catch (e) {
          if (e instanceof StaleChange) throw new AppError(409, "version_conflict", e.message);
          throw e;
        }
        for (const op of ops) {
          const privates = await privatesFor(session, op, view);
          const result = await runOp(session, op, view);
          const after = result.view ?? view;
          inverses.push(inverseOf(op, view, after, { createdActivityId: result.createdActivityId, privates }));
          ran.push(op);
          if (result.note) notes.push(result.note);
          if (result.createdActivityId) createdActivityIds.push(result.createdActivityId);
          const focus = result.createdActivityId ?? result.filledActivityId;
          if (focus) focusActivityIds.push(focus);
          view = after;
        }
      }
    } catch (e) {
      const cause = e instanceof AppError ? e : new AppError(500, "internal", "Something went wrong while changing the plan.");
      if (!(e instanceof AppError)) ctx.log.error({ err: e }, "change set: a step failed");
      let rolledBack = true;
      if (ran.length) {
        try {
          let current = input.routeId ? await session.route(input.routeId) : null;
          for (const op of [...inverses].reverse().flat()) current = (await runOp(session, op, current)).view ?? current;
        } catch (err) {
          rolledBack = false;
          ctx.log.warn({ err }, "change set: couldn't put back what had run");
        }
      }
      throw new RunFailed(cause, ran.length, rolledBack);
    }
    return { ran, inverse: [...inverses].reverse().flat(), before, after: view, notes, createdActivityIds, focusActivityIds };
  }

  function toView(cs: StoredChangeSet, user: AuthUser, role: Role | null, all: StoredChangeSet[]): ChangeSetView {
    const blocked = cs.undoneAt
      ? null
      : cs.routeId && cs.versionAfter != null && cs.routeVersion == null
        ? "The route was deleted."
        : cs.versionAfter != null && cs.routeVersion !== undoVersion(cs, all)
          ? UNDO_CONFLICT_MESSAGE
          : null;
    return {
      id: cs.id,
      tripId: cs.tripId,
      routeId: cs.routeId,
      routeName: cs.routeName,
      actor: { id: cs.actorId, name: cs.actorName },
      via: cs.via,
      summary: cs.summary,
      lines: cs.lines,
      createdAt: cs.createdAt,
      undoneAt: cs.undoneAt,
      undoneBy: cs.undoneBy ? { id: cs.undoneBy, name: cs.undoneByName ?? "Someone" } : null,
      canUndo: !user.isDemo && hasRole(role, "editor") && !cs.undoneAt && !blocked,
      blocked,
    };
  }

  return {
    sessionFor,
    execute,

    /** Records a run as one change set and tells everyone on the trip. Returns its id. */
    async record(
      user: AuthUser,
      input: { tripId: string; routeId: string | null; via: ChangeSetVia; lines: string[]; summary: string; run: RunResult; actorName: string },
    ): Promise<string> {
      const id = newId("cs");
      const { run } = input;
      const routeBound = Boolean(input.routeId && run.after);
      await repos.changeSets.create({
        id,
        tripId: input.tripId,
        routeId: input.routeId,
        actorId: user.id,
        via: input.via,
        summary: input.summary,
        lines: input.lines,
        ops: run.ran,
        inverse: run.inverse,
        // Changes to a city's ideas only don't depend on the route's version.
        versionBefore: routeBound && run.ran.some((o) => o.op !== "create_activity") ? (run.before?.route.version ?? null) : null,
        versionAfter: routeBound && run.ran.some((o) => o.op !== "create_activity") ? (run.after?.route.version ?? null) : null,
        createdAt: nowIso(),
      });
      ctx.notify(input.tripId, { kind: "changeset", changeSetId: id, routeId: input.routeId, summary: input.summary, actorName: input.actorName, via: input.via, undone: false }, user.id);
      return id;
    },

    async list(user: AuthUser, tripId: string, role: Role, limit: number): Promise<ChangeSetView[]> {
      const all = await repos.changeSets.list(tripId, 50);
      return all.slice(0, limit).map((cs) => toView(cs, user, role, all));
    },

    /** When each of these change sets was undone (null: not undone). */
    undoneAt: (ids: string[]) => repos.changeSets.undoneAt(ids),

    /**
     * Undoes a change set as `user`, who needs the editor role on its trip.
     * The route must be at the version the change left it at, nothing booked
     * may be removed, and it never half-applies.
     */
    async undo(user: AuthUser, id: string): Promise<ChangeSetUndoResult> {
      const cs = await repos.changeSets.get(id);
      if (!cs) throw notFound("Change");
      const { role } = await ctx.guards.trip(user, cs.tripId, "editor");
      if (cs.undoneAt) throw new AppError(409, "version_conflict", "That change was already undone.");
      const session = await sessionFor(user);
      const all = await repos.changeSets.list(cs.tripId, 50);
      const expect = undoVersion(cs, all);
      let view: RouteView | null = null;
      if (cs.routeId && cs.versionAfter != null) {
        view = await session.route(cs.routeId).catch((e: unknown) => {
          if (e instanceof AppError && e.status === 404) throw new AppError(409, "version_conflict", "The route was deleted, so this can't be undone.");
          throw e;
        });
        if (view.route.version !== expect) throw new AppError(409, "version_conflict", UNDO_CONFLICT_MESSAGE);
      }
      const inverse = cs.inverse as Op[];
      const booked = view ? bookedLosses(inverse, view) : [];
      if (booked.length) {
        throw new AppError(409, "version_conflict", `Undo would remove ${listNames(booked)}, which ${booked.length === 1 ? "is" : "are"} booked now. Change it by hand.`);
      }
      // Claim it first: a change with no route has no version to stop a second undo running it again at the same time.
      const claimedAt = Date.now();
      if (!(await repos.changeSets.claimUndo(id, new Date(claimedAt).toISOString(), new Date(claimedAt - UNDO_CLAIM_MS).toISOString()))) {
        throw new AppError(409, "version_conflict", "That change was already undone.");
      }
      let run: RunResult;
      try {
        run = await execute(session, { tripId: cs.tripId, routeId: cs.versionAfter != null ? cs.routeId : null, expectVersion: cs.versionAfter != null ? expect : null, steps: inverse.map((op) => ({ op })) });
      } catch (e) {
        // Nothing changed: let go, so it can be tried again. Part of it ran: keep the claim, so a retry right away
        // doesn't run that part twice (another undo can take it over once the claim is stale).
        if (!(e instanceof RunFailed) || e.rolledBack || e.ranBefore === 0) await repos.changeSets.releaseUndo(id).catch(() => undefined);
        if (!(e instanceof RunFailed)) throw e;
        if (e.reason.status === 409 && e.ranBefore === 0) throw new AppError(409, "version_conflict", UNDO_CONFLICT_MESSAGE);
        const status = e.reason.status >= 500 ? 500 : 409;
        throw new AppError(
          status,
          status === 500 ? "internal" : "version_conflict",
          `Couldn't undo it: ${e.reason.message} ${e.rolledBack ? "Nothing was changed." : "Part of it may be undone; check the route."}`,
        );
      }
      if (!(await repos.changeSets.markUndone(id, user.id, nowIso(), cs.versionAfter != null ? (run.after?.route.version ?? null) : null))) throw new AppError(409, "version_conflict", "That change was already undone.");
      const name = (await repos.trips.members(cs.tripId)).find((m) => m.id === user.id)?.name ?? user.name ?? "Someone";
      ctx.notify(cs.tripId, { kind: "changeset", changeSetId: id, routeId: cs.routeId, summary: cs.summary, actorName: name, via: cs.via, undone: true }, user.id);
      const stored = (await repos.changeSets.get(id)) ?? { ...cs, undoneAt: nowIso(), undoneBy: user.id, undoneByName: name };
      const fresh = await repos.changeSets.list(cs.tripId, 50);
      const route = cs.routeId ? (run.after ?? (await session.route(cs.routeId).catch(() => null))) : null;
      const kept = run.notes.length ? ` ${run.notes.join(" ")}` : "";
      return { changeSet: toView(stored, user, role, fresh), route, note: `Undone: ${cs.summary.split(/(?<=\.)\s/)[0]}${kept}` };
    },
  };
}

export type ChangeSets = ReturnType<typeof createChangeSets>;
