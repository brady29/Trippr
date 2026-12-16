import { z } from "zod";
import { isoDate } from "./schemas";

/**
 * Booking inside Gadaboo (spec feature 3, step 2). A booking provider sells an activity or a stay in its own hosted or
 * embedded checkout; Gadaboo never sees a card. Gadaboo keeps a booking record per checkout (pending until the
 * provider's webhook confirms it), and a confirmed one marks the activity or stay booked with its reference.
 *
 * BOOKING_PROVIDER picks the provider: "none" (the default: no Book button, the affiliate links stay) or "demo" (a
 * fake provider for tests and local demos, no real payment).
 */

export const BOOKING_PROVIDERS = ["none", "demo"] as const;
export type BookingProviderId = (typeof BOOKING_PROVIDERS)[number];

/** What the web needs to know about the provider (in /auth/config). Null when there is none. */
export interface BookingProviderInfo {
  id: BookingProviderId;
  /** The provider's name, for "You pay Demo Tours, not Gadaboo". */
  name: string;
  /** True when its checkout can open inside Gadaboo; false means a new tab. */
  embeddable: boolean;
}

/** One thing the provider sells for an activity or a stay, priced for the dates and group asked about. */
export interface BookingOffer {
  /** The provider's id for the offer; checkout asks for it by this id. */
  id: string;
  title: string;
  /** A line under the title: what is included, the room type, how long it lasts. */
  detail: string | null;
  /** The day (an activity) or check-in (a stay); null for an open-date ticket. */
  date: string | null;
  /** Check-out, for a stay. */
  endDate: string | null;
  people: number;
  /** The total for the whole group, in the provider's currency. */
  amount: number;
  currency: string;
  /** The same total in CAD (rounded), for comparing with the trip's budget. */
  amountCad: number;
  /** The cancellation rule in a line: "Free cancellation until 2 Apr" or "No refunds". */
  cancellation: string;
  /** The last day it can be cancelled for free, if it can. */
  freeCancelUntil: string | null;
}

export interface BookingOffersResult {
  provider: BookingProviderInfo;
  offers: BookingOffer[];
}

/** GET /activities/:id/offers. */
export const activityOffersQuery = z.object({
  /** The day to book; left out, the activity's own date, else open-date offers. */
  date: isoDate.optional(),
  /** Group size; left out, the trip's travellers. */
  people: z.coerce.number().int().min(1).max(20).optional(),
  /** The trip whose travellers to count (the activity's own trip when left out). */
  tripId: z.string().min(1).max(64).optional(),
});

/** GET /stops/:id/stays/:hotelId/offers. The dates are the stop's (or its booking's). */
export const stayOffersQuery = z.object({
  people: z.coerce.number().int().min(1).max(20).optional(),
});

/** POST /bookings/checkout: start paying for one offer. */
export const checkoutBody = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("activity"),
    activityId: z.string().min(1).max(64),
    /** The stop it is booked for, so the notice can link back to it. */
    stopId: z.string().min(1).max(64).optional(),
    offerId: z.string().min(1).max(200),
    date: isoDate.optional(),
    people: z.number().int().min(1).max(20),
  }),
  z.object({
    kind: z.literal("stay"),
    stopId: z.string().min(1).max(64),
    hotelId: z.string().min(1).max(64),
    offerId: z.string().min(1).max(200),
    people: z.number().int().min(1).max(20),
  }),
]);
export type CheckoutBody = z.infer<typeof checkoutBody>;

export const BOOKING_RECORD_STATUSES = ["pending", "confirmed", "cancelled", "failed"] as const;
export type BookingRecordStatus = (typeof BOOKING_RECORD_STATUSES)[number];

/** A booking made through the provider: pending while the person pays, then confirmed (or cancelled or failed). */
export interface BookingRecord {
  id: string;
  tripId: string;
  kind: "activity" | "stay";
  activityId: string | null;
  stopId: string | null;
  hotelId: string | null;
  /** The activity's or hotel's name. */
  title: string;
  offerTitle: string;
  date: string | null;
  endDate: string | null;
  people: number;
  amount: number;
  currency: string;
  provider: BookingProviderId;
  status: BookingRecordStatus;
  /** The provider's booking reference: shown to editors and the person who booked, null for everyone else. */
  reference: string | null;
  /** True when the caller made this booking. */
  mine: boolean;
  bookedBy: string;
  createdAt: string;
  confirmedAt: string | null;
}

/** POST /bookings/checkout's answer: the record (pending) and where to pay. */
export interface CheckoutResult {
  booking: BookingRecord;
  checkout: {
    url: string;
    /** False: open it in a new tab, the provider doesn't allow its checkout in a frame. */
    embeddable: boolean;
    expiresAt: string;
  };
}

/** GET /trips/:id/booking-records: the trip's bookings through the provider, newest first. */
export interface TripBookingRecords {
  provider: BookingProviderInfo | null;
  records: BookingRecord[];
}

/** What the checkout page posts to the opening window when it finishes (window.postMessage). */
export interface CheckoutMessage {
  source: "gadaboo-checkout";
  status: "confirmed" | "cancelled";
  bookingId: string;
}
