import type { BookingOffersResult, CheckoutResult, RouteView, TripBookingRecords } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_SIGNATURE_HEADER, demoWebhookBody, signDemoWebhook } from "../src/services/booking/demo";
import type { Mailer } from "../src/services/reminders/mailer";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const MAIN = "route-main";
const SECRET = "booking-webhook-secret-for-tests";

const emails: { to: string; subject: string; text: string }[] = [];
const mailer: Mailer = { send: async (m) => void emails.push(m) };

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let activityId: string;
let bjsStopId: string;

/** POST a webhook body to the demo provider's endpoint, signed (or not) as given. */
const sendWebhook = (body: string, signature: string | null, provider = "demo") =>
  h.app.inject({
    method: "POST",
    url: `/webhooks/booking/${provider}`,
    headers: { "content-type": "application/json", ...(signature ? { [DEMO_SIGNATURE_HEADER]: signature } : {}) },
    payload: body,
  });

beforeAll(async () => {
  h = await startHarness({ env: { BOOKING_PROVIDER: "demo", BOOKING_WEBHOOK_SECRET: SECRET, PUBLIC_API_URL: "https://api.gadaboo.test", WEB_ORIGIN: "https://gadaboo.test" }, mailer });
  const login = await client(h.app).post<{ token: string; user: { id: string } }>("/auth/dev-login", { name: "Bo Booker", email: "bo@example.test" });
  owner = { token: login.body.token, id: login.body.user.id, api: client(h.app, login.body.token) };
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  viewer = await signIn(h.app, "Vi Viewer");
  const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
  await viewer.api.post(`/invites/${invite.body.token}/accept`);

  const created = await owner.api.post<{ id: string }>("/activities", { tripId: TRIP, cityCode: "BJS", title: "Forbidden City by booking", costCad: 40 });
  activityId = created.body.id;
  const view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
  bjsStopId = view.stops.find((s) => s.city.code === "BJS")!.id;
});

afterAll(async () => {
  await h?.close();
});

describe("the booking provider", () => {
  it("is named in /auth/config", async () => {
    const res = await client(h.app).get("/auth/config");
    expect(res.body.booking).toEqual({ id: "demo", name: "Demo Tours", embeddable: true });
  });
});

