import type { AssistantChange, FoundPlace, HubRef, Leg, LegMode, LegStatus, RouteView, StayStatus, StopView } from "@gadaboo/contracts";
import type { ArriveMode } from "@gadaboo/rules";
import { joinNote } from "../assistant/proposals";

/**
 * Change sets, the pure part. A change the agent makes runs as a list of
 * operations, each one a normal API request (or a few, for putting a stop
 * back). Before each runs, the route as it stands says what undoes it; the
 * undo list is those inverses in reverse order. Nothing here writes.
 */

/** A ticket as the API takes it back: everything POST /stops/:id/legs accepts. */
export interface LegFields {
  mode: LegMode;
  from: HubRef;
  to: HubRef;
  operator: string | null;
  number: string | null;
  departAt: string | null;
  arriveAt: string | null;
  durationMin: number | null;
  priceCad: number | null;
  status: LegStatus;
  freeCancelUntil: string | null;
  bookingRef?: string | null;
  seat?: string | null;
}

export interface StaySnapshot {
  hotelId: string;
  status: StayStatus;
  rooms: number | null;
  arrive: string | null;
  depart: string | null;
  freeCancelUntil: string | null;
}

export interface PlanSnapshot {
  activityId: string;
  day: number | null;
  startTime: string | null;
  durationMin: number | null;
}

/** Everything needed to put a deleted stop back as it was. */
export interface StopSnapshot {
  cityCode: string;
  cityName: string;
  nights: number;
  arriveMode: ArriveMode;
  arriveNote: string | null;
  notes: string | null;
  stayCadPerNight: number | null;
  arriveCostCad: number | null;
  plans: PlanSnapshot[];
  stays: StaySnapshot[];
  legs: LegFields[];
}

export interface StopFields {
  nights?: number;
  arriveMode?: ArriveMode;
  arriveNote?: string;
  notes?: string;
  stayCadPerNight?: number | null;
  arriveCostCad?: number | null;
}

export interface LegPatchFields {
  operator?: string | null;
  number?: string | null;
  departAt?: string | null;
  arriveAt?: string | null;
  priceCad?: number | null;
}

export interface PlanWhen {
  day?: number | null;
  startTime?: string | null;
  durationMin?: number | null;
}

/** One operation, stored as JSON on the change set. Route writes get the route's version when they run. */
export type Op =
  | { op: "patch_stop"; stopId: string; fields: StopFields }
  | { op: "add_stop"; routeId: string; cityCode: string; nights: number; position: number }
  | { op: "delete_stop"; stopId: string }
  | { op: "restore_stop"; routeId: string; position: number; stop: StopSnapshot }
  | { op: "order"; routeId: string; stopIds: string[] }
  | { op: "nights"; routeId: string; nights: { stopId: string; nights: number }[] }
  | { op: "plan"; stopId: string; activityId: string; when: PlanWhen }
  | { op: "unplan"; stopId: string; activityId: string }
  /** stopId null: a ticket home. */
  | { op: "add_leg"; routeId: string; stopId: string | null; leg: LegFields; seq?: number }
  | { op: "patch_leg"; legId: string; fields: LegPatchFields }
  | { op: "delete_leg"; legId: string }
  | { op: "set_stay"; stopId: string; hotelId: string; stay: Omit<StaySnapshot, "hotelId"> }
  | { op: "delete_stay"; stopId: string; hotelId: string }
  | { op: "create_activity"; tripId: string; cityCode: string; title: string; tags: string[]; url: string | null; note: string | null; place?: FoundPlace | null }
  /** Undoes a new idea, but only while no one has voted on, commented on or planned it since. */
  | { op: "remove_activity"; tripId: string; activityId: string; title: string; comments: number };

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export interface HttpCall {
  method: HttpMethod;
  url: string;
  body?: object;
}

const enc = encodeURIComponent;

/** A change that no longer fits the route as it is now. */
export class StaleChange extends Error {}

const stopOf = (view: RouteView | null, stopId: string): StopView => {
  const stop = view?.stops.find((s) => s.id === stopId);
  if (!stop) throw new StaleChange(`Stop ${stopId} is no longer on the route.`);
  return stop;
};

