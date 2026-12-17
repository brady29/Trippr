import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { BookingOffer } from "@gadaboo/contracts";
import { addDays, dayDate, daysBetween } from "@gadaboo/rules";
import type { BookingEvent, BookingProvider, BookingTarget, CheckoutRequest, CheckoutSession, OfferQuery, WebhookInput } from "./provider";

/**
 * The demo booking provider (BOOKING_PROVIDER=demo): plausible made-up offers, and a checkout page this API serves
 * itself (GET /booking-demo/checkout/:sessionId) with a Confirm button and no card fields. Confirming sends a signed
 * webhook to POST /webhooks/booking/demo exactly as a real provider would, so the whole path runs end to end in tests
 * and local demos. Nothing is charged and nothing leaves the machine.
 *
 * Its checkout session id is self-contained (the details, an expiry and a signature), so any API instance can draw
 * the page without storing anything.
 */

export const DEMO_PROVIDER_NAME = "Demo Tours";
/** The header the demo webhook is signed in: "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}`>". */
export const DEMO_SIGNATURE_HEADER = "x-demo-signature";
/** How old a signed webhook may be, in seconds, before it is refused (a replay). */
export const DEMO_WEBHOOK_TOLERANCE_S = 300;
const SESSION_MINUTES = 30;

/** A whole number from a text, the same every time: made-up prices stay put between calls. */
function seeded(text: string, min: number, max: number): number {
  const n = createHash("sha256").update(text).digest().readUInt32BE(0);
  return min + (n % (max - min + 1));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function activityOffers(target: Extract<BookingTarget, { kind: "activity" }>, people: number, date: string | null): BookingOffer[] {
  const each = target.costCad != null && target.costCad > 0 ? Math.round(target.costCad) : seeded(`${target.activityId}:${target.title}`, 18, 95);
  const freeCancelUntil = date ? addDays(date, -1) : null;
  const cancellation = freeCancelUntil ? `Free cancellation until ${dayDate(freeCancelUntil)}` : "Free cancellation up to 24 hours before";
  const at = date ?? "open";
  const offer = (variant: string, title: string, detail: string, amount: number): BookingOffer => ({
    id: `demo:act:${variant}:${at}:${people}`,
    title,
    detail,
    date,
    endDate: null,
    people,
    amount,
    currency: "CAD",
    amountCad: amount,
    cancellation,
    freeCancelUntil,
  });
  const offers = [
    offer("ticket", "Entry ticket", `${date ? "For the day you picked" : "Open date: use it any day"}. Show it on your phone.`, each * people),
    offer("guided", "Guided visit", "About 3 hours with a local guide, in a small group.", Math.round(each * 1.9 + 25) * people),
  ];
  if (people >= 4) offers.push(offer("private", "Private tour for your group", `Just your ${people}, with a guide and hotel pick-up.`, Math.round(each * people * 1.4 + 120)));
  return offers;
}

function stayOffers(target: Extract<BookingTarget, { kind: "stay" }>, people: number): BookingOffer[] {
  const nights = daysBetween(target.checkIn, target.checkOut);
  if (nights <= 0) return [];
  const rooms = Math.ceil(people / 2);
  const roomNight =
    target.priceCadPerNight != null && target.priceCadPerNight > 0
      ? Math.round(target.priceBasis === "person" ? target.priceCadPerNight * 2 : target.priceCadPerNight)
      : seeded(`${target.hotelId}:${target.title}`, 70, 220);
  const total = roomNight * nights * rooms;
  const freeCancelUntil = addDays(target.checkIn, -3);
  const detail = `${plural(rooms, "double room")}, ${plural(nights, "night")}. Breakfast not included.`;
  const base = { date: target.checkIn, endDate: target.checkOut, people, currency: "CAD" };
  const flexible = Math.round(total);
  const saver = Math.round(total * 0.88);
  return [
    {
      ...base,
      id: `demo:stay:flex:${target.checkIn}:${target.checkOut}:${people}`,
      title: "Double room, free cancellation",
      detail,
      amount: flexible,
      amountCad: flexible,
      cancellation: `Free cancellation until ${dayDate(freeCancelUntil)}`,
      freeCancelUntil,
    },
    {
      ...base,
      id: `demo:stay:saver:${target.checkIn}:${target.checkOut}:${people}`,
      title: "Double room, pay less",
      detail,
      amount: saver,
      amountCad: saver,
      cancellation: "No refunds",
      freeCancelUntil: null,
    },
  ];
}

/** What a demo checkout session carries: enough to draw the page and send the webhook. */
export interface DemoSession {
  bookingId: string;
  /** The activity or hotel. */
  what: string;
  offerTitle: string;
  amount: number;
  currency: string;
  returnUrl: string;
  /** Unix seconds. */
  expiresAt: number;
}

const sign = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest();

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A signed, self-contained checkout session id. */
export function demoSessionId(secret: string, session: DemoSession): string {
  const body = Buffer.from(
    JSON.stringify({ b: session.bookingId, w: session.what, o: session.offerTitle, a: session.amount, c: session.currency, r: session.returnUrl, e: session.expiresAt, n: randomBytes(4).toString("hex") }),
  ).toString("base64url");
  return `${body}.${sign(secret, `session.${body}`).subarray(0, 18).toString("base64url")}`;
}

/** The session behind an id, or null when it was tampered with or has expired. */
export function readDemoSession(secret: string, sessionId: string, now = Math.floor(Date.now() / 1000)): DemoSession | null {
  const [body, mac, extra] = sessionId.split(".");
  if (!body || !mac || extra !== undefined) return null;
  // Compared as text: base64url decoding ignores stray trailing characters, so the bytes alone would let "id" + "x" through.
  if (!safeEqual(Buffer.from(mac), Buffer.from(sign(secret, `session.${body}`).subarray(0, 18).toString("base64url")))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof p.b !== "string" || typeof p.e !== "number" || p.e < now) return null;
    return {
      bookingId: p.b,
      what: String(p.w ?? ""),
      offerTitle: String(p.o ?? ""),
      amount: Number(p.a ?? 0),
      currency: String(p.c ?? "CAD"),
      returnUrl: String(p.r ?? ""),
      expiresAt: p.e,
    };
  } catch {
    return null;
  }
}

