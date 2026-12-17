import { BOOKING_SITE, readGoLinkId, withAffiliate } from "@gadaboo/rules";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import { notFound } from "../errors";

/**
 * GET /go/:linkId: a booking link click (Feature 3, step 1). The id carries the provider, the search link and the
 * trip (`goLinkId` in packages/rules/src/booking-links.ts). The click is counted (site, kind, trip; nothing about
 * who clicked) and the browser is sent on with the site's affiliate parameters from AFFILIATES_JSON added.
 *
 * Only to the provider's own hosts (BOOKING_HOSTS): anything else is a 404, so this can't be used as an open redirect.
 * No sign-in, since a link opened in a new tab carries no token.
 */
export function goRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get<{ Params: { linkId: string } }>("/go/:linkId", async (req, reply) => {
    const link = readGoLinkId(req.params.linkId);
    if (!link) throw notFound("Booking link");
    const site = BOOKING_SITE[link.provider];
    try {
      await ctx.repos.clicks.record({ day: new Date().toISOString().slice(0, 10), site, kind: link.kind, tripId: link.tripId ?? null });
    } catch (err) {
      // A click that can't be counted still goes through.
      req.log.warn({ err, site }, "go: click not counted");
    }
    reply.header("cache-control", "no-store");
    return reply.redirect(withAffiliate(link.provider, link.url, ctx.config.AFFILIATES_JSON), 302);
  });
}