/** The operations for one change, worked out from the route as it is when it runs. */
export function opsFor(change: AssistantChange, view: RouteView | null, tripId: string): Op[] {
  const routeId = () => {
    if (!view) throw new StaleChange("That route is gone.");
    return view.route.id;
  };
  switch (change.kind) {
    case "add_activity":
      return [
        { op: "create_activity", tripId, cityCode: change.cityCode, title: change.title, tags: change.tags, url: change.url, note: change.note, place: change.place ?? null },
      ];
    case "plan_activity":
      return [
        {
          op: "plan",
          stopId: change.stopId,
          activityId: change.activityId,
          when: {
            ...(change.day !== undefined ? { day: change.day } : {}),
            ...(change.startTime !== undefined ? { startTime: change.startTime } : {}),
            ...(change.durationMin !== undefined ? { durationMin: change.durationMin } : {}),
          },
        },
      ];
    case "schedule_activity":
      return [
        {
          op: "plan",
          stopId: change.stopId,
          activityId: change.activityId,
          when: {
            day: change.day,
            ...(change.startTime !== undefined ? { startTime: change.startTime } : {}),
            ...(change.durationMin !== undefined ? { durationMin: change.durationMin } : {}),
          },
        },
      ];
    case "unplan_activity":
      return [{ op: "unplan", stopId: change.stopId, activityId: change.activityId }];
    case "set_nights":
      return [{ op: "patch_stop", stopId: change.stopId, fields: { nights: change.nights } }];
    case "add_stop": {
      const id = routeId();
      const at = change.afterStopId ? view!.stops.findIndex((s) => s.id === change.afterStopId) : -1;
      if (change.afterStopId && at < 0) throw new StaleChange(`Stop ${change.afterStopId} is no longer on the route.`);
      return [{ op: "add_stop", routeId: id, cityCode: change.cityCode, nights: change.nights, position: change.afterStopId ? at + 1 : view!.stops.length }];
    }
    case "add_leg":
      return [
        {
          op: "add_leg",
          routeId: routeId(),
          stopId: change.stopId,
          leg: {
            mode: change.mode,
            from: change.from,
            to: change.to,
            operator: change.operator,
            number: change.number,
            departAt: change.departAt,
            arriveAt: change.arriveAt,
            durationMin: null,
            priceCad: null,
            status: "idea",
            freeCancelUntil: null,
          },
        },
      ];
    case "remove_stop":
      stopOf(view, change.stopId);
      return [{ op: "delete_stop", stopId: change.stopId }];
    case "reorder_stops": {
      const id = routeId();
      const now = new Set(view!.stops.map((s) => s.id));
      if (now.size !== change.stopIds.length || !change.stopIds.every((s) => now.has(s))) throw new StaleChange("The route's stops changed.");
      return [{ op: "order", routeId: id, stopIds: change.stopIds }];
    }
    case "move_nights": {
      const from = stopOf(view, change.fromStopId);
      const to = stopOf(view, change.toStopId);
      if (from.nights < change.nights) throw new StaleChange(`${from.city.name} has fewer nights now.`);
      return [
        {
          op: "nights",
          routeId: routeId(),
          nights: [
            { stopId: from.id, nights: from.nights - change.nights },
            { stopId: to.id, nights: to.nights + change.nights },
          ],
        },
      ];
    }
    case "set_arrive_mode":
      return [{ op: "patch_stop", stopId: change.stopId, fields: { arriveMode: change.arriveMode, ...(change.arriveNote !== undefined ? { arriveNote: change.arriveNote } : {}) } }];
    case "add_note": {
      const stop = stopOf(view, change.stopId);
      return [{ op: "patch_stop", stopId: stop.id, fields: { notes: joinNote(stop.notes, change.note) } }];
    }
    case "patch_leg":
      return [{ op: "patch_leg", legId: change.legId, fields: change.patch }];
    case "remove_leg":
      return [{ op: "delete_leg", legId: change.legId }];
    case "choose_stay": {
      const stop = stopOf(view, change.stopId);
      const rooms = stop.stays.find((st) => st.hotel.id === change.hotelId)?.rooms ?? null;
      return [{ op: "set_stay", stopId: stop.id, hotelId: change.hotelId, stay: { status: "chosen", rooms, arrive: null, depart: null, freeCancelUntil: null } }];
    }
  }
}

const withVersion = (body: object, version: number) => ({ ...body, version });

