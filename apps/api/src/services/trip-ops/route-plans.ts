import type { ArriveMode } from "@trippr/rules";
import { badRequest } from "../../errors";
import { arriveModeFor } from "../../repositories/routes";

/**
 * What a route-structure write has to store, worked out from the route as it is now. Nothing here reads or
 * writes the database: each function takes the stored shape and the request and returns the write (or refuses).
 */

type HasId = { id: string };
type LegSlot = { id: string; seq: number; mode: string };

/** Where a new stop goes: its position (clamped to the end) and every stop's order afterwards. */
export function placeStop(stops: readonly HasId[], newStopId: string, position?: number): { order: number; orders: { id: string; order: number }[] } {
  const order = Math.min(position ?? stops.length, stops.length);
  const ids = stops.map((s) => s.id);
  ids.splice(order, 0, newStopId);
  return { order, orders: ids.map((id, i) => ({ id, order: i })) };
}

/** A trade of nights alongside a new stop may only name stops already on the route. */
export function checkAlsoNights(stops: readonly HasId[], also: readonly { stopId: string }[]): void {
  const known = new Set(stops.map((s) => s.id));
  if (!also.every((n) => known.has(n.stopId))) throw badRequest("alsoNights must name stops already on this route");
}

/** A reorder has to list every stop exactly once. */
export function reorderStops(stops: readonly HasId[], stopIds: readonly string[]): { id: string; order: number }[] {
  const current = new Set(stops.map((s) => s.id));
  const given = new Set(stopIds);
  if (given.size !== stopIds.length || given.size !== current.size || ![...given].every((s) => current.has(s))) {
    throw badRequest("stopIds must list every stop in the route exactly once");
  }
  return stopIds.map((id, order) => ({ id, order }));
}

/** Nights for several stops at once: each stop is on the route and listed once. */
export function checkNights(stops: readonly HasId[], nights: readonly { stopId: string }[]): void {
  const current = new Set(stops.map((s) => s.id));
  const given = new Set(nights.map((n) => n.stopId));
  if (given.size !== nights.length || ![...given].every((s) => current.has(s))) {
    throw badRequest("Each stopId must be a stop in this route, listed once");
  }
}

const maxSeq = (legs: readonly LegSlot[]) => legs.reduce((m, l) => Math.max(m, l.seq), -1);

/**
 * Where a new leg goes among a stop's chained legs. Appended unless a position is given; a leg put in the middle
 * shifts the ones after it. The stop's arrive mode follows its last leg, so it only changes when this one is last.
 */
export function placeLeg(
  stop: { arriveMode: ArriveMode; legs: readonly LegSlot[] },
  leg: { mode: string; seq?: number },
): { seq: number; arriveMode: ArriveMode; shift: { legId: string; seq: number }[] } {
  const last = maxSeq(stop.legs);
  const seq = leg.seq ?? last + 1;
  const isLast = seq > last;
  return {
    seq,
    arriveMode: isLast ? arriveModeFor(leg.mode) : stop.arriveMode,
    shift: isLast ? [] : stop.legs.filter((l) => l.seq >= seq).map((l) => ({ legId: l.id, seq: l.seq + 1 })),
  };
}

/** The next position for a ticket home. */
export const nextHomeSeq = (homeLegs: readonly LegSlot[]) => maxSeq(homeLegs) + 1;

/** The stop's arrive mode after a leg is edited: set when the leg is (or becomes) the last one, otherwise left alone (null). */
export function arriveModeAfterPatch(legs: readonly LegSlot[], legId: string, patch: { seq?: number | null; mode?: string | null }): ArriveMode | null {
  const leg = legs.find((l) => l.id === legId);
  const last = maxSeq(legs);
  const becomesLast = patch.seq != null ? patch.seq >= last : leg?.seq === last;
  const mode = patch.mode ?? leg?.mode;
  return becomesLast && mode ? arriveModeFor(mode) : null;
}

/** The stop's arrive mode once a leg is gone: the mode of the last one left, or null when none is. */
export function arriveModeAfterDelete(legs: readonly LegSlot[], legId: string): ArriveMode | null {
  const last = legs.filter((l) => l.id !== legId).at(-1);
  return last ? arriveModeFor(last.mode) : null;
}

export interface StayWrite {
  status: string;
  rooms: number | null;
  arrive: string | null;
  depart: string | null;
  freeCancelUntil: string | null;
}

/**
 * What to store for a hotel at a stop. A booking remembers the dates it was made for: the ones given, else the
 * ones it already had, else the stop's. Those dates become anchors the route builder works around. Anything short
 * of a booking keeps no dates.
 */
export function stayWrite(
  stopDates: { arrive: string; depart: string },
  booked: { arrive: string | null; depart: string | null; freeCancelUntil: string | null } | undefined,
  body: { status: string; rooms?: number | null; arrive?: string | null; depart?: string | null; freeCancelUntil?: string | null },
): StayWrite {
  const isBooked = body.status === "booked";
  const arrive = body.arrive ?? booked?.arrive ?? stopDates.arrive;
  const depart = body.depart ?? booked?.depart ?? stopDates.depart;
  if (isBooked && arrive >= depart) throw badRequest("Check-out has to be after check-in");
  return {
    status: body.status,
    rooms: body.rooms ?? null,
    arrive: isBooked ? arrive : null,
    depart: isBooked ? depart : null,
    freeCancelUntil: isBooked ? (body.freeCancelUntil !== undefined ? (body.freeCancelUntil ?? null) : (booked?.freeCancelUntil ?? null)) : null,
  };
}
