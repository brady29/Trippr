/**
 * Member actions: changes to a Trip made as one Member, under exactly the rules that Member would face by hand. Every
 * write goes through the same HTTP route a person's browser calls (in-process, with a short-lived token for the
 * Member), so the role guard, the body schema, the demo account's read-only block, the route version check and the
 * live updates all apply. The inbox, the assistant, change sets (the assistant's Apply and Undo), Trip setup and a new
 * trip's first route change trips only through here.
 */
import {
  addStopBody,
  createActivityBody,
  createAreaBody,
  createHotelBody,
  createLegBody,
  createRouteBody,
  expenseBody,
  patchActivityBody,
  patchLegBody,
  patchStopBody,
  patchTripBody,
  planBody,
  reorderBody,
  setNightsBody,
  stayBody,
  type Area,
  type ErrorCode,
  type FoundPlace,
  type Hotel,
  type LedgerView,
  type LegPrivate,
  type LibraryActivity,
  type RouteView,
  type StopView,
  type TripDetail,
} from "@gadaboo/contracts";
import type { z } from "zod";
import type { AppContext } from "../../app";
import { addDays, mustDoDay, type MustDo } from "@gadaboo/rules";
import { DEMO_USER_ID } from "../../demo";
import { AppError, versionConflict } from "../../errors";

/** Which version of the Route a write is for: that exact version (or it's a conflict), or whatever is current (retried once). */
export type At = { version: number } | "latest";

export type MemberActionKind = "conflict" | "forbidden" | "not_found" | "invalid" | "gone";

const STATUS: Record<MemberActionKind, [number, ErrorCode]> = {
  conflict: [409, "version_conflict"],
  forbidden: [403, "forbidden"],
  not_found: [404, "not_found"],
  invalid: [400, "bad_request"],
  gone: [404, "not_found"],
};

/**
 * A Member action the API refused, with the route's own message. `gone`: the Route or Stop it was about no longer
 * exists. Server errors (5xx) are not MemberActionErrors: they are rethrown as the route answered them.
 */
export class MemberActionError extends AppError {
  constructor(
    readonly kind: MemberActionKind,
    message: string,
    details?: unknown,
  ) {
    super(STATUS[kind][0], STATUS[kind][1], message, details);
    this.name = "MemberActionError";
  }
}

export interface Member {
  id: string;
  name: string | null;
  /** The demo account; also recognised by its id. */
  isDemo?: boolean;
}

/** What the place lookup found, written to an idea where it has gaps. */
export type Pin = "placed" | "check" | "not_found" | null;

/** The body for a new Route. */
export type NewRoute = Pick<z.input<typeof createRouteBody>, "name" | "tags">;
/** The body for a new Stop. */
export type NewStop = Pick<z.input<typeof addStopBody>, "cityCode" | "nights" | "arriveMode" | "position"> & {
  /** The stop it goes after, or "start" (instead of a position); appended when neither is given. */
  after?: string;
};
export type StopPatchDraft = Omit<z.input<typeof patchStopBody>, "version">;
/** Several stops' nights, written as one change. */
export type NightsDraft = z.input<typeof setNightsBody>["nights"];
/** A whole stop list for an empty Route, in order, from the Trip's start date. */
export interface LayoutDraft {
  /** The Trip's start date the stop list was worked out from: if the Trip now starts on another day, it's a conflict. */
  startDate: string;
  stops: (Pick<z.input<typeof addStopBody>, "cityCode" | "arriveMode"> & {
    nights: number;
    /** Must-dos to plan at this stop, each on the stop's day its first date falls on. */
    mustDos?: readonly MustDo[];
  })[];
}
export type TripPatchDraft = Omit<z.input<typeof patchTripBody>, "homeCityCode">;
export type LegDraft = Omit<z.input<typeof createLegBody>, "version">;
export type LegPatchDraft = Omit<z.input<typeof patchLegBody>, "version">;
/** Where a leg is: on a stop (its id), or one of a route's legs home. */
export type LegTarget = string | { home: string };
export type HotelDraft = Omit<z.input<typeof createHotelBody>, "tripId" | "areaId"> & {
  /** The Area it is found in or added to, by name. */
  areaName: string;
};
export type StayDraft = Omit<z.input<typeof stayBody>, "version">;
export type PlanDraft = z.input<typeof planBody>;
/** A Stop that was removed, to put back as it was: its fields, then its legs, stays and plans. */
export interface StopRestoreDraft extends Pick<z.input<typeof addStopBody>, "cityCode" | "arriveMode">, Pick<StopPatchDraft, "stayCadPerNight" | "arriveCostCad"> {
  nights: number;
  arriveNote?: string | null;
  notes?: string | null;
  legs: LegDraft[];
  stays: (StayDraft & { hotelId: string })[];
  plans: (PlanDraft & { activityId: string })[];
}
export type AreaDraft = Omit<z.input<typeof createAreaBody>, "tripId">;
export type IdeaDraft = Omit<z.input<typeof createActivityBody>, "tripId"> & {
  /** The Found place: fills links, the date and the pin. */
  found?: FoundPlace | null;
  /** Posted as a comment on a new idea. */
  note?: string | null;
};
export type ReceiptDraft = Omit<z.input<typeof expenseBody>, "paidBy" | "split">;

