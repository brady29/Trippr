"use client";

import type { FlightPriceHistory, TripFlightPrices } from "@gadaboo/contracts";
import { nearbyDayText, shortDate } from "@gadaboo/rules";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";

export const flightKeys = {
  /** Every trip's flight lines (a prefix, for refreshing them all). */
  trips: ["flight-prices", "trip"] as const,
  trip: (tripId: string) => ["flight-prices", "trip", tripId] as const,
  leg: (legId: string) => ["flight-prices", "leg", legId] as const,
};

/**
 * The current route's flights with latest price, signal and price-drop notices.
 * `enabled: false` in the answer means the feature is off, so the UI hides it.
 * Prices change once a day, so this refreshes when the tab regains focus, not constantly.
 */
export function useTripFlightPrices(tripId: string | undefined) {
  const ready = useAuth().status === "signedIn";
  return useQuery({
    queryKey: flightKeys.trip(tripId ?? ""),
    queryFn: () => api<TripFlightPrices>(`/trips/${tripId}/flight-prices`),
    enabled: ready && Boolean(tripId),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
}

export function useLegFlightPrices(legId: string, enabled: boolean) {
  const ready = useAuth().status === "signedIn";
  return useQuery({
    queryKey: flightKeys.leg(legId),
    queryFn: () => api<FlightPriceHistory>(`/legs/${legId}/flight-prices`),
    enabled: ready && enabled,
    staleTime: 5 * 60_000,
  });
}

export const cad = (n: number | null | undefined) => (n == null ? "no price" : `$${Math.round(n).toLocaleString("en-CA")}`);

/** The nearby day a fare is for, or null when it is for the planned date (or an older snapshot that does not say). */
export const nearbyFareDay = (priceDate: string | null | undefined, plannedDate: string | null | undefined): string | null =>
  priceDate && plannedDate && priceDate !== plannedDate ? priceDate : null;

/**
 * A sentence to put beside a fare that is for a nearby day, because no fare
 * was found for the planned date: "This fare is for May 13, the day before
 * your planned date. No fare was found for May 14." Empty when the fare is
 * for the planned date. Takes a trip flight item or any fare with those two dates.
 */
export function nearbyFareNote(fare: { priceDate?: string | null; departDate: string | null } | null | undefined): string {
  const day = nearbyFareDay(fare?.priceDate, fare?.departDate);
  return day && fare?.departDate ? `This fare is for ${nearbyDayText(day, fare.departDate)}. No fare was found for ${shortDate(fare.departDate)}.` : "";
}
