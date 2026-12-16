import type { GraphClient } from "../../db/graph";
import { newId, newToken } from "../../ids";
import { createRepositories } from "../../repositories";
import { copyRouteToNewTrip } from "./copy";

/** The account that owns the demo's shared copy. Nobody signs in as it. */
export const DEMO_SHARE_OWNER = "gadaboo_demo_share";

/**
 * The demo as a shared trip (feature 13): a copy of the seeded trip's current route, in a trip of its own, shared as a
 * listed link with names hidden. A copy, so the real trip's tickets, hotels and later edits never reach the page.
 * Safe to run again: once the demo share exists, it is left as it is. The read-only demo sign-in is unchanged.
 */
export async function seedDemoShare(db: GraphClient, options: { tripId: string }): Promise<{ slug: string; created: boolean } | null> {
  const repos = createRepositories(db);
  const existing = await repos.shares.demo();
  if (existing) return { slug: existing.slug, created: false };
  const routeId = await repos.calendar.currentRouteId(options.tripId);
  const source = routeId ? await repos.routes.load(routeId) : null;
  if (!source || !source.stops.length) return null;
  await repos.users.upsert({ id: DEMO_SHARE_OWNER, name: "Gadaboo" });
  const copy = await copyRouteToNewTrip(repos, source, { userId: DEMO_SHARE_OWNER, startDate: source.trip.startDate, name: source.trip.name });
  const share = await repos.shares.create({
    id: newId("sh"),
    slug: newToken().slice(0, 10),
    routeId: copy.routeId,
    userId: DEMO_SHARE_OWNER,
    showNames: false,
    listed: true,
    demo: true,
  });
  return share ? { slug: share.slug, created: true } : null;
}
