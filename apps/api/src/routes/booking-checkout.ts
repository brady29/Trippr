import {
  activityOffersQuery,
  checkoutBody,
  stayOffersQuery,
  type BookingOffer,
  type BookingOffersResult,
  type CheckoutResult,
  type TripBookingRecords,
} from "@gadaboo/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import type { AuthUser } from "../auth";
import { AppError, badRequest, forbidden, notFound } from "../errors";
import { newId, nowIso } from "../ids";
import { demoCheckoutPage, demoDonePage, demoGonePage } from "../services/booking/demo-page";
import { demoReference, demoWebhookBody, DEMO_SIGNATURE_HEADER, readDemoSession, signDemoWebhook } from "../services/booking/demo";
import { bookingWebhookSecret, providerInfo, resolveBookingProvider, type BookingTarget } from "../services/booking/provider";
import { bookingRecordView, bookingUrl, createBookingSettler } from "../services/booking/service";
import { requireAccount } from "../services/guests/access";
import { buildRouteView } from "../services/route-view";
import { parseWebOrigins } from "../origins";

const idParams = z.object({ id: z.string().min(1) });
const stayParams = z.object({ id: z.string().min(1), hotelId: z.string().min(1) });

const bookingOff = () => new AppError(404, "not_found", "Booking inside Gadaboo is off here. Use the booking links instead.");

/**
 * Booking inside Gadaboo (spec feature 3, step 2). With a provider (BOOKING_PROVIDER), members see its offers for an
 * activity or a stop's hotel, start a checkout (a pending booking record and the provider's checkout address), pay on
 * the provider's page, and the provider's signed webhook settles the record: the stay or activity shows as booked with
 * its reference, and the member gets a booking_confirmed notice. Gadaboo never takes card details.
 *
 * With no provider (the default) every route here answers 404 and the web keeps the affiliate links.
 */
