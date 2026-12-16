import { deriveRoute, type Leg, type Role, type RouteDraft, type RouteSummary, type RouteView, type StopStay } from "@gadaboo/contracts";
import { perPersonNightly } from "@gadaboo/rules";
import type { StoredRoute } from "../repositories";
import type { StoredLeg, StoredStay } from "../repositories/routes";

/** The shared view of a leg: never the booking reference or seat. */
export function publicLeg(l: StoredLeg): Leg {
  const { bookingRef: _ref, seat: _seat, ...rest } = l;
  return rest;
}

export function stopStay(s: StoredStay): StopStay {
  return {
    status: s.status,
    rooms: s.rooms,
    hotel: s.hotel,
    perPersonCadPerNight: perPersonNightly(s.hotel.priceCadPerNight, s.hotel.priceBasis, s.hotel.sleeps),
    ...(s.status === "booked" ? { arrive: s.arrive, depart: s.depart, freeCancelUntil: s.freeCancelUntil } : {}),
  };
}

/**
 * Cypher returns the graph shape; this strips what members never see (booking references, seats, unbooked
 * stays' dates) and the shared derivation adds dates, every check, the budget and the estimate.
 */
export function buildRouteView(stored: StoredRoute, role: Role): RouteView {
  const draft: RouteDraft = {
    route: { ...stored.route, tripId: stored.trip.id },
    trip: stored.trip,
    role,
    stops: stored.stops.map((s) => ({
      id: s.id,
      nights: s.nights,
      arriveMode: s.arriveMode,
      arriveNote: s.arriveNote,
      notes: s.notes,
      stayCadPerNight: s.stayCadPerNight,
      arriveCostCad: s.arriveCostCad,
      city: { ...s.city, countryIso: s.country.iso, countryName: s.country.name },
      country: s.country,
      planned: s.planned,
      legs: s.legs.map(publicLeg),
      stays: s.stays.map(stopStay),
    })),
    homeLegs: stored.homeLegs.map(publicLeg),
  };
  return deriveRoute(draft).view;
}

export function summarize(view: RouteView): RouteSummary {
  const { tripId: _tripId, ...route } = view.route;
  return {
    ...route,
    stopCount: view.stops.length,
    totalNights: view.checks.totalNights,
    returnDate: view.checks.returnDate,
    checksLevel: view.checks.level,
    cities: view.stops.map((s) => s.city.name),
    perPersonCad: view.budget.perPerson.total,
    estimatePerPersonCad: view.estimate.perPerson.total,
  };
}