/** The Route as a write left it, and the version it is now at. */
export interface UpdatedRoute {
  view: RouteView;
  version: number;
}

/** A laid-out Route: its new stops, and how its must-dos went. */
export interface LaidOut extends UpdatedRoute {
  /** In the layout's order. */
  stopIds: string[];
  mustDos: {
    /** Added as an idea in its city (tagged must-do) and planned at its stop on `day` (null: no day on the stop). */
    placed: { mustDo: MustDo; activityId: string; stopId: string; day: number | null }[];
    /** Couldn't be added or planned; the stops and the other must-dos are written. */
    failed: { mustDo: MustDo; error: unknown }[];
  };
}

export interface IdeaResult {
  activityId: string;
  title: string;
  cityName: string;
  /** It was already one of the city's ideas (a Same idea); only its gaps were filled. */
  existed: boolean;
  /** An empty link or date of that idea was filled in. */
  filled: boolean;
  /** The pin written from the Found place, if any. */
  pin: Pin;
}

export interface MemberSession {
  member: Member;
  trip(tripId: string): Promise<TripDetail>;
  route(routeId: string): Promise<RouteView>;
  /** The Current route as this Member sees it; null when the trip has no routes. */
  currentRoute(tripId: string): Promise<RouteView | null>;
  /** A GET as this Member (for the assistant's tools). */
  read<T>(path: string): Promise<T>;
  /** Every idea in the Trip's library. */
  ideas(tripId: string): Promise<LibraryActivity[]>;
  /** A leg's booking reference and seat (editors and the owner only). */
  legPrivate(legId: string): Promise<LegPrivate>;
  createRoute(tripId: string, draft: NewRoute): Promise<RouteView>;
  addStop(routeId: string, draft: NewStop, at: At): Promise<UpdatedRoute & { stop: StopView }>;
  /**
   * Lays out a Route that has no stops (a conflict otherwise): the whole stop list, in order, with their nights, then
   * each stop's must-dos added as ideas and planned on their day. One live update for the lot. A conflict part way
   * through the stops leaves the stops written so far and is not retried; a must-do that can't be added or planned is
   * listed in `mustDos.failed` and the rest go on.
   */
  layOut(routeId: string, layout: LayoutDraft, at: At): Promise<LaidOut>;
  setNights(stopId: string, nights: number, at: At): Promise<UpdatedRoute>;
  /** Changes a stop's own fields: nights, how it is reached, notes, its estimates. */
  patchStop(stopId: string, patch: StopPatchDraft, at: At): Promise<UpdatedRoute>;
  /** Takes a stop off its route, with its legs, stays and plans. */
  removeStop(stopId: string, at: At): Promise<UpdatedRoute>;
  /** Puts the route's stops in this order (every stop, once). */
  reorder(routeId: string, stopIds: string[], at: At): Promise<UpdatedRoute>;
  /** Sets several stops' nights in one write, so a trade between stops is one change. */
  setStopNights(routeId: string, nights: NightsDraft, at: At): Promise<UpdatedRoute>;
  /**
   * Puts a removed stop back at `position`: the stop, then its legs, stays, plans and notes. A plan whose idea was
   * deleted since is left out and listed in `missingIdeas`. Any other refusal part way takes the new stop off again,
   * so half a stop is never left behind.
   */
  restoreStop(routeId: string, position: number, stop: StopRestoreDraft, at: At): Promise<UpdatedRoute & { stopId: string; missingIdeas: string[] }>;
  /**
   * existed: the stop (or the trip home) already has a leg with that number on that day; nothing is written. With
   * `evenIfSame` the leg is always added (putting back one that was removed).
   */
  addLeg(target: LegTarget, leg: LegDraft, at: At, options?: { evenIfSame?: boolean }): Promise<UpdatedRoute & { existed: boolean }>;
  /** Changes a leg's fields. A leg already gone is "not_found". */
  patchLeg(target: LegTarget, legId: string, patch: LegPatchDraft, at: At): Promise<UpdatedRoute>;
  /**
   * Finds the hotel (or adds it, in the named Area, found or added), then puts it on the stop. existed: the stop
   * already has it booked, or at that status; nothing is changed.
   */
  setStay(stopId: string, hotel: HotelDraft, stay: StayDraft, at: At): Promise<UpdatedRoute & { existed: boolean }>;
  /** Puts a hotel the Trip already has on a stop at a status (shortlisted, chosen, booked). */
  putStay(stopId: string, hotelId: string, stay: StayDraft, at: At): Promise<UpdatedRoute>;
  /** Plans an idea at a stop. Planning needs no version; given one, the route must still be at it. */
  plan(stopId: string, activityId: string, when: PlanDraft, at?: At): Promise<UpdatedRoute>;
  /** Takes an idea off a stop's plan; the idea stays in the library. */
  unplan(stopId: string, activityId: string): Promise<UpdatedRoute>;
  /** Adds an idea, or fills the gaps of the Same idea already in that city. */
  addIdea(tripId: string, idea: IdeaDraft): Promise<IdeaResult>;
  /** Fills an idea's empty links, date and pin from a Found place (and the link it came from). */
  fillIdea(tripId: string, activityId: string, found: FoundPlace | null, sourceUrl?: string | null): Promise<IdeaResult>;
  addArea(tripId: string, area: AreaDraft): Promise<Area>;
  /** Changes the Trip's own settings (the owner's). */
  patchTrip(tripId: string, patch: TripPatchDraft): Promise<TripDetail["trip"]>;
  /** A receipt paid by this Member, split equally between everyone on the ledger. */
  addSharedExpense(tripId: string, receipt: ReceiptDraft): Promise<{ expenseId: string }>;
  /** Takes a leg off a stop or off the legs home. A leg already gone is "not_found". */
  removeLeg(target: LegTarget, legId: string, at: At): Promise<UpdatedRoute>;
  /** Takes a hotel off a stop, or puts it back at an earlier status (shortlisted, chosen). */
  removeStay(stopId: string, hotelId: string, at: At, restore?: "shortlist" | "chosen" | null): Promise<UpdatedRoute>;
  /** Deletes an idea everywhere: unplanned from every route, its votes and comments gone. */
  removeIdea(activityId: string): Promise<void>;
  removeExpense(expenseId: string): Promise<void>;
}

