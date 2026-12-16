import { ticketTotal, type LegTicket } from "./leg";

/**
 * Costs from hotels and legs. A chosen or booked hotel's price beats the
 * stop's rough stay estimate, and Leg tickets beat the entered travel figure.
 * A Live fare on a Leg is not a ticket: it is no money the group has committed.
 */

/** Per person per night: a room price is shared by the people who sleep in it. */
export function perPersonNightly(
  price: number | null | undefined,
  basis: "room" | "person",
  sleeps: number | null | undefined,
): number | null {
  if (price == null) return null;
  if (basis === "person") return price;
  const people = sleeps && sleeps > 0 ? sleeps : 1;
  return Math.round((price / people) * 100) / 100;
}

export interface StopCostSources {
  stayCadPerNight?: number | null;
  arriveCostCad?: number | null;
  stays?: { status: string; perPersonCadPerNight?: number | null }[];
  legs?: LegTicket[];
}

export interface EffectiveStopCosts {
  stayCadPerNight: number | null;
  arriveCostCad: number | null;
  staySource: "hotel" | "estimate" | null;
  travelSource: "legs" | "estimate" | null;
}

export function effectiveStopCosts(stop: StopCostSources): EffectiveStopCosts {
  const chosen = (stop.stays ?? []).find(
    (s) => (s.status === "booked" || s.status === "chosen") && s.perPersonCadPerNight != null,
  );
  const tickets = ticketTotal(stop.legs);
  const stay = chosen ? chosen.perPersonCadPerNight! : (stop.stayCadPerNight ?? null);
  const travel = tickets ? tickets.cad : (stop.arriveCostCad ?? null);
  return {
    stayCadPerNight: stay,
    arriveCostCad: travel,
    staySource: chosen ? "hotel" : stop.stayCadPerNight != null ? "estimate" : null,
    travelSource: tickets ? "legs" : stop.arriveCostCad != null ? "estimate" : null,
  };
}