export function bookingCheckoutRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, guards, config } = ctx;
  const provider = resolveBookingProvider(config);
  const info = providerInfo(provider);
  const settler = createBookingSettler(ctx, provider);
  // Exact origins only: frame-ancestors can't take a "*" in the middle of a host, so previews can't frame this page.
  const webOrigins = parseWebOrigins(config.WEB_ORIGIN).exact;
  const publicBase = (req: FastifyRequest) => (config.PUBLIC_API_URL ?? `${req.protocol}://${req.host}`).replace(/\/+$/, "");

  async function travellers(tripId: string): Promise<number> {
    return Math.max(1, (await repos.trips.get(tripId))?.travellers ?? 1);
  }

  /** An activity as the provider needs it, after checking the caller is on its trip. */
  async function activityTarget(user: AuthUser, activityId: string, minimum: "viewer" | "editor") {
    const { tripId, role } = await guards.activity(user, activityId, minimum);
    const activity = await repos.activities.get(tripId, user.id, activityId);
    if (!activity) throw notFound("Activity");
    const target: BookingTarget = {
      kind: "activity",
      activityId,
      title: activity.title,
      cityCode: activity.cityCode,
      cityName: activity.cityName,
      countryIso: activity.countryIso ?? null,
      costCad: activity.costCad ?? null,
    };
    const fixed = activity.when && "on" in activity.when ? activity.when.on : null;
    return { tripId, role, target, fixedDate: fixed };
  }

  /** A stop's hotel as the provider needs it: the stop's dates, or the ones its booking already has. */
  async function stayTarget(user: AuthUser, stopId: string, hotelId: string, minimum: "viewer" | "editor") {
    const { tripId, routeId, role } = await guards.stop(user, stopId, minimum);
    const hotelAccess = await guards.hotel(user, hotelId, "viewer");
    if (hotelAccess.tripId !== tripId) throw notFound("Hotel");
    const stored = await repos.routes.load(routeId);
    if (!stored) throw notFound("Route");
    const stop = buildRouteView(stored, role).stops.find((s) => s.id === stopId);
    const hotel = await repos.explorer.getHotel(tripId, user.id, hotelId);
    if (!stop || !hotel) throw notFound("Hotel");
    if (hotel.cityCode !== stop.city.code) throw badRequest(`${hotel.name} is in ${hotel.cityName}, not ${stop.city.name}`);
    const booked = stop.stays.find((s) => s.hotel.id === hotelId && s.status === "booked");
    const target: BookingTarget = {
      kind: "stay",
      stopId,
      hotelId,
      title: hotel.name,
      cityCode: stop.city.code,
      cityName: stop.city.name,
      countryIso: stop.city.countryIso ?? null,
      priceCadPerNight: hotel.priceCadPerNight ?? null,
      priceBasis: hotel.priceBasis,
      checkIn: booked?.arrive ?? stop.arrive,
      checkOut: booked?.depart ?? stop.depart,
    };
    return { tripId, routeId, role, target };
  }

  app.get("/activities/:id/offers", async (req): Promise<BookingOffersResult> => {
    const user = ctx.user(req);
    if (!info) throw bookingOff();
    const { id } = ctx.parse(idParams, req.params);
    const query = ctx.parse(activityOffersQuery, req.query);
    const { tripId, target, fixedDate } = await activityTarget(user, id, "viewer");
    const people = query.people ?? (await travellers(tripId));
    return { provider: info, offers: await provider.offers({ target, people, date: query.date ?? fixedDate }) };
  });

  app.get("/stops/:id/stays/:hotelId/offers", async (req): Promise<BookingOffersResult> => {
    const user = ctx.user(req);
    if (!info) throw bookingOff();
    const { id, hotelId } = ctx.parse(stayParams, req.params);
    const query = ctx.parse(stayOffersQuery, req.query);
    const { tripId, target } = await stayTarget(user, id, hotelId, "viewer");
    const people = query.people ?? (await travellers(tripId));
    return { provider: info, offers: await provider.offers({ target, people, date: null }) };
  });

  /**
   * Start paying for one offer: a pending booking record, and the provider's checkout address. Editors only, since
   * a booking changes the plan. The offer is asked for again, so its price is the provider's, not the caller's.
   */
  app.post("/bookings/checkout", async (req, reply): Promise<CheckoutResult> => {
    const user = ctx.user(req);
    if (!info) throw bookingOff();
    requireAccount(user, "Sign up to book. It takes a minute, and everything you planned comes with you.");
    const body = ctx.parse(checkoutBody, req.body);

    let tripId: string;
    let routeId: string | null = null;
    let stopId: string | null = null;
    let target: BookingTarget;
    let offers: BookingOffer[];
    if (body.kind === "activity") {
      const found = await activityTarget(user, body.activityId, "editor");
      tripId = found.tripId;
      target = found.target;
      if (body.stopId) {
        const stop = await guards.stop(user, body.stopId, "viewer");
        if (stop.tripId !== tripId) throw notFound("Stop");
        routeId = stop.routeId;
        stopId = body.stopId;
      }
      offers = await provider.offers({ target, people: body.people, date: body.date ?? found.fixedDate });
    } else {
      const found = await stayTarget(user, body.stopId, body.hotelId, "editor");
      ({ tripId, routeId, target } = found);
      stopId = body.stopId;
      offers = await provider.offers({ target, people: body.people, date: null });
    }
    const offer = offers.find((o) => o.id === body.offerId);
    if (!offer) throw badRequest("That offer isn't available any more. Pick another one.");

    const now = nowIso();
    const id = newId("bk");
    await repos.bookingRecords.create({
      id,
      tripId,
      userId: user.id,
      provider: provider.id,
      kind: target.kind,
      activityId: target.kind === "activity" ? target.activityId : null,
      stopId,
      routeId,
      hotelId: target.kind === "stay" ? target.hotelId : null,
      title: target.title,
      offerId: offer.id,
      offerTitle: offer.title,
      date: offer.date,
      endDate: offer.endDate,
      people: offer.people,
      amount: offer.amount,
      currency: offer.currency,
      freeCancelUntil: offer.freeCancelUntil,
      status: "pending",
      createdAt: now,
    });
    const returnUrl = `${config.PUBLIC_WEB_URL.replace(/\/+$/, "")}${bookingUrl({ tripId, routeId, stopId })}`;
    const session = await provider.createCheckout({ bookingId: id, offer, target, returnUrl, apiBaseUrl: publicBase(req) });
    await repos.bookingRecords.update(id, { sessionId: session.sessionId, updatedAt: nowIso() });
    const stored = await repos.bookingRecords.get(id);
    if (!stored) throw notFound("Booking");
    reply.status(201);
    return {
      booking: bookingRecordView(stored, { userId: user.id, role: "editor" }),
      checkout: { url: session.url, embeddable: session.embeddable && provider.embeddable, expiresAt: session.expiresAt },
    };
  });

  /** The trip's bookings through the provider (any member); references for editors and whoever booked. */
  app.get("/trips/:id/booking-records", async (req): Promise<TripBookingRecords> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { role } = await guards.trip(user, id, "viewer");
    const records = await repos.bookingRecords.forTrip(id);
    return {
      provider: info,
      records: records.filter((r) => r.status !== "pending" || r.userId === user.id).map((r) => bookingRecordView(r, { userId: user.id, role, isDemo: user.isDemo })),
    };
  });

  // --- the provider's webhook: the exact bytes, since the signature is over them ---------------------------------

  void app.register(async (hook) => {
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

    /** The provider says how a checkout ended. Signed with BOOKING_WEBHOOK_SECRET; anything unsigned is refused. */
    hook.post<{ Params: { provider: string } }>("/webhooks/booking/:provider", async (req) => {
      if (!info || req.params.provider !== provider.id) throw notFound("Booking webhook");
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const event = provider.verifyWebhook({ headers: req.headers, rawBody });
      if (!event) throw forbidden("Bad webhook signature");
      const outcome = await settler.apply(event);
      if (outcome === "unknown") req.log.info({ eventId: event.eventId }, "booking webhook for an unknown booking");
      // 200 even for an unknown booking, so the provider doesn't keep sending it.
      return { received: true, outcome };
    });
  });

  // --- the demo provider's checkout page (BOOKING_PROVIDER=demo only) -------------------------------------------

  if (provider.id !== "demo") return;
  const secret = bookingWebhookSecret(config);

  void app.register(async (page) => {
    // The page may open in Gadaboo's checkout sheet: allow the web app (only) to frame it.
    page.addHook("onSend", async (_req, reply) => {
      reply.removeHeader("x-frame-options");
      reply.header(
        "content-security-policy",
        `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors ${webOrigins.join(" ") || "'none'"}`,
      );
      reply.header("cache-control", "no-store");
    });
    // The forms post with no fields.
    page.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, _body, done) => done(null, {}));

    const sessionParams = z.object({ sessionId: z.string().min(10).max(2000) });

    page.get("/booking-demo/checkout/:sessionId", async (req, reply) => {
      const { sessionId } = ctx.parse(sessionParams, req.params);
      const session = readDemoSession(secret, sessionId);
      reply.type("text/html; charset=utf-8");
      if (!session) return reply.status(404).send(demoGonePage());
      return demoCheckoutPage(session, `${publicBase(req)}/booking-demo/checkout/${sessionId}`);
    });

    page.post<{ Params: { sessionId: string; action: string } }>("/booking-demo/checkout/:sessionId/:action", async (req, reply) => {
      const { sessionId } = ctx.parse(sessionParams, req.params);
      const action = req.params.action;
      if (action !== "confirm" && action !== "cancel") throw notFound("Checkout action");
      const session = readDemoSession(secret, sessionId);
      reply.type("text/html; charset=utf-8");
      if (!session) return reply.status(404).send(demoGonePage());
      // What a real provider does: tell Gadaboo by its signed webhook.
      const reference = action === "confirm" ? demoReference() : null;
      const payload = demoWebhookBody({ type: action === "confirm" ? "confirmed" : "cancelled", bookingId: session.bookingId, sessionId, reference });
      const res = await ctx.inject({
        method: "POST",
        url: "/webhooks/booking/demo",
        headers: { "content-type": "application/json", [DEMO_SIGNATURE_HEADER]: signDemoWebhook(secret, payload) },
        payload,
      });
      if (res.statusCode !== 200) {
        req.log.warn({ status: res.statusCode }, "demo checkout: the webhook was refused");
        return reply.status(502).send(demoGonePage());
      }
      return demoDonePage({ status: action === "confirm" ? "confirmed" : "cancelled", bookingId: session.bookingId, reference, returnUrl: session.returnUrl }, webOrigins);
    });
  });
}
