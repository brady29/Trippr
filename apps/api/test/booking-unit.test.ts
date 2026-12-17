import { notificationSettings } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import {
  createDemoProvider,
  DEMO_SIGNATURE_HEADER,
  demoSessionId,
  demoWebhookBody,
  readDemoSession,
  signDemoWebhook,
} from "../src/services/booking/demo";
import { demoCheckoutPage, demoDonePage } from "../src/services/booking/demo-page";
import { noBookingProvider } from "../src/services/booking/none";
import { bookingWebhookSecret, providerInfo, resolveBookingProvider, type BookingTarget } from "../src/services/booking/provider";
import { bookingRecordView, bookingUrl, cancelledNotice, confirmedNotice } from "../src/services/booking/service";
import type { StoredBooking } from "../src/repositories/booking-records";
import { publicRules } from "../src/services/rate-limit";

const SECRET = "demo-webhook-secret-for-tests";
const demo = createDemoProvider({ secret: SECRET });
const JWT = "test-secret-test-secret-test-secret-123";

const activity: BookingTarget = {
  kind: "activity",
  activityId: "act-1",
  title: "Terracotta Army",
  cityCode: "SIA",
  cityName: "Xi'an",
  countryIso: "CN",
  costCad: 40,
};
const stay: BookingTarget = {
  kind: "stay",
  stopId: "stop-1",
  hotelId: "hotel-1",
  title: "Bell Tower Hotel",
  cityCode: "SIA",
  cityName: "Xi'an",
  countryIso: "CN",
  priceCadPerNight: 100,
  priceBasis: "room",
  checkIn: "2027-04-10",
  checkOut: "2027-04-13",
};

const webhook = (body: string, now = Math.floor(Date.now() / 1000), header = signDemoWebhook(SECRET, body, now)) => ({
  headers: { [DEMO_SIGNATURE_HEADER]: header },
  rawBody: Buffer.from(body),
  now,
});

describe("choosing the booking provider", () => {
  it("is none by default, and none offers nothing and refuses every webhook", async () => {
    const config = loadConfig({ APP_JWT_SECRET: JWT });
    expect(config.BOOKING_PROVIDER).toBe("none");
    const provider = resolveBookingProvider(config);
    expect(provider).toBe(noBookingProvider);
    expect(provider.enabled).toBe(false);
    expect(providerInfo(provider)).toBeNull();
    expect(await provider.offers({ target: activity, people: 2, date: null })).toEqual([]);
    await expect(provider.createCheckout({} as never)).rejects.toThrow(/No booking provider/);
    expect(provider.verifyWebhook(webhook(demoWebhookBody({ type: "confirmed", bookingId: "bk_1", sessionId: "s", reference: "R" })))).toBeNull();
  });

  it("gives the demo provider when asked, embeddable, and refuses it in production", () => {
    const config = loadConfig({ APP_JWT_SECRET: JWT, BOOKING_PROVIDER: "demo" });
    const provider = resolveBookingProvider(config);
    expect(providerInfo(provider)).toEqual({ id: "demo", name: "Demo Tours", embeddable: true });
    expect(() => loadConfig({ APP_JWT_SECRET: JWT, BOOKING_PROVIDER: "demo", NODE_ENV: "production" })).toThrow(/BOOKING_PROVIDER=demo/);
    expect(() => loadConfig({ APP_JWT_SECRET: JWT, BOOKING_PROVIDER: "viator" })).toThrow(/BOOKING_PROVIDER/);
  });

  it("uses BOOKING_WEBHOOK_SECRET, else one derived from APP_JWT_SECRET", () => {
    expect(bookingWebhookSecret({ APP_JWT_SECRET: JWT, BOOKING_WEBHOOK_SECRET: SECRET })).toBe(SECRET);
    const derived = bookingWebhookSecret({ APP_JWT_SECRET: JWT, BOOKING_WEBHOOK_SECRET: undefined });
    expect(derived).not.toContain(JWT);
    expect(derived).toBe(bookingWebhookSecret({ APP_JWT_SECRET: JWT, BOOKING_WEBHOOK_SECRET: undefined }));
  });
});