/** The demo webhook's body for an outcome, as the demo checkout page sends it. */
export function demoWebhookBody(event: { type: BookingEvent["type"]; bookingId: string; sessionId: string | null; reference: string | null }): string {
  return JSON.stringify({
    id: `evt_${randomBytes(9).toString("base64url")}`,
    type: `booking.${event.type}`,
    data: { partnerReference: event.bookingId, sessionId: event.sessionId, reference: event.reference },
  });
}

/** The signature header for a webhook body. */
export function signDemoWebhook(secret: string, rawBody: string | Buffer, now = Math.floor(Date.now() / 1000)): string {
  const mac = createHmac("sha256", secret).update(`${now}.`).update(rawBody).digest("hex");
  return `t=${now},v1=${mac}`;
}

/** A made-up booking reference, like a provider's: "DEMO-7K2Q9X". */
export const demoReference = () => `DEMO-${randomBytes(4).toString("hex").toUpperCase().slice(0, 6)}`;

const EVENT_TYPES: Record<string, BookingEvent["type"]> = { "booking.confirmed": "confirmed", "booking.cancelled": "cancelled", "booking.failed": "failed" };

export function createDemoProvider({ secret }: { secret: string }): BookingProvider {
  return {
    id: "demo",
    name: DEMO_PROVIDER_NAME,
    enabled: true,
    embeddable: true,

    async offers({ target, people, date }: OfferQuery): Promise<BookingOffer[]> {
      return target.kind === "activity" ? activityOffers(target, people, date) : stayOffers(target, people);
    },

    async createCheckout({ bookingId, offer, target, returnUrl, apiBaseUrl }: CheckoutRequest): Promise<CheckoutSession> {
      const expiresAt = Math.floor(Date.now() / 1000) + SESSION_MINUTES * 60;
      const sessionId = demoSessionId(secret, { bookingId, what: target.title, offerTitle: offer.title, amount: offer.amount, currency: offer.currency, returnUrl, expiresAt });
      return {
        sessionId,
        url: `${apiBaseUrl.replace(/\/+$/, "")}/booking-demo/checkout/${sessionId}`,
        embeddable: true,
        expiresAt: new Date(expiresAt * 1000).toISOString(),
      };
    },

    verifyWebhook({ headers, rawBody, now = Math.floor(Date.now() / 1000) }: WebhookInput): BookingEvent | null {
      const header = headers[DEMO_SIGNATURE_HEADER];
      const value = Array.isArray(header) ? header[0] : header;
      if (!value) return null;
      const parts = new Map(value.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
      const t = Number(parts.get("t"));
      const given = parts.get("v1");
      if (!Number.isInteger(t) || !given || !/^[0-9a-f]{64}$/.test(given)) return null;
      if (Math.abs(now - t) > DEMO_WEBHOOK_TOLERANCE_S) return null;
      const expected = createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest();
      if (!safeEqual(Buffer.from(given, "hex"), expected)) return null;
      try {
        const body = JSON.parse(rawBody.toString("utf8")) as { id?: unknown; type?: unknown; data?: Record<string, unknown> };
        const type = typeof body.type === "string" ? EVENT_TYPES[body.type] : undefined;
        const bookingId = body.data?.partnerReference;
        if (!type || typeof bookingId !== "string" || !bookingId) return null;
        const sessionId = body.data?.sessionId;
        const reference = body.data?.reference;
        return {
          eventId: typeof body.id === "string" ? body.id : "",
          type,
          bookingId,
          sessionId: typeof sessionId === "string" ? sessionId : null,
          reference: typeof reference === "string" && reference ? reference.slice(0, 80) : null,
        };
      } catch {
        return null;
      }
    },
  };
}