/** The API request for a simple operation; null for those that take a few requests (see the service). */
export function httpFor(op: Op, version: number): HttpCall | null {
  switch (op.op) {
    case "patch_stop":
      return { method: "PATCH", url: `/stops/${enc(op.stopId)}`, body: withVersion(op.fields, version) };
    case "add_stop":
      return { method: "POST", url: `/routes/${enc(op.routeId)}/stops`, body: { cityCode: op.cityCode, nights: op.nights, position: op.position, version } };
    case "delete_stop":
      return { method: "DELETE", url: `/stops/${enc(op.stopId)}?version=${version}` };
    case "order":
      return { method: "PUT", url: `/routes/${enc(op.routeId)}/order`, body: { stopIds: op.stopIds, version } };
    case "nights":
      return { method: "PUT", url: `/routes/${enc(op.routeId)}/nights`, body: { nights: op.nights, version } };
    case "plan":
      return { method: "PUT", url: `/stops/${enc(op.stopId)}/plans/${enc(op.activityId)}`, body: op.when };
    case "unplan":
      return { method: "DELETE", url: `/stops/${enc(op.stopId)}/plans/${enc(op.activityId)}` };
    case "add_leg": {
      const { bookingRef, seat, ...leg } = op.leg;
      const body = withVersion({ ...leg, ...(bookingRef ? { bookingRef } : {}), ...(seat ? { seat } : {}), ...(op.seq !== undefined && op.stopId ? { seq: op.seq } : {}) }, version);
      return op.stopId
        ? { method: "POST", url: `/stops/${enc(op.stopId)}/legs`, body }
        : { method: "POST", url: `/routes/${enc(op.routeId)}/home-legs`, body };
    }
    case "patch_leg":
      return { method: "PATCH", url: `/legs/${enc(op.legId)}`, body: withVersion(op.fields, version) };
    case "delete_leg":
      return { method: "DELETE", url: `/legs/${enc(op.legId)}?version=${version}` };
    case "set_stay": {
      const booked = op.stay.status === "booked";
      return {
        method: "PUT",
        url: `/stops/${enc(op.stopId)}/stays/${enc(op.hotelId)}`,
        body: withVersion(
          {
            status: op.stay.status,
            rooms: op.stay.rooms,
            ...(booked ? { arrive: op.stay.arrive, depart: op.stay.depart, freeCancelUntil: op.stay.freeCancelUntil } : {}),
          },
          version,
        ),
      };
    }
    case "delete_stay":
      return { method: "DELETE", url: `/stops/${enc(op.stopId)}/stays/${enc(op.hotelId)}?version=${version}` };
    case "restore_stop":
    case "create_activity":
    case "remove_activity":
      return null;
  }
}

// --- inverses --------------------------------------------------------------------

export function legFields(leg: Leg, privately?: { bookingRef?: string | null; seat?: string | null }): LegFields {
  return {
    mode: leg.mode,
    from: { kind: leg.from.kind, id: leg.from.id },
    to: { kind: leg.to.kind, id: leg.to.id },
    operator: leg.operator ?? null,
    number: leg.number ?? null,
    departAt: leg.departAt ?? null,
    arriveAt: leg.arriveAt ?? null,
    durationMin: leg.durationMin ?? null,
    priceCad: leg.priceCad ?? null,
    status: leg.status,
    freeCancelUntil: leg.freeCancelUntil ?? null,
    ...(privately?.bookingRef ? { bookingRef: privately.bookingRef } : {}),
    ...(privately?.seat ? { seat: privately.seat } : {}),
  };
}

const staySnapshot = (st: StopView["stays"][number]): StaySnapshot => ({
  hotelId: st.hotel.id,
  status: st.status,
  rooms: st.rooms ?? null,
  arrive: st.arrive ?? null,
  depart: st.depart ?? null,
  freeCancelUntil: st.freeCancelUntil ?? null,
});

export function snapshotStop(stop: StopView, privates: Map<string, { bookingRef?: string | null; seat?: string | null }> = new Map()): StopSnapshot {
  return {
    cityCode: stop.city.code,
    cityName: stop.city.name,
    nights: stop.nights,
    arriveMode: stop.arriveMode,
    arriveNote: stop.arriveNote ?? null,
    notes: stop.notes ?? null,
    stayCadPerNight: stop.stayCadPerNight ?? null,
    arriveCostCad: stop.arriveCostCad ?? null,
    plans: stop.planned.map((a) => ({ activityId: a.id, day: a.day ?? null, startTime: a.startTime ?? null, durationMin: a.durationMin ?? null })),
    stays: stop.stays.map(staySnapshot),
    legs: [...stop.legs].sort((a, b) => a.seq - b.seq).map((l) => legFields(l, privates.get(l.id))),
  };
}