describe("demo offers", () => {
  it("prices an activity for the group and the day, with free cancellation the day before", async () => {
    const offers = await demo.offers({ target: activity, people: 2, date: "2027-04-11" });
    expect(offers.map((o) => o.title)).toEqual(["Entry ticket", "Guided visit"]);
    expect(offers[0]).toMatchObject({ date: "2027-04-11", people: 2, amount: 80, currency: "CAD", amountCad: 80, freeCancelUntil: "2027-04-10" });
    expect(offers[0]!.cancellation).toMatch(/^Free cancellation until /);
    expect(offers[1]!.amount).toBeGreaterThan(offers[0]!.amount);
    // The same question gives the same ids and prices, so checkout can find the offer again.
    expect(await demo.offers({ target: activity, people: 2, date: "2027-04-11" })).toEqual(offers);
  });

  it("offers open-date tickets without a day, and a private tour for four or more", async () => {
    const open = await demo.offers({ target: { ...activity, costCad: null }, people: 4, date: null });
    expect(open.map((o) => o.title)).toEqual(["Entry ticket", "Guided visit", "Private tour for your group"]);
    expect(open.every((o) => o.date === null && o.freeCancelUntil === null && o.amount > 0)).toBe(true);
    expect(new Set(open.map((o) => o.id)).size).toBe(3);
  });

  it("prices a stay for its nights and rooms, with a cheaper non-refundable rate", async () => {
    const offers = await demo.offers({ target: stay, people: 3, date: null });
    expect(offers).toHaveLength(2);
    // $100 a room, 3 nights, 2 rooms for 3 people.
    expect(offers[0]).toMatchObject({ date: "2027-04-10", endDate: "2027-04-13", amount: 600, freeCancelUntil: "2027-04-07" });
    expect(offers[0]!.detail).toContain("2 double rooms, 3 nights");
    expect(offers[1]).toMatchObject({ amount: 528, cancellation: "No refunds", freeCancelUntil: null });
    expect(await demo.offers({ target: { ...stay, checkOut: stay.checkIn }, people: 2, date: null })).toEqual([]);
  });
});

describe("demo checkout", () => {
  it("opens a session on the API's own checkout page that carries what is being bought", async () => {
    const [offer] = await demo.offers({ target: activity, people: 2, date: "2027-04-11" });
    const session = await demo.createCheckout({ bookingId: "bk_1", offer: offer!, target: activity, returnUrl: "https://web.test/trips/t", apiBaseUrl: "https://api.test/" });
    expect(session.embeddable).toBe(true);
    expect(session.url).toBe(`https://api.test/booking-demo/checkout/${session.sessionId}`);
    expect(Date.parse(session.expiresAt)).toBeGreaterThan(Date.now());
    const read = await readDemoSession(SECRET, session.sessionId);
    expect(read).toMatchObject({ bookingId: "bk_1", what: "Terracotta Army", offerTitle: "Entry ticket", amount: 80, currency: "CAD", returnUrl: "https://web.test/trips/t" });
  });

  it("refuses a changed, wrongly signed or expired session", () => {
    const id = demoSessionId(SECRET, { bookingId: "bk_1", what: "x", offerTitle: "y", amount: 1, currency: "CAD", returnUrl: "", expiresAt: 2_000_000_000 });
    expect(readDemoSession(SECRET, id, 1_900_000_000)).not.toBeNull();
    expect(readDemoSession(SECRET, id, 2_000_000_001)).toBeNull();
    expect(readDemoSession("another-secret-entirely", id, 1_900_000_000)).toBeNull();
    const [body, mac] = id.split(".");
    const forged = Buffer.from(Buffer.from(body!, "base64url").toString().replace('"a":1', '"a":0')).toString("base64url");
    expect(readDemoSession(SECRET, `${forged}.${mac}`, 1_900_000_000)).toBeNull();
    expect(readDemoSession(SECRET, "nonsense", 1_900_000_000)).toBeNull();
    // A stray character after the signature isn't the same id.
    expect(readDemoSession(SECRET, `${id}x`, 1_900_000_000)).toBeNull();
  });

  it("draws a page with no card fields, and a done page that tells only Gadaboo's origins", () => {
    const page = demoCheckoutPage({ bookingId: "bk_1", what: "<b>Fort</b>", offerTitle: "Ticket", amount: 80, currency: "CAD", returnUrl: "", expiresAt: 0 }, "/booking-demo/checkout/s");
    expect(page).toContain("no card and no payment");
    expect(page).toContain("&lt;b&gt;Fort&lt;/b&gt;");
    expect(page).not.toMatch(/card ?number|cvc|cvv|<input/i);
    expect(page).not.toContain("—");
    const done = demoDonePage({ status: "confirmed", bookingId: "bk_1", reference: "DEMO-ABC123", returnUrl: "https://web.test/trips/t" }, ["https://web.test"]);
    expect(done).toContain("DEMO-ABC123");
    expect(done).toContain('"source":"gadaboo-checkout"');
    expect(done).toContain('["https://web.test"]');
  });
});

