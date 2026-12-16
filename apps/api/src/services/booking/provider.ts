import { createHmac } from "node:crypto";
import type { BookingOffer, BookingProviderId, BookingProviderInfo } from "@gadaboo/contracts";
import type { Config } from "../../config";
import { createDemoProvider } from "./demo";
import { noBookingProvider } from "./none";

/**
 * The seam between Gadaboo and a booking partner (spec feature 3, step 2; docs/booking-partners-spike.md). A provider
 * sells activities and stays in its own hosted or embedded checkout, so Gadaboo never sees a card: it asks for offers,
 * opens a checkout session for the one the person picks, and learns the outcome from the provider's signed webhook.
 *
 * Two ship today: `none` (the default, nothing to book) and `demo` (made-up offers and a local checkout page that
 * takes no payment, for tests and local demos). A real one (LiteAPI for stays, an activities partner) is another
 * implementation of this interface plus its name in BOOKING_PROVIDER.
 */

/** What is being booked, with what the provider needs to find it and price it. */
export type BookingTarget =
  | {
      kind: "activity";
      activityId: string;
      title: string;
      cityCode: string;
      cityName: string;
      countryIso: string | null;
      /** The activity's own price per person in CAD, when the group entered one. */
      costCad: number | null;
    }
  | {
      kind: "stay";
      stopId: string;
      hotelId: string;
      title: string;
      cityCode: string;
      cityName: string;
      countryIso: string | null;
      /** The hotel's price a night in CAD, when the group entered one, and whether that is per room or per person. */
      priceCadPerNight: number | null;
      priceBasis: "room" | "person";
      checkIn: string;
      checkOut: string;
    };

export interface OfferQuery {
  target: BookingTarget;
  /** Group size. */
  people: number;
  /** The day, for an activity; null asks for open-date offers. Stays use the target's dates. */
  date: string | null;
}

export interface CheckoutRequest {
  /** Gadaboo's booking record id: the provider sends it back in the webhook (its "partner reference"). */
  bookingId: string;
  offer: BookingOffer;
  target: BookingTarget;
  /** Where the provider's page sends the person when they finish (the trip in the web app). */
  returnUrl: string;
  /** This API's public address, for a provider whose checkout page Gadaboo serves itself (the demo). */
  apiBaseUrl: string;
}

export interface CheckoutSession {
  /** The provider's id for the checkout session; its webhook names it too. */
  sessionId: string;
  url: string;
  /** False: the provider doesn't allow its checkout in a frame, so the web opens a new tab. */
  embeddable: boolean;
  expiresAt: string;
}

/** A webhook call as it arrived: the exact bytes (signatures are over them) and the headers. */
export interface WebhookInput {
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
  /** Seconds since 1970; tests move it. */
  now?: number;
}

/** What a verified webhook says happened. */
export interface BookingEvent {
  /** The provider's event id, for logs. */
  eventId: string;
  type: "confirmed" | "cancelled" | "failed";
  /** Gadaboo's booking record id, as given at checkout. */
  bookingId: string;
  sessionId: string | null;
  /** The provider's booking reference (confirmed only). */
  reference: string | null;
}

export interface BookingProvider {
  readonly id: BookingProviderId;
  readonly name: string;
  /** False for `none`: the routes answer 404 and the web shows the affiliate links only. */
  readonly enabled: boolean;
  /** Whether its checkout may open in a frame inside Gadaboo. */
  readonly embeddable: boolean;
  /** What it sells for this activity or stay, for these dates and this group. Empty when nothing. */
  offers(query: OfferQuery): Promise<BookingOffer[]>;
  /** Open a checkout session for one offer; the person pays on the page at its url. */
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession>;
  /**
   * The signature check hook: checks the webhook's signature against the shared secret and reads the event. Null when
   * the signature is missing, wrong or too old, or the body isn't an event it knows.
   */
  verifyWebhook(input: WebhookInput): BookingEvent | null;
}

/** The provider's public description, or null when there is none. */
export function providerInfo(provider: BookingProvider): BookingProviderInfo | null {
  return provider.enabled ? { id: provider.id, name: provider.name, embeddable: provider.embeddable } : null;
}

/** The webhook secret: BOOKING_WEBHOOK_SECRET, else (demo only) one derived from APP_JWT_SECRET so local runs need no setup. */
export function bookingWebhookSecret(config: Pick<Config, "BOOKING_WEBHOOK_SECRET" | "APP_JWT_SECRET">): string {
  return config.BOOKING_WEBHOOK_SECRET ?? createHmac("sha256", config.APP_JWT_SECRET).update("gadaboo-demo-booking-webhook").digest("base64url");
}

/** The booking provider the configuration asks for. With none (the default), nothing to book. */
export function resolveBookingProvider(config: Pick<Config, "BOOKING_PROVIDER" | "BOOKING_WEBHOOK_SECRET" | "APP_JWT_SECRET">): BookingProvider {
  switch (config.BOOKING_PROVIDER) {
    case "demo":
      return createDemoProvider({ secret: bookingWebhookSecret(config) });
    case "none":
    default:
      return noBookingProvider;
  }
}