function findLeg(view: RouteView | null, legId: string): { leg: Leg; stopId: string | null } | null {
  for (const s of view?.stops ?? []) {
    const leg = s.legs.find((l) => l.id === legId);
    if (leg) return { leg, stopId: s.id };
  }
  const home = view?.homeLegs?.find((l) => l.id === legId);
  return home ? { leg: home, stopId: null } : null;
}

/** Legs about to be deleted whose booking reference and seat (editors only, not in the route view) should be kept. */
export function legsLosingPrivate(op: Op, view: RouteView | null): string[] {
  const kept = (l: Leg) => l.status !== "idea";
  if (op.op === "delete_stop") return (view?.stops.find((s) => s.id === op.stopId)?.legs ?? []).filter(kept).map((l) => l.id);
  if (op.op === "delete_leg") {
    const found = findLeg(view, op.legId);
    return found && kept(found.leg) ? [found.leg.id] : [];
  }
  return [];
}

export interface InverseExtra {
  /** The activity a create_activity made. */
  createdActivityId?: string;
  /** Booking references and seats of legs the operation deletes. */
  privates?: Map<string, { bookingRef?: string | null; seat?: string | null }>;
}

const newStopId = (before: RouteView | null, after: RouteView | null) => {
  const was = new Set((before?.stops ?? []).map((s) => s.id));
  return after?.stops.find((s) => !was.has(s.id))?.id ?? null;
};

const newLegId = (before: RouteView | null, after: RouteView | null, stopId: string | null) => {
  const legsOf = (v: RouteView | null) => (stopId ? (v?.stops.find((s) => s.id === stopId)?.legs ?? []) : (v?.homeLegs ?? []));
  const was = new Set(legsOf(before).map((l) => l.id));
  return legsOf(after).find((l) => !was.has(l.id))?.id ?? null;
};

/**
 * What undoes one operation: worked out from the route just before it ran
 * (`before`) and, for things it created, just after (`after`).
 */