describe("activity offers and checkout", () => {
  let checkout: CheckoutResult;

  it("lists offers for any member, priced for the group", async () => {
    const res = await viewer.api.get<BookingOffersResult>(`/activities/${activityId}/offers?people=2&date=2027-10-11`);
    expect(res.status).toBe(200);
    expect(res.body.provider.id).toBe("demo");
    expect(res.body.offers[0]).toMatchObject({ title: "Entry ticket", amount: 80, people: 2, date: "2027-10-11" });
    // Without a group size, the trip's travellers.
    const def = await owner.api.get<BookingOffersResult>(`/activities/${activityId}/offers`);
    expect(def.body.offers[0]!.people).toBeGreaterThanOrEqual(1);
    const stranger = await signIn(h.app, "Stranger Booker");
    expect((await stranger.api.get(`/activities/${activityId}/offers`)).status).toBe(404);
    expect((await client(h.app).get(`/activities/${activityId}/offers`)).status).toBe(401);
  });

  it("lets editors only start a checkout, for an offer the provider still has", async () => {
    const offers = (await owner.api.get<BookingOffersResult>(`/activities/${activityId}/offers?people=2&date=2027-10-11`)).body.offers;
    const body = { kind: "activity", activityId, stopId: bjsStopId, offerId: offers[0]!.id, date: "2027-10-11", people: 2 };
    expect((await viewer.api.post("/bookings/checkout", body)).status).toBe(403);
    expect((await owner.api.post("/bookings/checkout", { ...body, offerId: "demo:act:made-up" })).status).toBe(400);
    // The price is the provider's: a different group size is a different offer.
    expect((await owner.api.post("/bookings/checkout", { ...body, people: 3 })).status).toBe(400);

    const res = await owner.api.post<CheckoutResult>("/bookings/checkout", body);
    expect(res.status).toBe(201);
    checkout = res.body;
    expect(checkout.booking).toMatchObject({ kind: "activity", activityId, status: "pending", amount: 80, currency: "CAD", provider: "demo", mine: true, reference: null });
    expect(checkout.checkout.embeddable).toBe(true);
    expect(checkout.checkout.url.startsWith("https://api.gadaboo.test/booking-demo/checkout/")).toBe(true);
  });

  it("keeps a pending booking to whoever started it", async () => {
    expect((await viewer.api.get<TripBookingRecords>(`/trips/${TRIP}/booking-records`)).body.records).toEqual([]);
    const mine = (await owner.api.get<TripBookingRecords>(`/trips/${TRIP}/booking-records`)).body;
    expect(mine.provider?.id).toBe("demo");
    expect(mine.records.map((r) => r.status)).toEqual(["pending"]);
  });

  it("serves the demo checkout page, frameable by the web app only, with no card fields", async () => {
    const path = new URL(checkout.checkout.url).pathname;
    const res = await h.app.inject({ method: "GET", url: path });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.headers["x-frame-options"]).toBeUndefined();
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors https://gadaboo.test");
    expect(res.body).toContain("Forbidden City by booking");
    expect(res.body).not.toMatch(/<input/i);
    expect((await h.app.inject({ method: "GET", url: `${path}x` })).statusCode).toBe(404);
  });

  it("refuses an unsigned, wrongly signed or unknown-provider webhook and changes nothing", async () => {
    const body = demoWebhookBody({ type: "confirmed", bookingId: checkout.booking.id, sessionId: null, reference: "FORGED-1" });
    expect((await sendWebhook(body, null)).statusCode).toBe(403);
    expect((await sendWebhook(body, signDemoWebhook("not-the-real-secret-at-all", body))).statusCode).toBe(403);
    expect((await sendWebhook(body, signDemoWebhook(SECRET, body), "viator")).statusCode).toBe(404);
    const records = (await owner.api.get<TripBookingRecords>(`/trips/${TRIP}/booking-records`)).body.records;
    expect(records[0]).toMatchObject({ status: "pending", reference: null });
    expect(emails).toEqual([]);
  });

  it("marks the activity booked with its reference when the checkout is confirmed, and tells the member", async () => {
    const path = new URL(checkout.checkout.url).pathname;
    const res = await h.app.inject({ method: "POST", url: `${path}/confirm`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Booked");
    const reference = /Reference <strong>([^<]+)</.exec(res.body)?.[1];
    expect(reference).toMatch(/^DEMO-/);

    const records = (await owner.api.get<TripBookingRecords>(`/trips/${TRIP}/booking-records`)).body.records;
    expect(records[0]).toMatchObject({ activityId, status: "confirmed", reference, bookedBy: "Bo Booker" });
    expect(records[0]!.confirmedAt).toBeTruthy();
    // Viewers see that it is booked, not the reference.
    const seen = (await viewer.api.get<TripBookingRecords>(`/trips/${TRIP}/booking-records`)).body.records;
    expect(seen[0]).toMatchObject({ activityId, status: "confirmed", reference: null, mine: false });

    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ to: "bo@example.test", subject: "Booked: Forbidden City by booking" });
    expect(emails[0]!.text).toContain(`Reference ${reference}`);
    expect(emails[0]!.text).toContain(`/trips/${TRIP}/routes/${MAIN}#stop-${bjsStopId}`);
  });

  it("takes the same confirmation twice without a second notice", async () => {
    const body = demoWebhookBody({ type: "confirmed", bookingId: checkout.booking.id, sessionId: null, reference: "DEMO-AGAIN" });
    const res = await sendWebhook(body, signDemoWebhook(SECRET, body));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: true, outcome: "duplicate" });
    expect(emails).toHaveLength(1);
  });

  it("answers 200 for a booking it doesn't know, so the provider stops sending it", async () => {
    const body = demoWebhookBody({ type: "confirmed", bookingId: "bk_nobody", sessionId: null, reference: "X" });
    const res = await sendWebhook(body, signDemoWebhook(SECRET, body));
    expect(res.json()).toEqual({ received: true, outcome: "unknown" });
  });

  it("keeps the demo account read-only", async () => {
    const demo = await client(h.app).post<{ token: string }>("/auth/demo");
    const api = client(h.app, demo.body.token);
    expect((await api.post("/bookings/checkout", { kind: "activity", activityId, offerId: "x", people: 1 })).status).toBe(403);
  });
});

