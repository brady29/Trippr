import type { GuidePlace, GuideSummary, GuideView, MediaItem } from "@gadaboo/contracts";
import { guideExcerpt, guideMentions } from "@gadaboo/rules";
import { demoName } from "../../demo";
import type { Repositories } from "../../repositories";
import type { GuideRow } from "../../repositories/guides";
import type { Media } from "../media/service";

/** Who is looking: null when nobody is signed in. */
export interface GuideViewer {
  id: string;
  isDemo: boolean;
  isAdmin: boolean;
}

/** Out where anyone can read it: published, public and approved by Gadaboo's review. */
export const isOutInPublic = (row: GuideRow) =>
  row.guide.status === "published" && row.guide.visibility === "public" && row.guide.review === "approved";

/**
 * Who may read a guide. The author always; a draft nobody else. A published guide: the trip's members, and anyone
 * once it is public and reviewed. Admins also see public guides that are waiting for review or were turned down.
 */
export function canSee(row: GuideRow, viewer: GuideViewer | null): boolean {
  if (viewer && row.authorId === viewer.id) return true;
  if (row.guide.status !== "published") return false;
  if (isOutInPublic(row)) return true;
  if (!viewer) return false;
  if (row.role) return true;
  return viewer.isAdmin && row.guide.visibility === "public";
}

export const canEdit = (row: GuideRow, viewer: GuideViewer | null) => Boolean(viewer && !viewer.isDemo && row.authorId === viewer.id);

/** The author, the trip's owner (it's their trip), or an admin. */
export const canDelete = (row: GuideRow, viewer: GuideViewer | null) =>
  Boolean(viewer && !viewer.isDemo && (row.authorId === viewer.id || row.role === "owner" || viewer.isAdmin));

export function toSummary(row: GuideRow, viewer: GuideViewer | null): GuideSummary {
  const g = row.guide;
  const mine = Boolean(viewer && row.authorId === viewer.id);
  // People on the trip already know each other's names; everyone else (and the demo) gets first name and initial.
  const insider = Boolean(viewer && !viewer.isDemo && row.role);
  return {
    id: g.id,
    title: g.title,
    cityCode: g.cityCode,
    cityName: row.cityName ?? g.cityCode,
    status: g.status,
    visibility: g.visibility,
    review: g.visibility === "public" ? g.review : null,
    reviewNote: mine || viewer?.isAdmin ? g.reviewNote : null,
    author: { name: insider || mine ? row.authorName : demoName(row.authorName), me: mine },
    tripId: insider || mine ? row.tripId : null,
    tripDates: g.tripStart && g.tripEnd ? { start: g.tripStart, end: g.tripEnd } : null,
    excerpt: guideExcerpt(g.bodyMd),
    // In the order the text mentions them; the graph only knows which.
    mentions: guideMentions(g.bodyMd).filter((id) => row.mentions.includes(id)),
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
    publishedAt: g.publishedAt,
    canEdit: canEdit(row, viewer),
    canDelete: canDelete(row, viewer),
  };
}

const firstImage = (items: MediaItem[] | undefined) => (items ?? []).find((m): m is Extract<MediaItem, { kind: "image" }> => m.kind === "image") ?? null;

/** The whole guide: its text and the cards of the ideas it mentions, with a photo each where one is known. */
export async function toView(deps: { repos: Repositories; media: Media }, row: GuideRow, viewer: GuideViewer | null): Promise<GuideView> {
  const summary = toSummary(row, viewer);
  const rows = await deps.repos.guides.places(row.guide.id);
  const byId = new Map(rows.map((p) => [p.id, p]));
  const ordered = summary.mentions.map((id) => byId.get(id)).filter((p) => p !== undefined);
  let photos: Record<string, MediaItem[]> = {};
  if (ordered.length) {
    try {
      photos = await deps.media.forActivities(row.tripId, ordered.slice(0, 20).map((p) => p.id));
    } catch {
      photos = {};
    }
  }
  const places: GuidePlace[] = ordered.map((p) => ({ ...p, photo: firstImage(photos[p.id]) }));
  return { ...summary, bodyMd: row.guide.bodyMd, places };
}

/**
 * The public guides for a shared route (spec feature 13 calls this for the share page): the guides the trip's members
 * wrote and published publicly, that Gadaboo reviewed, about the cities this route stops in, in the route's order.
 * Authors are shown by first name and initial; nothing about the trip itself is included beyond its dates.
 */
export async function publicGuidesForRoute(deps: { repos: Repositories; media: Media }, routeId: string): Promise<GuideView[]> {
  const stored = await deps.repos.routes.load(routeId);
  if (!stored) return [];
  const order = new Map<string, number>();
  stored.stops.forEach((s, i) => {
    if (!order.has(s.city.code)) order.set(s.city.code, i);
  });
  const rows = (await deps.repos.guides.publicForTrip(stored.trip.id)).filter((r) => isOutInPublic(r) && order.has(r.guide.cityCode));
  rows.sort((a, b) => order.get(a.guide.cityCode)! - order.get(b.guide.cityCode)! || (a.guide.publishedAt ?? "").localeCompare(b.guide.publishedAt ?? ""));
  return Promise.all(rows.map((r) => toView(deps, { ...r, role: null }, null)));
}
