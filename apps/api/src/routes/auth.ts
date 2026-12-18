import {
  claimBody,
  devLoginBody,
  guestSignInBody,
  normalUsername,
  updateMeBody,
  usernameProblem,
  type AuthToken,
  type ClaimResult,
  type Me,
  type UsernameCheck,
} from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import { DEMO_USER_ID } from "../demo";
import { AppError, badRequest, forbidden, notFound } from "../errors";
import { newId, nowIso } from "../ids";
import { providerInfo, resolveBookingProvider } from "../services/booking/provider";
import { guestsOpen } from "../services/guests/access";
import { claimGuest } from "../services/guests/service";
import { verifyTurnstile } from "../services/guests/turnstile";

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "user";

/** The person's own address, username@INBOX_USER_DOMAIN; null without a username or a domain. */
export function inboxAddressOf(username: string | null | undefined, domain: string | undefined): string | null {
  return username && domain ? `${username}@${domain}` : null;
}

export function authRoutes(app: FastifyInstance, ctx: AppContext, options: { turnstileFetch?: typeof fetch } = {}) {
  const { config, repos, auth } = ctx;
  const bookingProvider = providerInfo(resolveBookingProvider(config));
  const withAddress = (me: Me): Me => ({ ...me, inboxAddress: inboxAddressOf(me.username, config.INBOX_USER_DOMAIN) });

  /** Tells the web app which sign-in options this deployment offers. */
  app.get("/auth/config", async () => ({
    devLogin: config.AUTH_DEV_LOGIN,
    demo: Boolean(config.DEMO_TRIP_ID),
    external: auth.externalEnabled,
    /** Booking links go through /go/ and show "We may earn a commission". */
    affiliates: Boolean(config.AFFILIATES_JSON && Object.keys(config.AFFILIATES_JSON).length),
    guests: guestsOpen(config),
    turnstileSiteKey: config.TURNSTILE_SITE_KEY ?? null,
    /** "Start from a link or a screenshot" (feature 5). */
    seed: config.SEED !== "off",
    /** The booking provider (feature 3, step 2), or null: then there is no Book button and the booking links stay. */
    booking: bookingProvider,
    /** Where people's own addresses live (username@this), or null when this deployment gives none. */
    inboxDomain: config.INBOX_USER_DOMAIN ?? null,
  }));

  /** Local development and CI only: sign in with just a name. */
  app.post("/auth/dev-login", async (req): Promise<AuthToken> => {
    if (!config.AUTH_DEV_LOGIN) throw notFound("Dev sign-in");
    const body = ctx.parse(devLoginBody, req.body);
    const id = `dev_${slug(body.email ?? body.name)}`;
    const user = await repos.users.upsert({ id, name: body.name, email: body.email ?? null });
    return { token: await auth.issue({ id, name: user.name, email: user.email }), user };
  });

  /**
   * A read-only viewer account on the made-up sample trip, for the live demo. Anyone on the internet can use it,
   * so it refuses any trip that isn't the seeded sample (a real group's trip never is) and keeps the account off
   * every other trip.
   */
  app.post("/auth/demo", async (): Promise<AuthToken> => {
    const tripId = config.DEMO_TRIP_ID;
    await repos.trips.scopeDemoAccount(tripId ?? "");
    if (!tripId || !(await repos.trips.isSample(tripId))) throw notFound("Demo");
    const id = DEMO_USER_ID;
    const user = await repos.users.upsert({ id, name: "Demo viewer" });
    const existing = await repos.access.tripRole(tripId, id);
    if (!existing?.role) await repos.trips.setMemberRole(tripId, id, "viewer");
    const token = await auth.issue({ id, name: user.name, isDemo: true }, "1d");
    return { token, user: { ...user, isDemo: true } };
  });

  /**
   * Start without signing in (spec feature 2): a guest account for this device, with an API-signed token that has the
   * `guest` claim and lasts 30 days. Checked with Cloudflare Turnstile when it's set up, and limited per address.
   */
  app.post("/auth/guest", async (req): Promise<AuthToken> => {
    if (!guestsOpen(config)) throw notFound("Guest sign-in");
    const body = ctx.parse(guestSignInBody, req.body);
    const check = await verifyTurnstile(config, body.turnstileToken, req.ip, options.turnstileFetch);
    if (!check.ok) {
      req.log.warn({ errors: check.errors }, "guest: Turnstile check failed");
      throw forbidden("We couldn't check that you're a person. Reload the page and try again.");
    }
    // At most AI_GUESTS_PER_IP new guests per address per day (429 after that).
    await ctx.ai.chargeGuestCreation(req.ip);
    const user = await repos.guests.create(newId("guest"), "Guest", nowIso());
    const token = await auth.issue({ id: user.id, name: user.name, guest: true }, "30d");
    return { token, user };
  });

  /**
   * Signing up after starting as a guest: sent with the new account's token and the guest token in the body. The
   * guest's trips, votes, comments, agent threads, change sets, taste quiz and expenses move to the account, and the
   * guest is deleted.
   */
  app.post("/auth/claim", async (req): Promise<ClaimResult> => {
    const user = ctx.user(req);
    if (user.isDemo) throw forbidden("The demo account can't keep a guest's trips");
    const { guestToken } = ctx.parse(claimBody, req.body);
    let guest;
    try {
      guest = await auth.verify(guestToken);
    } catch {
      throw new AppError(400, "bad_request", "That guest session has expired, so there is nothing to move.");
    }
    if (!guest.guest) throw badRequest("That isn't a guest session");
    if (guest.id === user.id) throw badRequest("Sign up with an account to keep a guest's trips");
    const result = await claimGuest(repos, guest.id, user.id, req.log);
    for (const tripId of result.trips) ctx.notify(tripId, { kind: "members" }, user.id);
    return result;
  });

  app.get("/me", async (req) => {
    const user = ctx.user(req);
    const me = await repos.users.upsert({ id: user.id, guest: user.guest });
    return withAddress({ ...me, isDemo: user.isDemo });
  });

  /**
   * Lets an external sign-in (whose token may carry no name) set a display name, and anyone choose their username.
   * A username someone else has is a 409.
   */
  app.patch("/me", { config: { demoMessage: "The demo account can't change its profile" } }, async (req) => {
    const user = ctx.user(req);
    const { username, ...rest } = ctx.parse(updateMeBody, req.body);
    let me = await repos.users.update(user.id, rest);
    if (username !== undefined && username !== me?.username) {
      me = await repos.users.setUsername(user.id, username);
      if (!me) throw new AppError(409, "conflict", `Someone already has the username ${username}. Try another.`);
    }
    return me ? withAddress(me) : me;
  });

  /** Whether a username can be had, for the form to say so as it is typed. */
  app.get("/usernames/:name", async (req): Promise<UsernameCheck> => {
    const user = ctx.user(req);
    const username = normalUsername(String((req.params as { name?: unknown }).name ?? ""));
    const problem = usernameProblem(username);
    if (problem) return { username, available: false, problem };
    const owner = await repos.users.byUsername(username);
    // A trip's address uses the same names.
    const available = (!owner || owner.id === user.id) && !(await repos.inbox.tripByHandle(username));
    return { username, available, problem: available ? null : "Someone already has that one." };
  });
}
