import {
  copyShareBody,
  galleryQuery,
  hasRole,
  SHARE_SLUG,
  shareSettingsBody,
  type CopyShareResult,
  type GalleryItem,
  type GalleryLength,
  type GalleryPage,
  type PublicShare,
  type ShareState,
  type ShareStatus,
} from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { AppError, notFound } from "../errors";
import { newId, newToken } from "../ids";
import type { GalleryRow, StoredShare } from "../repositories/shares";
import { copyRouteToNewTrip } from "../services/shares/copy";
import { publicGuidesForRoute } from "../services/guides/service";
import { buildPublicShare } from "../services/shares/view";
import { checkGuestTripLimit } from "../services/guests/access";

const idParams = z.object({ id: z.string().min(1) });
const slugParams = z.object({ slug: z.string() });

/** 10 random URL-safe characters (60 bits) from the same source as invite tokens. */
export const newShareSlug = () => newToken().slice(0, 10);

/** What a revoked link, or one whose route was deleted, answers. */
export const shareGone = () => new AppError(410, "not_found", "This trip isn't shared any more");

/** Gallery lengths in nights: up to a week, one to two weeks, longer. */
export const lengthOf = (nights: number): GalleryLength => (nights <= 7 ? "short" : nights <= 14 ? "medium" : "long");

