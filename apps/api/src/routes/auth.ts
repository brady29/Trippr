import { devLoginBody, normalUsername, updateMeBody, usernameProblem, type AuthToken, type Me, type UsernameCheck } from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import { DEMO_USER_ID } from "../demo";
import { AppError, notFound } from "../errors";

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

export function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const { config, repos, auth } = ctx;
  const withAddress = (me: Me): Me => ({ ...me, inboxAddress: inboxAddressOf(me.username, config.INBOX_USER_DOMAIN) });

  /** Tells the web app which sign-in options this deployment offers. */
  app.get("/auth/config", async () => ({
    devLogin: config.AUTH_DEV_LOGIN,
    demo: Boolean(config.DEMO_TRIP_ID),
    external: auth.externalEnabled,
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

  app.get("/me", async (req) => {
    const user = ctx.user(req);
    const me = await repos.users.upsert({ id: user.id });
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
    const available = !owner || owner.id === user.id;
    return { username, available, problem: available ? null : "Someone already has that one." };
  });
}
