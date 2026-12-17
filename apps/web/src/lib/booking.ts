"use client";

import type { BookingOffersResult, BookingProviderInfo, BookingRecord, CheckoutBody, CheckoutMessage, CheckoutResult, TripBookingRecords } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";

/**
 * Booking inside Gadaboo (spec feature 3, step 2): the provider's offers for an activity or a stop's hotel, a checkout
 * in the provider's own page, and the trip's booking records. With no provider (/auth/config's `booking` is null),
 * none of this shows and the booking links stay as they are.
 */

/** What is being booked, from the drawer it is booked in. */
export type BookTarget =
  | { kind: "activity"; tripId: string; activityId: string; stopId: string; title: string; date: string | null }
  | { kind: "stay"; tripId: string; stopId: string; hotelId: string; title: string };

export const bookingKeys = {
  records: (tripId: string) => ["booking-records", tripId] as const,
  offers: (target: BookTarget, people: number) =>
    target.kind === "activity"
      ? (["booking-offers", "activity", target.activityId, target.date ?? "", people] as const)
      : (["booking-offers", "stay", target.stopId, target.hotelId, people] as const),
};

/** The booking provider, or null when there is none (or the config hasn't loaded). */
export function useBookingProvider(): BookingProviderInfo | null {
  return useAuth().config?.booking ?? null;
}

/** The address of a target's offers. */
export function offersPath(target: BookTarget, people: number): string {
  if (target.kind === "stay") return `/stops/${encodeURIComponent(target.stopId)}/stays/${encodeURIComponent(target.hotelId)}/offers?people=${people}`;
  const date = target.date ? `&date=${target.date}` : "";
  return `/activities/${encodeURIComponent(target.activityId)}/offers?people=${people}${date}`;
}

/** The checkout request for one offer. */
export function checkoutRequest(target: BookTarget, offerId: string, people: number): CheckoutBody {
  return target.kind === "activity"
    ? { kind: "activity", activityId: target.activityId, stopId: target.stopId, offerId, people, ...(target.date ? { date: target.date } : {}) }
    : { kind: "stay", stopId: target.stopId, hotelId: target.hotelId, offerId, people };
}

export function useBookingOffers(target: BookTarget, people: number, enabled: boolean) {
  const ready = useAuth().status === "signedIn";
  const provider = useBookingProvider();
  return useQuery({
    queryKey: bookingKeys.offers(target, people),
    queryFn: () => api<BookingOffersResult>(offersPath(target, people)),
    enabled: ready && enabled && provider !== null,
    staleTime: 10 * 60_000,
    retry: false,
  });
}

/** The trip's bookings through the provider. Polled while one of mine is still being paid for. */
export function useBookingRecords(tripId: string) {
  const ready = useAuth().status === "signedIn";
  const provider = useBookingProvider();
  return useQuery({
    queryKey: bookingKeys.records(tripId),
    queryFn: () => api<TripBookingRecords>(`/trips/${encodeURIComponent(tripId)}/booking-records`),
    enabled: ready && provider !== null,
    staleTime: 60_000,
    refetchInterval: (q) => (q.state.data?.records.some((r) => r.mine && r.status === "pending") ? 4_000 : false),
  });
}

export function useCheckout(tripId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CheckoutBody) => api<CheckoutResult>("/bookings/checkout", { method: "POST", body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: bookingKeys.records(tripId) }),
  });
}

/** The confirmed booking for an activity, or for a hotel on a stop; the newest when there are several. */
export function bookedRecord(
  records: readonly BookingRecord[] | undefined,
  target: { activityId: string } | { stopId: string; hotelId: string },
): BookingRecord | null {
  if (!records) return null;
  const match = (r: BookingRecord) => ("activityId" in target ? r.activityId === target.activityId : r.stopId === target.stopId && r.hotelId === target.hotelId);
  return records.find((r) => r.status === "confirmed" && match(r)) ?? null;
}

/** "Booked · DEMO-7K2Q9X", or just "Booked" for someone who can't see the reference. */
export function bookedLabel(record: Pick<BookingRecord, "reference">): string {
  return record.reference ? `Booked · ${record.reference}` : "Booked";
}

/** A message from the provider's checkout page (it posts one when the person confirms or cancels), else null. */
export function readCheckoutMessage(data: unknown): CheckoutMessage | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Partial<CheckoutMessage>;
  if (m.source !== "gadaboo-checkout" || (m.status !== "confirmed" && m.status !== "cancelled") || typeof m.bookingId !== "string") return null;
  return { source: m.source, status: m.status, bookingId: m.bookingId };
}

/** Money as the provider gave it: "$80" in CAD, "JPY 12,000" otherwise. */
export function offerPrice(amount: number, currency: string): string {
  const n = amount.toLocaleString("en-CA", { maximumFractionDigits: 2 });
  return currency === "CAD" ? `$${n}` : `${currency} ${n}`;
}