/** The gallery: listed trips, most copied in the last 90 days first, then most copied ever, then newest. */
export function galleryItems(rows: GalleryRow[], filter: { country?: string; length?: GalleryLength; limit: number }): GalleryPage {
  const found: { item: GalleryItem; createdAt: string }[] = [];
  const countries = new Map<string, string>();
  for (const r of rows) {
    if (!r.stops.length) continue;
    for (const s of r.stops) countries.set(s.iso, s.country);
    const nights = r.stops.reduce((n, s) => n + s.nights, 0);
    if (filter.country && !r.stops.some((s) => s.iso === filter.country)) continue;
    if (filter.length && lengthOf(nights) !== filter.length) continue;
    const visited = new Map<string, string>();
    for (const s of r.stops) visited.set(s.iso, s.country);
    found.push({
      createdAt: r.createdAt,
      item: {
        slug: r.slug,
        title: r.title,
        days: nights + 1,
        nights,
        cities: [...new Set(r.stops.map((s) => s.city))],
        countries: [...visited].map(([iso, name]) => ({ iso, name })),
        cover: r.stops.find((s) => s.cover)?.cover ?? null,
        recentCopies: r.recentCopies,
        copies: r.copies,
      },
    });
  }
  found.sort((a, b) => b.item.recentCopies - a.item.recentCopies || b.item.copies - a.item.copies || b.createdAt.localeCompare(a.createdAt));
  return {
    items: found.slice(0, filter.limit).map((f) => f.item),
    countries: [...countries].map(([iso, name]) => ({ iso, name })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/**
 * Shareable trips (docs/mindtrip-features-spec.md, feature 13). The owner makes a route's public link, anyone can open
 * it without signing in (GET /shares/:slug, a separate allow-listed view), and anyone signed in can copy it into a
 * trip of their own. SHARES=on turns it on.
 */
export function shareRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, guards, config } = ctx;
  const enabled = config.SHARES === "on";
  const web = config.PUBLIC_WEB_URL.replace(/\/+$/, "");
  const off = () => new AppError(503, "unavailable", "Sharing trips is turned off on this server.");

  const status = (s: StoredShare): ShareStatus => ({
    slug: s.slug,
    url: `${web}/t/${s.slug}`,
    showNames: s.showNames,
    listed: s.listed,
    views: s.views,
    copies: s.copies,
    createdAt: s.createdAt,
  });

  /** A live share and its route, or the error a visitor should see: 404 for a slug that never was, 410 for one that's gone. */
  async function live(slug: string) {
    if (!enabled || !SHARE_SLUG.test(slug)) throw notFound("Shared trip");
    const found = await repos.shares.bySlug(slug);
    if (!found) throw notFound("Shared trip");
    if (found.share.revokedAt || !found.routeAlive) throw shareGone();
    const stored = await repos.routes.load(found.share.routeId);
    if (!stored) throw shareGone();
    return { share: found.share, stored };
  }

  /** The route's public link, for anyone on the trip. Only owners can change it. */
  app.get("/routes/:id/share", async (req): Promise<ShareState> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const { role } = await guards.route(user, id, "viewer");
    const share = enabled ? await repos.shares.forRoute(id) : null;
    return { share: share ? status(share) : null, canManage: hasRole(role, "owner") && !user.isDemo, enabled };
  });

  /** Make the public link (201), or change whether it shows names and is listed in the gallery. */
  app.post("/routes/:id/share", async (req, reply): Promise<ShareStatus> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.route(user, id, "owner");
    if (!enabled) throw off();
    const body = ctx.parse(shareSettingsBody, req.body);
    const existing = await repos.shares.forRoute(id);
    if (existing) {
      const changed = await repos.shares.settings(existing.id, body);
      if (!changed) throw notFound("Share");
      return status(changed);
    }
    const made = await repos.shares.create({
      id: newId("sh"),
      slug: newShareSlug(),
      routeId: id,
      userId: user.id,
      showNames: body.showNames ?? false,
      listed: body.listed ?? false,
    });
    if (!made) throw notFound("Route");
    reply.status(201);
    return status(made);
  });

  /** Revoke the link: the page then says the trip isn't shared any more. Sharing again makes a new link. */
  app.delete("/routes/:id/share", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.route(user, id, "owner");
    if (!enabled) throw off();
    await repos.shares.revoke(id);
    reply.status(204);
  });

  /** The gallery of listed trips (no sign-in): most copied in the last 90 days first, by country and length. */
  app.get("/shares/popular", async (req, reply): Promise<GalleryPage> => {
    const query = ctx.parse(galleryQuery, req.query);
    reply.header("cache-control", "public, max-age=60");
    if (!enabled) return { items: [], countries: [] };
    return galleryItems(await repos.shares.gallery(), query);
  });

  /**
   * The demo's listed share (no sign-in), so the welcome page's "Look around a sample trip" can open its server-drawn
   * page instead of signing in to the demo. 404 when sharing is off or the demo share wasn't made.
   */
  app.get("/shares/demo", async (_req, reply): Promise<{ slug: string }> => {
    const demo = enabled ? await repos.shares.demo() : null;
    if (!demo) throw notFound("Demo share");
    reply.header("cache-control", "public, max-age=300");
    return { slug: demo.slug };
  });

  /**
   * A shared trip's public page (no sign-in). Built from its own allow-listed model, never the members' route view.
   * Each fetch counts as a view, except ?count=0 (the link preview image).
   */
  app.get("/shares/:slug", async (req, reply): Promise<PublicShare> => {
    const { slug } = ctx.parse(slugParams, req.params);
    const { count } = ctx.parse(z.object({ count: z.enum(["0", "1"]).optional() }), req.query);
    const { share, stored } = await live(slug);
    const members = share.showNames ? await repos.trips.members(stored.trip.id) : [];
    if (count !== "0") await repos.shares.countView(share.id);
    reply.header("cache-control", "no-store").header("x-robots-tag", "noindex");
    const view = buildPublicShare(stored, share, members.map((m) => m.name));
    // Public guides are a bonus on the page: if they can't be read, the trip still shows.
    const guides = await publicGuidesForRoute({ repos, media: ctx.media }, share.routeId).catch((err: unknown) => {
      req.log.warn({ err: String(err) }, "share: public guides failed");
      return [];
    });
    return guides.length ? { ...view, guides } : view;
  });

  /** Copy a shared trip into a new trip of my own, starting on my date. */
  app.post(
    "/shares/:slug/copy",
    { config: { demoMessage: "The demo is read-only. Sign in to copy this trip into your own." } },
    async (req, reply): Promise<CopyShareResult> => {
      const user = ctx.user(req);
      const { slug } = ctx.parse(slugParams, req.params);
      const body = ctx.parse(copyShareBody, req.body);
      const { share, stored } = await live(slug);
      // A guest (who starts from "Copy to my trips" signed out) still owns at most GUEST_TRIP_LIMIT trips.
      await checkGuestTripLimit(repos, user);
      const made = await copyRouteToNewTrip(repos, stored, { userId: user.id, startDate: body.startDate, name: body.name ?? stored.trip.name });
      await repos.shares.countCopy(share.id, made.tripId);
      reply.status(201);
      return made;
    },
  );
}