describe("stay offers and checkout", () => {
  it("books a stop's hotel for the stop's dates when the provider confirms", async () => {
    const area = await owner.api.post<{ id: string }>("/areas", { tripId: TRIP, cityCode: "BJS", name: "Wangfujing booking area" });
    const hotel = await owner.api.post<{ id: string }>("/hotels", { tripId: TRIP, areaId: area.body.id, name: "Checkout Hotel Beijing", priceCadPerNight: 100, sleeps: 2 });
    const hotelId = hotel.body.id;

    const offers = await owner.api.get<BookingOffersResult>(`/stops/${bjsStopId}/stays/${hotelId}/offers?people=2`);
    expect(offers.status).toBe(200);
    const stop = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.stops.find((s) => s.id === bjsStopId)!;
    expect(offers.body.offers[0]).toMatchObject({ date: stop.arrive, endDate: stop.depart, people: 2 });
    expect(offers.body.offers[0]!.amount).toBe(100 * stop.nights);

    const res = await owner.api.post<CheckoutResult>("/bookings/checkout", { kind: "stay", stopId: bjsStopId, hotelId, offerId: offers.body.offers[0]!.id, people: 2 });
    expect(res.status).toBe(201);
    expect(res.body.booking).toMatchObject({ kind: "stay", hotelId, stopId: bjsStopId, status: "pending" });

    // The provider's webhook, as it would arrive.
    const sessionId = new URL(res.body.checkout.url).pathname.split("/").pop()!;
    const body = demoWebhookBody({ type: "confirmed", bookingId: res.body.booking.id, sessionId, reference: "DEMO-STAY01" });
    // A webhook naming another checkout session for the same booking is ignored.
    const wrongSession = demoWebhookBody({ type: "confirmed", bookingId: res.body.booking.id, sessionId: "another-session", reference: "DEMO-WRONG" });
    expect((await sendWebhook(wrongSession, signDemoWebhook(SECRET, wrongSession))).json()).toMatchObject({ outcome: "unknown" });
    const ok = await sendWebhook(body, signDemoWebhook(SECRET, body));
    expect(ok.json()).toEqual({ received: true, outcome: "applied" });

    const after = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.stops.find((s) => s.id === bjsStopId)!;
    const booked = after.stays.find((s) => s.hotel.id === hotelId);
    expect(booked).toMatchObject({ status: "booked", arrive: stop.arrive, depart: stop.depart, rooms: 1 });
    const records = (await owner.api.get<TripBookingRecords>(`/trips/${TRIP}/booking-records`)).body.records;
    expect(records.find((r) => r.hotelId === hotelId)).toMatchObject({ status: "confirmed", reference: "DEMO-STAY01" });
    expect(emails.at(-1)!.subject).toBe("Booked: Checkout Hotel Beijing");

    // Later the provider cancels it: the record turns cancelled and the member who booked hears about it.
    const cancel = demoWebhookBody({ type: "cancelled", bookingId: res.body.booking.id, sessionId, reference: null });
    expect((await sendWebhook(cancel, signDemoWebhook(SECRET, cancel))).json()).toEqual({ received: true, outcome: "applied" });
    const cancelled = (await owner.api.get<TripBookingRecords>(`/trips/${TRIP}/booking-records`)).body.records;
    expect(cancelled.find((r) => r.hotelId === hotelId)).toMatchObject({ status: "cancelled" });
    expect(emails.at(-1)!.subject).toBe("Cancelled: Checkout Hotel Beijing");
  });

  it("refuses a hotel from another city", async () => {
    const view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const other = view.stops.find((s) => s.city.code !== "BJS")!;
    const area = await owner.api.post<{ id: string }>("/areas", { tripId: TRIP, cityCode: "BJS", name: "Another booking area" });
    const hotel = await owner.api.post<{ id: string }>("/hotels", { tripId: TRIP, areaId: area.body.id, name: "Wrong City Hotel", sleeps: 2 });
    expect((await owner.api.get(`/stops/${other.id}/stays/${hotel.body.id}/offers`)).status).toBe(400);
  });

  it("marks a cancelled checkout cancelled and books nothing", async () => {
    const area = await owner.api.post<{ id: string }>("/areas", { tripId: TRIP, cityCode: "BJS", name: "Cancel area" });
    const hotel = await owner.api.post<{ id: string }>("/hotels", { tripId: TRIP, areaId: area.body.id, name: "Cancelled Hotel", priceCadPerNight: 90, sleeps: 2 });
    const offers = (await owner.api.get<BookingOffersResult>(`/stops/${bjsStopId}/stays/${hotel.body.id}/offers?people=2`)).body.offers;
    const res = await owner.api.post<CheckoutResult>("/bookings/checkout", { kind: "stay", stopId: bjsStopId, hotelId: hotel.body.id, offerId: offers[1]!.id, people: 2 });
    const path = new URL(res.body.checkout.url).pathname;
    const page = await h.app.inject({ method: "POST", url: `${path}/cancel`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "" });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Not booked");
    const record = (await owner.api.get<TripBookingRecords>(`/trips/${TRIP}/booking-records`)).body.records.find((r) => r.id === res.body.booking.id);
    expect(record?.status).toBe("cancelled");
    const stop = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.stops.find((s) => s.id === bjsStopId)!;
    expect(stop.stays.find((s) => s.hotel.id === hotel.body.id)).toBeUndefined();
  });
});