/**
 * A title as Same idea compares it: accents and other marks dropped, lower case, only letters and digits (any
 * script) kept. "Kinkaku-ji!" and "kinkakuji" read the same; two different Japanese titles don't.
 */
export function normalTitle(title: string | null | undefined): string {
  return (title ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Same idea, within one city: the same link, or the same title once normalised. An empty title matches nothing. */
export function isSameIdea(a: { title: string; url?: string | null }, b: { title: string; url?: string | null }): boolean {
  if (a.url && b.url && a.url.trim() === b.url.trim()) return true;
  const title = normalTitle(a.title);
  return title !== "" && title === normalTitle(b.title);
}

/** Zod's details (from ctx.parse) as one sentence after the route's message. */
function oneSentence(message: string, details: unknown): string {
  const d = details as { formErrors?: unknown; fieldErrors?: unknown } | undefined;
  if (!d || !Array.isArray(d.formErrors) || typeof d.fieldErrors !== "object" || d.fieldErrors === null) return message;
  const parts = [
    ...(d.formErrors as string[]),
    ...Object.entries(d.fieldErrors as Record<string, string[] | undefined>).map(([field, errors]) => `${field}: ${(errors ?? []).join(", ")}`),
  ].map((p) => p.replace(/\.$/, ""));
  return parts.length ? `${message.replace(/\.$/, "")}: ${parts.join("; ")}.` : message;
}

function kindOf(status: number): MemberActionKind {
  if (status === 409) return "conflict";
  if (status === 401 || status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 410) return "gone";
  return "invalid";
}

const enc = encodeURIComponent;

/** A refusal part way through a multi-write action, which mustn't be retried from the start. */
class Midway {
  constructor(readonly error: unknown) {}
}

/** What member actions use of the app. */
export type MemberActionsContext = Pick<AppContext, "auth" | "inject" | "repos" | "places" | "notify" | "live" | "log">;

export function createMemberActions(ctx: MemberActionsContext) {
  const { repos } = ctx;

  async function as(member: Member): Promise<MemberSession> {
    const token = await ctx.auth.issue({ id: member.id, name: member.name, isDemo: member.isDemo || member.id === DEMO_USER_ID }, "10m");

    /** One request to this API as the Member. A refusal becomes a MemberActionError with the route's message. */
    async function send<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object): Promise<T> {
      const res = await ctx.inject({ method, url, ...(payload !== undefined ? { payload } : {}), headers: { authorization: `Bearer ${token}` } });
      let body: { error?: { code?: ErrorCode; message?: string; details?: unknown } } | undefined;
      try {
        body = res.json() as typeof body;
      } catch {
        body = undefined;
      }
      if (res.statusCode < 400) return body as T;
      const error = body?.error ?? {};
      const message = error.message ?? `Request failed (${res.statusCode})`;
      if (res.statusCode >= 500) throw new AppError(res.statusCode, error.code ?? "internal", message, error.details);
      throw new MemberActionError(kindOf(res.statusCode), oneSentence(message, error.details), error.details);
    }

    const read = <T>(path: string) => send<T>("GET", path);
    /** Every change a write publishes goes out once, when the whole action is done. */
    const act = <T>(work: () => Promise<T>) => ctx.live.hold(work);
    const conflict = (current: number) => new MemberActionError("conflict", versionConflict(current).message, { currentVersion: current });
    const stopGone = () => new MemberActionError("gone", "That stop is no longer on the route.");

    async function route(routeId: string): Promise<RouteView> {
      try {
        return await read<RouteView>(`/routes/${enc(routeId)}`);
      } catch (e) {
        if (e instanceof MemberActionError && e.kind === "not_found" && !(await repos.access.routeRole(routeId, member.id))) {
          throw new MemberActionError("gone", "That route was deleted.");
        }
        throw e;
      }
    }

    /** The route a stop is on. */
    async function routeOfStop(stopId: string): Promise<string> {
      const row = await repos.access.stopRole(stopId, member.id);
      if (!row?.routeId) throw stopGone();
      if (!row.role) throw new MemberActionError("not_found", "Stop not found");
      return row.routeId;
    }

    /**
     * A route-structure write at `at`: the route as it is now must be at that version (a conflict otherwise), or with
     * "latest" whatever version it is, tried once more if someone else wrote in between.
     */
    async function onRoute<T>(routeId: string, at: At, write: (view: RouteView, version: number) => Promise<T>): Promise<T> {
      for (let attempt = 0; ; attempt++) {
        const view = await route(routeId);
        const version = at === "latest" ? view.route.version : at.version;
        if (view.route.version !== version) throw conflict(view.route.version);
        try {
          return await write(view, version);
        } catch (e) {
          if (at === "latest" && attempt === 0 && e instanceof MemberActionError && e.kind === "conflict") continue;
          throw e;
        }
      }
    }

    const written = (view: RouteView): UpdatedRoute => ({ view, version: view.route.version });

    /** The route a leg target is on. */
    const routeOfLeg = (target: LegTarget) => (typeof target === "string" ? routeOfStop(target) : Promise.resolve(target.home));

    /** The leg must still be where the caller says it is. */
    function needLeg(view: RouteView, target: LegTarget, legId: string) {
      const legs = typeof target === "string" ? view.stops.find((s) => s.id === target)?.legs : view.homeLegs;
      if (!legs?.some((l) => l.id === legId)) {
        throw new MemberActionError("not_found", typeof target === "string" ? "That leg is no longer on the stop." : "That leg is no longer on the route.");
      }
    }

    const legUrl = (target: LegTarget) => (typeof target === "string" ? `/stops/${enc(target)}/legs` : `/routes/${enc(target.home)}/home-legs`);

    /** Whether a Found place should be pinned on this idea: never over a hand-placed pin, and over a pin only when confident. */
    function wantsPin(activity: LibraryActivity, found: FoundPlace | null | undefined): found is FoundPlace {
      if (!found || !(found.placeStatus || found.mapsUrl)) return false;
      if (activity.placeStatus === "manual") return false;
      const hasPin = activity.lat != null && activity.lon != null;
      return !hasPin || found.placeStatus === "placed";
    }

    /**
     * Pins a Found place. Only ever called right after an editor-guarded write to this activity succeeded in the same
     * action, so the role check has been made; the pin itself is written directly (it comes from the geocoder, not the
     * Member, and the route that places pins by hand marks them as placed by a person).
     */
    async function pin(tripId: string, activity: LibraryActivity, found: FoundPlace | null | undefined): Promise<Pin> {
      if (!wantsPin(activity, found)) return null;
      await ctx.places.pinFound(activity, {
        point: found.lat != null && found.lon != null ? { lat: found.lat, lon: found.lon } : null,
        address: found.address ?? null,
        status: found.placeStatus ?? null,
        mapsUrl: activity.mapsUrl ? null : (found.mapsUrl ?? null),
      });
      ctx.notify(tripId, { kind: "activities" }, member.id);
      return found.placeStatus ?? null;
    }

    /** Fills an idea's gaps: empty links and date from the Found place (and the link it came from), then the pin. */
    async function fill(tripId: string, activity: LibraryActivity, found: FoundPlace | null | undefined, sourceUrl: string | null | undefined): Promise<IdeaResult> {
      const patch: z.input<typeof patchActivityBody> = {};
      if (!activity.url && sourceUrl) patch.url = sourceUrl;
      if (!activity.website && found?.website) patch.website = found.website;
      if (!activity.ticketUrl && found?.ticketUrl) patch.ticketUrl = found.ticketUrl;
      if (!activity.reserveUrl && found?.reserveUrl) patch.reserveUrl = found.reserveUrl;
      if (!activity.when && found?.eventDate) patch.when = { on: found.eventDate };
      const filled = Object.keys(patch).length > 0;
      const result = { activityId: activity.id, title: activity.title, cityName: activity.cityName, existed: true, filled };
      if (!filled && !wantsPin(activity, found)) return { ...result, pin: null };
      // Even with nothing to fill, the pin waits for this editor-guarded write.
      const updated = await send<LibraryActivity>("PATCH", `/activities/${enc(activity.id)}`, patch);
      return { ...result, pin: await pin(tripId, updated, found) };
    }

    /** A layout's stops, in order, onto a Route that has none. */
    async function layStops(routeId: string, layout: LayoutDraft, at: At): Promise<UpdatedRoute & { stopIds: string[] }> {
      try {
        return await onRoute(routeId, at, async (view) => {
          if (view.stops.length) throw new MemberActionError("conflict", "That route already has stops", { currentVersion: view.route.version });
          if (view.trip.startDate !== layout.startDate) {
            throw new MemberActionError("conflict", "The trip's start date changed while its route was being laid out", { currentVersion: view.route.version });
          }
          let next = view;
          const stopIds: string[] = [];
          for (const stop of layout.stops) {
            const body: z.input<typeof addStopBody> = { cityCode: stop.cityCode, nights: stop.nights, arriveMode: stop.arriveMode, version: next.route.version };
            const before = new Set(next.stops.map((s) => s.id));
            try {
              next = await send<RouteView>("POST", `/routes/${enc(routeId)}/stops`, body);
            } catch (e) {
              // The first stop's conflict is retried as any write's is; a later one means someone wrote in between.
              if (stopIds.length) throw new Midway(e);
              throw e;
            }
            stopIds.push(next.stops.find((s) => !before.has(s.id))!.id);
          }
          return { ...written(next), stopIds };
        });
      } catch (e) {
        if (e instanceof Midway) throw e.error;
        throw e;
      }
    }

    const plan: MemberSession["plan"] = async (stopId, activityId, when, at) => {
      const routeId = await routeOfStop(stopId);
      const put = async () => written(await send<RouteView>("PUT", `/stops/${enc(stopId)}/plans/${enc(activityId)}`, when));
      return act(() => (at ? onRoute(routeId, at, put) : put()));
    };

    const patchStop: MemberSession["patchStop"] = async (stopId, patch, at) => {
      const routeId = await routeOfStop(stopId);
      return act(() =>
        onRoute(routeId, at, async (_view, version) => {
          const body: z.input<typeof patchStopBody> = { ...patch, version };
          return written(await send<RouteView>("PATCH", `/stops/${enc(stopId)}`, body));
        }),
      );
    };

    const addIdea: MemberSession["addIdea"] = (tripId, idea) =>
      act(async () => {
        const { found, note, ...fields } = idea;
        const city = await read<LibraryActivity[]>(`/cities/${enc(fields.cityCode)}/activities?tripId=${enc(tripId)}`);
        const same = city.find((a) => isSameIdea(a, fields));
        if (same) return fill(tripId, same, found, fields.url);
        const body: z.input<typeof createActivityBody> = {
          ...fields,
          tripId,
          website: fields.website ?? found?.website ?? null,
          ticketUrl: fields.ticketUrl ?? found?.ticketUrl ?? null,
          reserveUrl: fields.reserveUrl ?? found?.reserveUrl ?? null,
          when: fields.when ?? (found?.eventDate ? { on: found.eventDate } : null),
        };
        const created = await send<LibraryActivity>("POST", "/activities", body);
        const text = note?.trim().slice(0, 280);
        if (text) await send("POST", `/activities/${enc(created.id)}/comments`, { text });
        return { activityId: created.id, title: created.title, cityName: created.cityName, existed: false, filled: false, pin: await pin(tripId, created, found) };
      });

    return {
      member,
      read,
      route,
      trip: (tripId) => read<TripDetail>(`/trips/${enc(tripId)}`),
      ideas: (tripId) => read<LibraryActivity[]>(`/trips/${enc(tripId)}/activities`),
      legPrivate: (legId) => read<LegPrivate>(`/legs/${enc(legId)}/private`),

      async currentRoute(tripId) {
        const id = await repos.trips.currentRouteId(tripId);
        return id ? route(id) : null;
      },

      createRoute(tripId, draft) {
        const body: z.input<typeof createRouteBody> = { name: draft.name, tags: draft.tags };
        return act(() => send<RouteView>("POST", `/trips/${enc(tripId)}/routes`, body));
      },

      addStop(routeId, draft, at) {
        return act(() =>
          onRoute(routeId, at, async (view, version) => {
            let position = draft.position;
            if (draft.after === "start") position = 0;
            else if (draft.after) {
              const index = view.stops.findIndex((s) => s.id === draft.after);
              if (index < 0) throw stopGone();
              position = index + 1;
            }
            const body: z.input<typeof addStopBody> = {
              cityCode: draft.cityCode,
              nights: draft.nights,
              arriveMode: draft.arriveMode,
              ...(position !== undefined ? { position } : {}),
              version,
            };
            const before = new Set(view.stops.map((s) => s.id));
            const next = await send<RouteView>("POST", `/routes/${enc(routeId)}/stops`, body);
            return { ...written(next), stop: next.stops.find((s) => !before.has(s.id))! };
          }),
        );
      },

      layOut(routeId, layout, at) {
        return act(async () => {
          const laid = await layStops(routeId, layout, at);
          // The must-dos, once every stop is in: an idea in their city (the Same idea if it's there), planned on their day.
          const placed: LaidOut["mustDos"]["placed"] = [];
          const failed: LaidOut["mustDos"]["failed"] = [];
          let view = laid.view;
          let arrive = layout.startDate;
          for (const [i, stop] of layout.stops.entries()) {
            const stopId = laid.stopIds[i]!;
            for (const mustDo of stop.mustDos ?? []) {
              const day = mustDoDay(arrive, stop.nights, mustDo.from);
              try {
                const when = mustDo.from === mustDo.to ? { on: mustDo.from } : { from: mustDo.from, to: mustDo.to };
                const idea = await addIdea(view.route.tripId, { cityCode: mustDo.cityCode, title: mustDo.title, tags: ["must-do"], when });
                view = (await plan(stopId, idea.activityId, { day })).view;
                placed.push({ mustDo, activityId: idea.activityId, stopId, day });
              } catch (error) {
                failed.push({ mustDo, error });
              }
            }
            arrive = addDays(arrive, stop.nights);
          }
          return { ...written(view), stopIds: laid.stopIds, mustDos: { placed, failed } };
        });
      },

      setNights: (stopId, nights, at) => patchStop(stopId, { nights }, at),
      patchStop,

      async removeStop(stopId, at) {
        const routeId = await routeOfStop(stopId);
        return act(() => onRoute(routeId, at, async (_view, version) => written(await send<RouteView>("DELETE", `/stops/${enc(stopId)}?version=${version}`))));
      },

      reorder(routeId, stopIds, at) {
        return act(() =>
          onRoute(routeId, at, async (_view, version) => {
            const body: z.input<typeof reorderBody> = { stopIds, version };
            return written(await send<RouteView>("PUT", `/routes/${enc(routeId)}/order`, body));
          }),
        );
      },

      setStopNights(routeId, nights, at) {
        return act(() =>
          onRoute(routeId, at, async (_view, version) => {
            const body: z.input<typeof setNightsBody> = { nights, version };
            return written(await send<RouteView>("PUT", `/routes/${enc(routeId)}/nights`, body));
          }),
        );
      },

      restoreStop(routeId, position, stop, at) {
        return act(async () => {
          const added = await onRoute(routeId, at, async (view, version) => {
            const body: z.input<typeof addStopBody> = { cityCode: stop.cityCode, nights: stop.nights, position, arriveMode: stop.arriveMode, version };
            const before = new Set(view.stops.map((s) => s.id));
            const next = await send<RouteView>("POST", `/routes/${enc(routeId)}/stops`, body);
            const stopId = next.stops.find((s) => !before.has(s.id))?.id;
            if (!stopId) throw new MemberActionError("conflict", "The route changed while the stop was put back.", { currentVersion: next.route.version });
            return { view: next, stopId };
          });
          const { stopId } = added;
          let current = added.view;
          const missingIdeas: string[] = [];
          try {
            for (const leg of stop.legs) {
              const body: z.input<typeof createLegBody> = { ...leg, version: current.route.version };
              current = await send<RouteView>("POST", legUrl(stopId), body);
            }
            // Shortlisted first: choosing or booking one sends the others back to the shortlist.
            const stays = [...stop.stays].sort((a, b) => Number((a.status ?? "shortlist") !== "shortlist") - Number((b.status ?? "shortlist") !== "shortlist"));
            for (const { hotelId, ...stay } of stays) {
              const body: z.input<typeof stayBody> = { ...stay, version: current.route.version };
              current = await send<RouteView>("PUT", `/stops/${enc(stopId)}/stays/${enc(hotelId)}`, body);
            }
            for (const { activityId, ...when } of stop.plans) {
              try {
                current = await send<RouteView>("PUT", `/stops/${enc(stopId)}/plans/${enc(activityId)}`, when);
              } catch (e) {
                // An idea deleted since can't be planned again; the rest still goes back.
                if (e instanceof MemberActionError && e.kind === "not_found") missingIdeas.push(activityId);
                else throw e;
              }
            }
            const body: z.input<typeof patchStopBody> = {
              arriveMode: stop.arriveMode,
              ...(stop.arriveNote ? { arriveNote: stop.arriveNote } : {}),
              ...(stop.notes ? { notes: stop.notes } : {}),
              stayCadPerNight: stop.stayCadPerNight,
              arriveCostCad: stop.arriveCostCad,
              version: current.route.version,
            };
            current = await send<RouteView>("PATCH", `/stops/${enc(stopId)}`, body);
          } catch (e) {
            // Never leave half a stop behind.
            try {
              const fresh = await route(routeId);
              await send("DELETE", `/stops/${enc(stopId)}?version=${fresh.route.version}`);
            } catch (cleanup) {
              ctx.log.warn({ err: cleanup }, "member action: couldn't remove a half restored stop");
            }
            throw e;
          }
          return { ...written(current), stopId, missingIdeas };
        });
      },

      async addLeg(target, leg, at, options) {
        const routeId = await routeOfLeg(target);
        return act(() =>
          onRoute(routeId, at, async (view, version) => {
            const legs = typeof target === "string" ? view.stops.find((s) => s.id === target)?.legs : view.homeLegs;
            if (!legs) throw stopGone();
            const day = (leg.departAt ?? "").slice(0, 10);
            const same = leg.number && !options?.evenIfSame ? legs.find((l) => l.number === leg.number && (!day || (l.departAt ?? "").startsWith(day))) : undefined;
            if (same) return { ...written(view), existed: true };
            const body: z.input<typeof createLegBody> = { ...leg, version };
            return { ...written(await send<RouteView>("POST", legUrl(target), body)), existed: false };
          }),
        );
      },

      async patchLeg(target, legId, patch, at) {
        const routeId = await routeOfLeg(target);
        return act(() =>
          onRoute(routeId, at, async (view, version) => {
            needLeg(view, target, legId);
            const body: z.input<typeof patchLegBody> = { ...patch, version };
            return written(await send<RouteView>("PATCH", `/legs/${enc(legId)}`, body));
          }),
        );
      },

      async setStay(stopId, hotel, stay, at) {
        const routeId = await routeOfStop(stopId);
        return act(async () => {
          const now = await route(routeId);
          // A pinned version is checked before the hotel is added, so a conflict writes nothing.
          if (at !== "latest" && now.route.version !== at.version) throw conflict(now.route.version);
          const stop = now.stops.find((s) => s.id === stopId);
          if (!stop) throw stopGone();
          const tripId = now.route.tripId;
          const city = stop.city.code;
          const { areaName, ...fields } = hotel;
          const hotels = await read<Hotel[]>(`/trips/${enc(tripId)}/hotels?city=${enc(city)}`);
          let hotelId = hotels.find((h) => normalTitle(h.name) !== "" && normalTitle(h.name) === normalTitle(hotel.name))?.id;
          if (!hotelId) {
            const areas = await read<Area[]>(`/cities/${enc(city)}/areas?tripId=${enc(tripId)}`);
            let areaId = areas.find((a) => normalTitle(a.name) !== "" && normalTitle(a.name) === normalTitle(areaName))?.id;
            if (!areaId) {
              const area: z.input<typeof createAreaBody> = { tripId, cityCode: city, name: areaName };
              areaId = (await send<Area>("POST", "/areas", area)).id;
            }
            const body: z.input<typeof createHotelBody> = { ...fields, tripId, areaId };
            hotelId = (await send<Hotel>("POST", "/hotels", body)).id;
          }
          const id = hotelId;
          const status = stay.status ?? "shortlist";
          return onRoute(routeId, at, async (view, version) => {
            const existing = view.stops.find((s) => s.id === stopId)?.stays.find((s) => s.hotel.id === id);
            if (existing && (existing.status === "booked" || existing.status === status)) return { ...written(view), existed: true };
            const body: z.input<typeof stayBody> = { ...stay, version };
            return { ...written(await send<RouteView>("PUT", `/stops/${enc(stopId)}/stays/${enc(id)}`, body)), existed: false };
          });
        });
      },

      async putStay(stopId, hotelId, stay, at) {
        const routeId = await routeOfStop(stopId);
        return act(() =>
          onRoute(routeId, at, async (_view, version) => {
            const body: z.input<typeof stayBody> = { ...stay, version };
            return written(await send<RouteView>("PUT", `/stops/${enc(stopId)}/stays/${enc(hotelId)}`, body));
          }),
        );
      },

      plan,

      unplan(stopId, activityId) {
        return act(async () => written(await send<RouteView>("DELETE", `/stops/${enc(stopId)}/plans/${enc(activityId)}`)));
      },

      addIdea,

      fillIdea(tripId, activityId, found, sourceUrl) {
        return act(async () => {
          const activity = await repos.activities.get(tripId, member.id, activityId);
          if (!activity) throw new MemberActionError("not_found", "Activity not found");
          return fill(tripId, activity, found, sourceUrl);
        });
      },

      addArea(tripId, area) {
        const body: z.input<typeof createAreaBody> = { ...area, tripId };
        return act(() => send<Area>("POST", "/areas", body));
      },

      patchTrip(tripId, patch) {
        return act(() => send<TripDetail["trip"]>("PATCH", `/trips/${enc(tripId)}`, patch));
      },

      addSharedExpense(tripId, receipt) {
        return act(async () => {
          const ledger = await read<LedgerView>(`/trips/${enc(tripId)}/expenses`);
          if (!ledger.people.some((p) => p.id === member.id)) throw new MemberActionError("invalid", "Only someone on the trip's ledger can add an expense.");
          const body: z.input<typeof expenseBody> = { ...receipt, paidBy: member.id, split: { mode: "equal", people: ledger.people.map((p) => p.id) } };
          const created = await send<{ id: string }>("POST", `/trips/${enc(tripId)}/expenses`, body);
          return { expenseId: created.id };
        });
      },

      async removeLeg(target, legId, at) {
        const routeId = await routeOfLeg(target);
        return act(() =>
          onRoute(routeId, at, async (view, version) => {
            needLeg(view, target, legId);
            return written(await send<RouteView>("DELETE", `/legs/${enc(legId)}?version=${version}`));
          }),
        );
      },

      async removeStay(stopId, hotelId, at, restore) {
        const routeId = await routeOfStop(stopId);
        return act(() =>
          onRoute(routeId, at, async (view, version) => {
            if (!view.stops.find((s) => s.id === stopId)?.stays.some((s) => s.hotel.id === hotelId)) {
              throw new MemberActionError("not_found", "That hotel is no longer on the stop.");
            }
            if (restore) {
              const body: z.input<typeof stayBody> = { status: restore, version };
              return written(await send<RouteView>("PUT", `/stops/${enc(stopId)}/stays/${enc(hotelId)}`, body));
            }
            return written(await send<RouteView>("DELETE", `/stops/${enc(stopId)}/stays/${enc(hotelId)}?version=${version}`));
          }),
        );
      },

      removeIdea(activityId) {
        return act(async () => {
          await send("DELETE", `/activities/${enc(activityId)}`);
        });
      },

      removeExpense(expenseId) {
        return act(async () => {
          await send("DELETE", `/expenses/${enc(expenseId)}`);
        });
      },
    };
  }

  return { as };
}

export type MemberActions = ReturnType<typeof createMemberActions>;
