import type { Cover } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { nowIso } from "../ids";
import { parseCover } from "./media";
import { cypher } from "./queries";
import { num, str } from "./util";

/** A Share node as stored: (:Share {id, slug, routeId, tripId, createdBy, createdAt, revokedAt, showNames, listed, views, copies})-[:OF]->(:Route). */
export interface StoredShare {
  id: string;
  slug: string;
  routeId: string;
  tripId: string;
  createdAt: string;
  revokedAt: string | null;
  showNames: boolean;
  listed: boolean;
  views: number;
  copies: number;
}

export interface GalleryRow {
  slug: string;
  title: string;
  createdAt: string;
  copies: number;
  recentCopies: number;
  stops: { order: number; nights: number; city: string; cover: Cover | null; iso: string; country: string }[];
}

/** How far back the gallery counts copies. */
export const RECENT_COPY_DAYS = 90;
const since = (now = Date.now()) => new Date(now - RECENT_COPY_DAYS * 86_400_000).toISOString();

function toShare(raw: Record<string, unknown> | null | undefined): StoredShare | null {
  if (!raw || raw.id == null) return null;
  return {
    id: String(raw.id),
    slug: String(raw.slug),
    routeId: String(raw.routeId),
    tripId: String(raw.tripId),
    createdAt: String(raw.createdAt),
    revokedAt: str(raw.revokedAt),
    showNames: raw.showNames === true,
    listed: raw.listed === true,
    views: num(raw.views),
    copies: num(raw.copies),
  };
}

/** Shareable trips (feature 13): public links to routes, their counters, and the copies made from them. */
export function sharesRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async create(input: { id: string; slug: string; routeId: string; userId: string; showNames: boolean; listed: boolean; demo?: boolean }) {
      const [row] = await db.query<{ share: Record<string, unknown> }>(q("shares/create"), { ...input, demo: input.demo === true, now: nowIso() });
      return toShare(row?.share);
    },
    async forRoute(routeId: string): Promise<StoredShare | null> {
      const [row] = await db.query<{ share: Record<string, unknown> }>(q("shares/for-route"), { routeId }, read);
      return toShare(row?.share);
    },
    async settings(id: string, patch: { showNames?: boolean; listed?: boolean }) {
      const [row] = await db.query<{ share: Record<string, unknown> }>(q("shares/settings"), {
        id,
        showNames: patch.showNames ?? null,
        listed: patch.listed ?? null,
      });
      return toShare(row?.share);
    },
    /** Revoke the route's live link; false when it had none. */
    async revoke(routeId: string): Promise<boolean> {
      const [row] = await db.query<{ revoked: number }>(q("shares/revoke"), { routeId, now: nowIso() });
      return num(row?.revoked) > 0;
    },
    /** The share, and whether its route is still there. */
    async bySlug(slug: string): Promise<{ share: StoredShare; routeAlive: boolean } | null> {
      const [row] = await db.query<{ share: Record<string, unknown>; liveRouteId: string | null }>(q("shares/by-slug"), { slug }, read);
      const share = toShare(row?.share);
      return share ? { share, routeAlive: row?.liveRouteId != null } : null;
    },
    async countView(id: string) {
      await db.query(q("shares/count-view"), { id });
    },
    async countCopy(id: string, tripId: string) {
      await db.query(q("shares/count-copy"), { id, tripId, now: nowIso(), since: since() });
    },
    async gallery(): Promise<GalleryRow[]> {
      const rows = await db.query<{
        slug: string;
        title: string;
        createdAt: string;
        copies: unknown;
        recentCopies: unknown;
        stops: { order: unknown; nights: unknown; city: string; cover: unknown; iso: string; country: string }[];
      }>(q("shares/gallery"), { since: since() }, read);
      return rows.map((r) => ({
        slug: String(r.slug),
        title: String(r.title),
        createdAt: String(r.createdAt),
        copies: num(r.copies),
        recentCopies: num(r.recentCopies),
        stops: (r.stops ?? [])
          .map((s) => ({ order: num(s.order), nights: num(s.nights), city: s.city, cover: parseCover(s.cover), iso: s.iso, country: s.country }))
          .sort((a, b) => a.order - b.order),
      }));
    },
    /** The demo's listed share, once made (see services/shares/demo.ts). */
    async demo(): Promise<{ slug: string; tripId: string } | null> {
      const [row] = await db.query<{ slug: string; tripId: string }>(q("shares/demo"), {}, read);
      return row ? { slug: String(row.slug), tripId: String(row.tripId) } : null;
    },

    // --- copying a shared route into a new trip ---

    async catalogueIds(ids: string[]): Promise<Set<string>> {
      if (!ids.length) return new Set();
      const rows = await db.query<{ id: string; catalogue: boolean }>(q("shares/activity-kinds"), { ids }, read);
      return new Set(rows.filter((r) => r.catalogue === true).map((r) => String(r.id)));
    },
    async copyStops(routeId: string, name: string, stops: { id: string; order: number; cityCode: string; nights: number; arriveMode: string }[]) {
      await db.query(q("shares/copy-stops"), { routeId, name, stops });
    },
    async copyIdeas(tripId: string, userId: string, ideas: { id: string; fromId: string; when: string | null }[]) {
      if (ideas.length) await db.query(q("shares/copy-ideas"), { tripId, userId, ideas, now: nowIso() });
    },
    async copyPlans(tripId: string, plans: { stopId: string; activityId: string; day: number | null; startTime: string | null; durationMin: number | null }[]) {
      if (plans.length) await db.query(q("shares/copy-plans"), { tripId, plans });
    },
    async tripAreas(tripId: string, cityCodes: string[]): Promise<string[]> {
      if (!cityCodes.length) return [];
      const rows = await db.query<{ id: string }>(q("shares/trip-areas"), { tripId, cityCodes }, read);
      return rows.map((r) => String(r.id));
    },
    async copyAreas(tripId: string, userId: string, areas: { id: string; fromId: string }[]) {
      if (areas.length) await db.query(q("shares/copy-areas"), { tripId, userId, areas, now: nowIso() });
    },
  };
}