describe("demo webhook signature check", () => {
  const body = demoWebhookBody({ type: "confirmed", bookingId: "bk_1", sessionId: "sess", reference: "DEMO-1" });

  it("reads a correctly signed event", () => {
    expect(demo.verifyWebhook(webhook(body))).toMatchObject({ type: "confirmed", bookingId: "bk_1", sessionId: "sess", reference: "DEMO-1" });
    const cancelled = demoWebhookBody({ type: "cancelled", bookingId: "bk_1", sessionId: "sess", reference: null });
    expect(demo.verifyWebhook(webhook(cancelled))).toMatchObject({ type: "cancelled", reference: null });
  });

  it("refuses a missing, wrong, other-secret, tampered or stale signature", () => {
    const now = Math.floor(Date.now() / 1000);
    expect(demo.verifyWebhook({ headers: {}, rawBody: Buffer.from(body) })).toBeNull();
    expect(demo.verifyWebhook(webhook(body, now, "t=1,v1=abc"))).toBeNull();
    expect(demo.verifyWebhook(webhook(body, now, signDemoWebhook("some-other-secret-value", body, now)))).toBeNull();
    expect(demo.verifyWebhook({ ...webhook(body, now), rawBody: Buffer.from(body.replace("bk_1", "bk_2")) })).toBeNull();
    expect(demo.verifyWebhook({ ...webhook(body, now - 3600), now })).toBeNull();
  });

  it("refuses a signed body that isn't a booking event", () => {
    expect(demo.verifyWebhook(webhook(JSON.stringify({ type: "booking.refunded", data: { partnerReference: "bk_1" } })))).toBeNull();
    expect(demo.verifyWebhook(webhook(JSON.stringify({ type: "booking.confirmed", data: {} })))).toBeNull();
    expect(demo.verifyWebhook(webhook("not json"))).toBeNull();
  });
});

describe("booking records and notices", () => {
  const stored: StoredBooking = {
    id: "bk_1",
    tripId: "trip-1",
    userId: "u1",
    userName: "Sam",
    provider: "demo",
    kind: "activity",
    activityId: "act-1",
    stopId: "stop-1",
    routeId: "route-1",
    hotelId: null,
    title: "Terracotta Army",
    offerId: "demo:act:ticket:2027-04-11:2",
    offerTitle: "Entry ticket",
    date: "2027-04-11",
    endDate: null,
    people: 2,
    amount: 80,
    currency: "CAD",
    freeCancelUntil: "2027-04-10",
    status: "confirmed",
    sessionId: "s",
    reference: "DEMO-ABC123",
    createdAt: "2027-01-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
    confirmedAt: "2027-01-01T00:01:00Z",
  };

  it("shows the reference to whoever booked and to editors, not to viewers or the demo", () => {
    expect(bookingRecordView(stored, { userId: "u1", role: "viewer" })).toMatchObject({ mine: true, reference: "DEMO-ABC123", bookedBy: "Sam" });
    expect(bookingRecordView(stored, { userId: "u2", role: "editor" }).reference).toBe("DEMO-ABC123");
    expect(bookingRecordView(stored, { userId: "u3", role: "viewer" }).reference).toBeNull();
    expect(bookingRecordView(stored, { userId: "demo", role: "editor", isDemo: true }).reference).toBeNull();
  });

  it("writes a plain confirmation notice that links to the stop", () => {
    const notice = confirmedNotice(stored, "DEMO-ABC123", "Demo Tours");
    expect(notice).toMatchObject({ kind: "booking_confirmed", tripId: "trip-1", title: "Booked: Terracotta Army", dedupeKey: "booking_confirmed:bk_1" });
    expect(notice.body).toContain("Reference DEMO-ABC123");
    expect(notice.body).toContain("Demo Tours took the payment");
    expect(notice.body).not.toContain("—");
    expect(notice.url).toBe("/trips/trip-1/routes/route-1#stop-stop-1");
    expect(bookingUrl({ tripId: "trip-1", routeId: null, stopId: null })).toBe("/trips/trip-1");
  });

  it("tells the member when a confirmed booking is cancelled", () => {
    const notice = cancelledNotice(stored, "Demo Tours");
    expect(notice).toMatchObject({ kind: "booking_confirmed", title: "Cancelled: Terracotta Army", dedupeKey: "booking_cancelled:bk_1" });
    expect(notice.body).toContain("Demo Tours cancelled");
    expect(notice.body).not.toContain("—");
  });

  it("sends a booking confirmation by push and email unless the member changes it", () => {
    expect(notificationSettings({}).booking_confirmed).toEqual(["push", "email"]);
  });

  it("limits the booking webhook with the other webhooks, and the demo checkout page too", () => {
    const rules = publicRules(20);
    expect(rules.find((r) => r.matches("POST", "/webhooks/booking/:provider"))?.name).toBe("webhook");
    expect(rules.find((r) => r.matches("GET", "/booking-demo/checkout/:sessionId"))?.name).toBe("booking-demo");
  });
});
