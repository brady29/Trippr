import { hasRole, type BookingRecord, type Role } from "@gadaboo/contracts";
import { dayDate } from "@gadaboo/rules";
import type { AppContext } from "../../app";
import { nowIso } from "../../ids";
import type { StoredBooking } from "../../repositories/booking-records";
import type { BookingEvent, BookingProvider } from "./provider";

/**
 * What happens when the booking provider's webhook says how a checkout ended (spec feature 3, step 2): the booking
 * record settles, a confirmed stay becomes the stop's booked hotel (with the booking's dates), the member who booked
 * hears about it (notice kind booking_confirmed), and everyone looking at the trip sees the change. The live change is
 * from "system", so the booker's own open pages refresh too.
 */

/** A booking record as a member sees it: the reference only for editors and whoever booked it. */
export function bookingRecordView(b: StoredBooking, viewer: { userId: string; role: Role | null; isDemo?: boolean }): BookingRecord {
  const mine = b.userId === viewer.userId;
  const seesReference = mine || (hasRole(viewer.role, "editor") && !viewer.isDemo);
  return {
    id: b.id,
    tripId: b.tripId,
    kind: b.kind,
    activityId: b.activityId,
    stopId: b.stopId,
    hotelId: b.hotelId,
    title: b.title,
    offerTitle: b.offerTitle,
    date: b.date,
    endDate: b.endDate,
    people: b.people,
    amount: b.amount,
    currency: b.currency,
    provider: b.provider,
    status: b.status,
    reference: seesReference ? b.reference : null,
    mine,
    bookedBy: b.userName,
    createdAt: b.createdAt,
    confirmedAt: b.confirmedAt,
  };
}

/** Where a notice about a booking leads: the stop on its route, else the trip. */
export function bookingUrl(b: Pick<StoredBooking, "tripId" | "routeId" | "stopId">): string {
  const trip = `/trips/${encodeURIComponent(b.tripId)}`;
  return b.routeId && b.stopId ? `${trip}/routes/${encodeURIComponent(b.routeId)}#stop-${b.stopId}` : trip;
}

export const money = (amount: number, currency: string) =>
  `${currency === "CAD" ? "$" : `${currency} `}${amount.toLocaleString("en-CA", { maximumFractionDigits: 2 })}`;

/** The notice to the member who booked. */
export function confirmedNotice(b: StoredBooking, reference: string | null, providerName: string) {
  const when = b.date ? (b.endDate ? ` for ${dayDate(b.date)} to ${dayDate(b.endDate)}` : ` for ${dayDate(b.date)}`) : "";
  const ref = reference ? ` Reference ${reference}.` : "";
  return {
    kind: "booking_confirmed" as const,
    tripId: b.tripId,
    title: `Booked: ${b.title}`,
    body: `${b.offerTitle}${when}, ${b.people} ${b.people === 1 ? "person" : "people"}, ${money(b.amount, b.currency)}.${ref} ${providerName} took the payment.`,
    url: bookingUrl(b),
    dedupeKey: `booking_confirmed:${b.id}`,
  };
}

/**
 * The notice to the member who booked when the provider cancels a booking that was confirmed. Same kind as the
 * confirmation ("Bookings" in the notice settings). The plan isn't changed for them, so it says what to look at.
 */
export function cancelledNotice(b: StoredBooking, providerName: string) {
  const when = b.date ? (b.endDate ? ` for ${dayDate(b.date)} to ${dayDate(b.endDate)}` : ` for ${dayDate(b.date)}`) : "";
  const plan = b.kind === "stay" ? " The stop still shows it as booked: pick another hotel or change it by hand." : " Check the plan for that day.";
  return {
    kind: "booking_confirmed" as const,
    tripId: b.tripId,
    title: `Cancelled: ${b.title}`,
    body: `${providerName} cancelled ${b.offerTitle}${when}.${plan}`,
    url: bookingUrl(b),
    dedupeKey: `booking_cancelled:${b.id}`,
  };
}

export type ApplyOutcome = "applied" | "duplicate" | "unknown";

export function createBookingSettler(ctx: Pick<AppContext, "repos" | "notify" | "notices" | "log">, provider: BookingProvider) {
  const { repos } = ctx;

  /**
   * Make a confirmed stay the stop's booked hotel, with the booking's dates. A route write, so it goes in at the
   * route's current version and tries again if someone changed the route at the same moment.
   */
  async function bookStay(b: StoredBooking): Promise<string | null> {
    if (!b.stopId || !b.hotelId) return null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const role = await repos.access.stopRole(b.stopId, b.userId);
      const routeId = (role as { routeId?: string } | null)?.routeId;
      if (!routeId) return null;
      const stored = await repos.routes.load(routeId);
      const stop = stored?.stops.find((s) => s.id === b.stopId);
      if (!stored || !stop) return null;
      const dated = Boolean(b.date && b.endDate && b.date < b.endDate);
      const version = await repos.routes.setStay(b.stopId, b.hotelId, stored.route.version, {
        status: "booked",
        rooms: Math.ceil(b.people / 2),
        arrive: dated ? b.date : null,
        depart: dated ? b.endDate : null,
        freeCancelUntil: b.freeCancelUntil,
      });
      if (version !== null) {
        await repos.routes.demoteOtherStays(b.stopId, b.hotelId);
        return routeId;
      }
    }
    ctx.log.warn({ bookingId: b.id }, "booking: the route kept changing, so the stay wasn't marked booked");
    return null;
  }

  return {
    /** Apply what a verified webhook says. Safe to call twice with the same event. */
    async apply(event: BookingEvent): Promise<ApplyOutcome> {
      const b = await repos.bookingRecords.get(event.bookingId);
      if (!b || b.provider !== provider.id) return "unknown";
      if (event.sessionId && b.sessionId && event.sessionId !== b.sessionId) return "unknown";
      const at = nowIso();

      if (event.type === "confirmed") {
        if (b.status === "confirmed") return "duplicate";
        await repos.bookingRecords.update(b.id, { status: "confirmed", reference: event.reference, confirmedAt: at, updatedAt: at });
        if (b.kind === "stay") {
          const routeId = await bookStay(b);
          if (routeId) ctx.notify(b.tripId, { kind: "route", routeId }, "system");
        }
        ctx.notify(b.tripId, { kind: "activities" }, "system");
        const sent = await ctx.notices.send(b.userId, confirmedNotice(b, event.reference, provider.name));
        if (sent.status === "failed") ctx.log.warn({ bookingId: b.id }, "booking: the confirmation notice didn't go out");
        return "applied";
      }

      // Cancelled or failed. A confirmed booking only changes on a cancellation; a stay marked booked stays as it is,
      // for the group to change, and the member who booked gets a notice saying so.
      if (b.status === event.type) return "duplicate";
      if (b.status === "confirmed" && event.type !== "cancelled") return "duplicate";
      await repos.bookingRecords.update(b.id, { status: event.type, updatedAt: at });
      ctx.notify(b.tripId, { kind: "activities" }, "system");
      // A booking the member was told is confirmed was cancelled: tell them, since the plan still shows it booked.
      if (b.status === "confirmed") {
        const sent = await ctx.notices.send(b.userId, cancelledNotice(b, provider.name));
        if (sent.status === "failed") ctx.log.warn({ bookingId: b.id }, "booking: the cancellation notice didn't go out");
      }
      return "applied";
    },
  };
}
