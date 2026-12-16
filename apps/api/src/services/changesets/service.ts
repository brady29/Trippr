import {
  hasRole,
  UNDO_CONFLICT_MESSAGE,
  type AssistantChange,
  type ChangeSetUndoResult,
  type ChangeSetVia,
  type ChangeSetView,
  type LegPrivate,
  type LibraryActivity,
  type Role,
  type RouteView,
} from "@gadaboo/contracts";
import { daysBetween, listNames, shortDate } from "@gadaboo/rules";
import type { AppContext } from "../../app";
import type { AuthUser } from "../../auth";
import { AppError, notFound } from "../../errors";
import { newId, nowIso } from "../../ids";
import type { StoredChangeSet } from "../../repositories/changesets";
import { bookedLosses, httpFor, inverseOf, legsLosingPrivate, opsFor, StaleChange, type HttpMethod, type Op } from "./ops";

/** A request against this API as one member, returning the body or throwing the API's error as an AppError. */
export type Call = <T = unknown>(method: HttpMethod, url: string, payload?: object) => Promise<T>;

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

const enc = encodeURIComponent;
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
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
 * Change sets, the part that talks to the API: runs a list of changes as a
 * member through the normal routes (so guards, validation, version checks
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

/** What change sets use of the app: they write as the member through its own routes. */
export type ChangeSetsContext = Pick<AppContext, "repos" | "auth" | "inject" | "places" | "notify" | "log" | "guards">;

export function createChangeSets(ctx: ChangeSetsContext) {
  const { repos } = ctx;

  async function asUser(user: AuthUser): Promise<Call> {
    const token = await ctx.auth.issue({ id: user.id, name: user.name ?? null }, "5m");
    return async <T = unknown>(method: HttpMethod, url: string, payload?: object): Promise<T> => {
      const res = await ctx.inject({ method, url, ...(payload ? { payload } : {}), headers: { authorization: `Bearer ${token}` } });
      let body: { error?: { code?: string; message?: string } } | undefined;
      try {
        body = res.json() as typeof body;
      } catch {
        body = undefined;
      }
      if (res.statusCode >= 400) {
        const code = res.statusCode === 409 ? "version_conflict" : res.statusCode === 403 ? "forbidden" : res.statusCode === 404 ? "not_found" : "bad_request";
        throw new AppError(res.statusCode, code, body?.error?.message ?? `Request failed (${res.statusCode})`);
      }
      return body as T;
    };
  }

  /** One operation; returns the route after it (null when it doesn't return one) and anything worth saying. */
  async function runOp(
    call: Call,
    op: Op,
    view: RouteView | null,
    by: string,
  ): Promise<{ view: RouteView | null; note?: string; createdActivityId?: string; filledActivityId?: string }> {
    const version = view?.route.version ?? 0;
    const simple = httpFor(op, version);
    if (simple) return { view: await call<RouteView>(simple.method, simple.url, simple.body) };

    switch (op.op) {
      case "create_activity": {
        const existing = await call<LibraryActivity[]>("GET", `/cities/${enc(op.cityCode)}/activities?tripId=${enc(op.tripId)}`);
        const place = op.place ?? null;
        // The same idea is already there (someone added it meanwhile): fill in its empty links instead of failing.
        // Nothing is created, so Undo leaves that idea alone.
        const dup = existing.find((a) => norm(a.title) === norm(op.title) || Boolean(op.url && a.url && a.url.trim() === op.url.trim()));
        if (dup) {
          const patch: Record<string, unknown> = {};
          if (!dup.url && op.url) patch.url = op.url;
          if (!dup.website && place?.website) patch.website = place.website;
          if (!dup.ticketUrl && place?.ticketUrl) patch.ticketUrl = place.ticketUrl;
          if (!dup.reserveUrl && place?.reserveUrl) patch.reserveUrl = place.reserveUrl;
          if (!dup.when && place?.eventDate) patch.when = { on: place.eventDate };
          if (Object.keys(patch).length) await call("PATCH", `/activities/${enc(dup.id)}`, patch);
          const filled = Object.keys(patch).length ? "; filled in missing links" : "";
          return { view, note: `"${dup.title}" is already one of ${dup.cityName}'s ideas${filled}.`, filledActivityId: dup.id };
        }
        const created = await call<LibraryActivity>("POST", "/activities", {
          tripId: op.tripId,
          cityCode: op.cityCode,
          title: op.title,
          tags: op.tags,
          url: op.url,
          // What the place lookup found; absent when it didn't run.
          ...(place?.website ? { website: place.website } : {}),
          ...(place?.ticketUrl ? { ticketUrl: place.ticketUrl } : {}),
          ...(place?.reserveUrl ? { reserveUrl: place.reserveUrl } : {}),
          ...(place?.eventDate ? { when: { on: place.eventDate } } : {}),
        });
        if (op.note) await call("POST", `/activities/${enc(created.id)}/comments`, { text: op.note.slice(0, 280) });
        let note = `Added to ${created.cityName}'s ideas.`;
        // The pin follows the inbox's rules: the geocoder's point, "placed" only when the lookup was confident.
        if (place && (place.placeStatus || place.mapsUrl)) {
          await ctx.places.pinFound(
            { id: created.id, placeStatus: created.placeStatus },
            {
              point: place.lat != null && place.lon != null ? { lat: place.lat, lon: place.lon } : null,
              address: place.address ?? null,
              status: place.placeStatus ?? null,
              mapsUrl: place.mapsUrl ?? null,
            },
          );
          ctx.notify(op.tripId, { kind: "activities" }, by);
          if (place.placeStatus === "check") note += " Check the pin on the map.";
          if (place.placeStatus === "not_found") note += " Couldn't find it on the map.";
        }
        return { view, note, createdActivityId: created.id };
      }

      case "remove_activity": {
        const all = await call<LibraryActivity[]>("GET", `/trips/${enc(op.tripId)}/activities`);
        const idea = all.find((a) => a.id === op.activityId);
        if (!idea) return { view };
        const touched = idea.votes !== 0 || (idea.ups ?? 0) > 0 || (idea.downs ?? 0) > 0 || idea.commentCount > op.comments || idea.plannedIn.length > 0;
        if (touched) return { view, note: `Kept "${idea.title}" in the ideas: someone voted, commented or planned it since.` };
        await call("DELETE", `/activities/${enc(op.activityId)}`);
        return { view };
      }

      case "restore_stop": {
        const { stop } = op;
        let current = await call<RouteView>("POST", `/routes/${enc(op.routeId)}/stops`, {
          cityCode: stop.cityCode,
          nights: stop.nights,
          position: op.position,
          arriveMode: stop.arriveMode,
          version,
        });
        const was = new Set((view?.stops ?? []).map((s) => s.id));
        const stopId = current.stops.find((s) => !was.has(s.id))?.id;
        if (!stopId) throw new AppError(409, "version_conflict", "The route changed while the stop was put back.");
        const skipped: string[] = [];
        try {
          for (const leg of stop.legs) {
            const simpleLeg = httpFor({ op: "add_leg", routeId: op.routeId, stopId, leg }, current.route.version)!;
            current = await call<RouteView>(simpleLeg.method, simpleLeg.url, simpleLeg.body);
          }
          // Shortlisted first: choosing or booking one sends the others back to the shortlist.
          const stays = [...stop.stays].sort((a, b) => Number(a.status !== "shortlist") - Number(b.status !== "shortlist"));
          for (const { hotelId, ...stay } of stays) {
            const put = httpFor({ op: "set_stay", stopId, hotelId, stay }, current.route.version)!;
            current = await call<RouteView>(put.method, put.url, put.body);
          }
          for (const plan of stop.plans) {
            try {
              current = await call<RouteView>("PUT", `/stops/${enc(stopId)}/plans/${enc(plan.activityId)}`, {
                day: plan.day,
                startTime: plan.startTime,
                durationMin: plan.durationMin,
              });
            } catch (e) {
              // An idea deleted since can't be planned again; the rest still goes back.
              if (e instanceof AppError && e.status === 404) skipped.push(plan.activityId);
              else throw e;
            }
          }
          current = await call<RouteView>("PATCH", `/stops/${enc(stopId)}`, {
            arriveMode: stop.arriveMode,
            ...(stop.arriveNote ? { arriveNote: stop.arriveNote } : {}),
            ...(stop.notes ? { notes: stop.notes } : {}),
            stayCadPerNight: stop.stayCadPerNight,
            arriveCostCad: stop.arriveCostCad,
            version: current.route.version,
          });
        } catch (e) {
          // Never leave half a stop behind.
          try {
            const fresh = await call<RouteView>("GET", `/routes/${enc(op.routeId)}`);
            await call("DELETE", `/stops/${enc(stopId)}?version=${fresh.route.version}`);
          } catch (cleanup) {
            ctx.log.warn({ err: cleanup }, "change set: couldn't remove a half restored stop");
          }
          throw e;
        }
        return { view: current, ...(skipped.length ? { note: `${plural(skipped.length, "planned idea")} in ${stop.cityName} no longer exist.` } : {}) };
      }

      default:
        throw new Error(`No runner for ${op.op}`);
    }
  }

  /** Booking references and seats of tickets about to be deleted, so an undo can put them back. */
  async function privatesFor(call: Call, op: Op, view: RouteView | null) {
    const ids = legsLosingPrivate(op, view);
    const out = new Map<string, { bookingRef?: string | null; seat?: string | null }>();
    for (const id of ids) {
      try {
        const p = await call<LegPrivate>("GET", `/legs/${enc(id)}/private`);
        out.set(id, { bookingRef: p.bookingRef ?? null, seat: p.seat ?? null });
      } catch {
        // Not allowed or gone: the ticket comes back without them.
      }
    }
    return out;
  }

  const routeOf = (call: Call, routeId: string) => call<RouteView>("GET", `/routes/${enc(routeId)}`);

  /**
   * Runs the steps in order as the member. `expectVersion` is the route
   * version the changes were checked against: a different one is a 409
   * before anything runs. On the first failure, what already ran is put back
   * by running its inverses, newest first, and RunFailed says how that went.
   */
  async function execute(call: Call, input: { by: string; tripId: string; routeId: string | null; expectVersion: number | null; steps: Step[] }): Promise<RunResult> {
    let view = input.routeId ? await routeOf(call, input.routeId) : null;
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
          const privates = await privatesFor(call, op, view);
          const result = await runOp(call, op, view, input.by);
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
          let current = input.routeId ? await routeOf(call, input.routeId) : null;
          for (const op of [...inverses].reverse().flat()) current = (await runOp(call, op, current, input.by)).view ?? current;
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
    asUser,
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
      const call = await asUser(user);
      const all = await repos.changeSets.list(cs.tripId, 50);
      const expect = undoVersion(cs, all);
      let view: RouteView | null = null;
      if (cs.routeId && cs.versionAfter != null) {
        view = await routeOf(call, cs.routeId).catch((e: unknown) => {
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
        run = await execute(call, { by: user.id, tripId: cs.tripId, routeId: cs.versionAfter != null ? cs.routeId : null, expectVersion: cs.versionAfter != null ? expect : null, steps: inverse.map((op) => ({ op })) });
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
      const route = cs.routeId ? (run.after ?? (await routeOf(call, cs.routeId).catch(() => null))) : null;
      const kept = run.notes.length ? ` ${run.notes.join(" ")}` : "";
      return { changeSet: toView(stored, user, role, fresh), route, note: `Undone: ${cs.summary.split(/(?<=\.)\s/)[0]}${kept}` };
    },
  };
}

export type ChangeSets = ReturnType<typeof createChangeSets>;