export function inverseOf(op: Op, before: RouteView | null, after: RouteView | null, extra: InverseExtra = {}): Op[] {
  switch (op.op) {
    case "patch_stop": {
      const stop = before?.stops.find((s) => s.id === op.stopId);
      if (!stop) return [];
      const fields: StopFields = {};
      // Text can't be put back to "none" through the API, only to empty.
      if (op.fields.nights !== undefined) fields.nights = stop.nights;
      if (op.fields.arriveMode !== undefined) fields.arriveMode = stop.arriveMode;
      if (op.fields.arriveNote !== undefined) fields.arriveNote = stop.arriveNote ?? "";
      if (op.fields.notes !== undefined) fields.notes = stop.notes ?? "";
      if (op.fields.stayCadPerNight !== undefined) fields.stayCadPerNight = stop.stayCadPerNight ?? null;
      if (op.fields.arriveCostCad !== undefined) fields.arriveCostCad = stop.arriveCostCad ?? null;
      return [{ op: "patch_stop", stopId: stop.id, fields }];
    }
    case "add_stop":
    case "restore_stop": {
      const id = newStopId(before, after);
      return id ? [{ op: "delete_stop", stopId: id }] : [];
    }
    case "delete_stop": {
      const i = before?.stops.findIndex((s) => s.id === op.stopId) ?? -1;
      if (!before || i < 0) return [];
      return [{ op: "restore_stop", routeId: before.route.id, position: i, stop: snapshotStop(before.stops[i]!, extra.privates) }];
    }
    case "order":
      return before ? [{ op: "order", routeId: op.routeId, stopIds: before.stops.map((s) => s.id) }] : [];
    case "nights": {
      const nights = op.nights.flatMap((n) => {
        const stop = before?.stops.find((s) => s.id === n.stopId);
        return stop ? [{ stopId: stop.id, nights: stop.nights }] : [];
      });
      return nights.length ? [{ op: "nights", routeId: op.routeId, nights }] : [];
    }
    case "plan": {
      const was = before?.stops.find((s) => s.id === op.stopId)?.planned.find((a) => a.id === op.activityId);
      if (!was) return [{ op: "unplan", stopId: op.stopId, activityId: op.activityId }];
      return [{ op: "plan", stopId: op.stopId, activityId: op.activityId, when: { day: was.day ?? null, startTime: was.startTime ?? null, durationMin: was.durationMin ?? null } }];
    }
    case "unplan": {
      const was = before?.stops.find((s) => s.id === op.stopId)?.planned.find((a) => a.id === op.activityId);
      return was ? [{ op: "plan", stopId: op.stopId, activityId: op.activityId, when: { day: was.day ?? null, startTime: was.startTime ?? null, durationMin: was.durationMin ?? null } }] : [];
    }
    case "add_leg": {
      const id = newLegId(before, after, op.stopId);
      return id ? [{ op: "delete_leg", legId: id }] : [];
    }
    case "patch_leg": {
      const found = findLeg(before, op.legId);
      if (!found) return [];
      const fields: LegPatchFields = {};
      for (const key of Object.keys(op.fields) as (keyof LegPatchFields)[]) {
        (fields as Record<string, unknown>)[key] = found.leg[key] ?? null;
      }
      return [{ op: "patch_leg", legId: op.legId, fields }];
    }
    case "delete_leg": {
      const found = findLeg(before, op.legId);
      if (!found || !before) return [];
      return [{ op: "add_leg", routeId: before.route.id, stopId: found.stopId, leg: legFields(found.leg, extra.privates?.get(found.leg.id)), seq: found.leg.seq }];
    }
    case "set_stay":
    case "delete_stay": {
      const stop = before?.stops.find((s) => s.id === op.stopId);
      if (!stop) return [];
      const was = stop.stays.find((st) => st.hotel.id === op.hotelId);
      const own: Op = was
        ? { op: "set_stay", stopId: stop.id, hotelId: op.hotelId, stay: (({ hotelId: _h, ...rest }) => rest)(staySnapshot(was)) }
        : { op: "delete_stay", stopId: stop.id, hotelId: op.hotelId };
      if (op.op === "delete_stay") return was ? [own] : [];
      // Choosing or booking one hotel sends the stop's other chosen or booked hotel back to the shortlist.
      const demoted = op.stay.status === "shortlist" ? [] : stop.stays.filter((st) => st.hotel.id !== op.hotelId && (st.status === "chosen" || st.status === "booked"));
      return [own, ...demoted.map((st): Op => ({ op: "set_stay", stopId: stop.id, hotelId: st.hotel.id, stay: (({ hotelId: _h, ...rest }) => rest)(staySnapshot(st)) }))];
    }
    case "create_activity":
      return extra.createdActivityId
        ? [{ op: "remove_activity", tripId: op.tripId, activityId: extra.createdActivityId, title: op.title, comments: op.note ? 1 : 0 }]
        : [];
    case "remove_activity":
      return [];
  }
}

/**
 * Booked tickets and hotels the operations would delete or send back to the
 * shortlist, by name. An undo never does that: it stops and says so.
 */
export function bookedLosses(ops: Op[], view: RouteView): string[] {
  const names: string[] = [];
  const legName = (l: Leg) => [l.operator, l.number].filter(Boolean).join(" ") || `${l.from.name} → ${l.to.name}`;
  for (const op of ops) {
    if (op.op === "delete_stop") {
      const stop = view.stops.find((s) => s.id === op.stopId);
      for (const l of stop?.legs ?? []) if (l.status === "booked") names.push(legName(l));
      for (const st of stop?.stays ?? []) if (st.status === "booked") names.push(st.hotel.name);
    } else if (op.op === "delete_leg") {
      const found = findLeg(view, op.legId);
      if (found?.leg.status === "booked") names.push(legName(found.leg));
    } else if (op.op === "delete_stay" || op.op === "set_stay") {
      const stop = view.stops.find((s) => s.id === op.stopId);
      const target = stop?.stays.find((st) => st.hotel.id === op.hotelId);
      if (target?.status === "booked" && (op.op === "delete_stay" || op.stay.status !== "booked")) names.push(target.hotel.name);
      if (op.op === "set_stay" && op.stay.status !== "shortlist") {
        for (const st of stop?.stays ?? []) if (st.hotel.id !== op.hotelId && st.status === "booked") names.push(st.hotel.name);
      }
    }
  }
  return [...new Set(names)];
}
