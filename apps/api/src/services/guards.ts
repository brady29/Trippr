import { hasRole, type Role } from "@trippr/contracts";
import { forbidden, notFound } from "../errors";
import type { Repositories } from "../repositories";

/** Whoever is asking: only their id matters here. */
type Caller = { id: string };

type Found = { tripId: string; routeId?: string; role: Role | null } | null;

function check<T extends NonNullable<Found>>(row: T | null, minimum: Role, what: string): T & { role: Role } {
  // Non-members get a 404 so ids cannot be probed for existence.
  if (!row || !row.role) throw notFound(what);
  if (!hasRole(row.role, minimum)) throw forbidden(`This needs the ${minimum} role on the trip`);
  return row as T & { role: Role };
}

/**
 * Every request is mapped to the trip that owns the resource, and the
 * caller's MEMBER_OF role on that trip is checked against the endpoint's
 * minimum role.
 */
export function createGuards(repos: Repositories) {
  return {
    async trip(user: Caller, tripId: string, minimum: Role) {
      return check(await repos.access.tripRole(tripId, user.id), minimum, "Trip");
    },
    async route(user: Caller, routeId: string, minimum: Role) {
      return check(await repos.access.routeRole(routeId, user.id), minimum, "Route") as {
        tripId: string;
        routeId: string;
        role: Role;
      };
    },
    async stop(user: Caller, stopId: string, minimum: Role) {
      return check(await repos.access.stopRole(stopId, user.id), minimum, "Stop") as {
        tripId: string;
        routeId: string;
        role: Role;
      };
    },
    async activity(user: Caller, activityId: string, minimum: Role) {
      return check(await repos.access.activityRole(activityId, user.id), minimum, "Activity");
    },
    async leg(user: Caller, legId: string, minimum: Role) {
      return check(await repos.explorer.legRole(legId, user.id), minimum, "Leg") as {
        tripId: string;
        routeId: string;
        /** Null for a ticket home, which hangs off the route rather than a stop. */
        stopId: string | null;
        role: Role;
      };
    },
    async area(user: Caller, areaId: string, minimum: Role) {
      return check(await repos.explorer.areaRole(areaId, user.id), minimum, "Area");
    },
    async hotel(user: Caller, hotelId: string, minimum: Role) {
      return check(await repos.explorer.hotelRole(hotelId, user.id), minimum, "Hotel");
    },
  };
}

export type Guards = ReturnType<typeof createGuards>;
