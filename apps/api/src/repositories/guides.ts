import { GUIDE_REVIEWS, GUIDE_STATUSES, GUIDE_VISIBILITIES, type GuideReview, type GuideStatus, type GuideVisibility, type Role } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { newId, nowIso } from "../ids";
import { cypher } from "./queries";
import { num, str } from "./util";

/** What is stored on a Guide node. */
export interface GuideProps {
  id: string;
  title: string;
  bodyMd: string;
  cityCode: string;
  status: GuideStatus;
  visibility: GuideVisibility;
  /** Public guides only: Gadaboo's review. */
  review: GuideReview | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  /** The trip's first and last day when the guide was last saved. */
  tripStart: string | null;
  tripEnd: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

/** A guide as read, with who wrote it, its trip, and the caller's role on that trip (null: not a member). */
export interface GuideRow {
  guide: GuideProps;
  authorId: string;
  authorName: string;
  tripId: string;
  tripName: string | null;
  cityName: string | null;
  mentions: string[];
  role: Role | null;
}

export interface GuidePlaceRow {
  id: string;
  title: string;
  cityCode: string;
  tags: string[];
  summary: string | null;
  summaryLabel: string | null;
}

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);

function toProps(p: Record<string, unknown>): GuideProps {
  return {
    id: String(p.id),
    title: String(p.title ?? ""),
    bodyMd: String(p.bodyMd ?? ""),
    cityCode: String(p.cityCode ?? ""),
    status: pick(p.status, GUIDE_STATUSES, "draft"),
    visibility: pick(p.visibility, GUIDE_VISIBILITIES, "trip"),
    review: GUIDE_REVIEWS.includes(p.review as GuideReview) ? (p.review as GuideReview) : null,
    reviewNote: str(p.reviewNote),
    reviewedAt: str(p.reviewedAt),
    reviewedBy: str(p.reviewedBy),
    tripStart: str(p.tripStart),
    tripEnd: str(p.tripEnd),
    createdAt: String(p.createdAt ?? ""),
    updatedAt: String(p.updatedAt ?? ""),
    publishedAt: str(p.publishedAt),
  };
}

type RawRow = {
  g: Record<string, unknown>;
  authorId: string;
  authorName: string | null;
  tripId: string;
  tripName: string | null;
  cityName: string | null;
  mentions: string[] | null;
  role: Role | null;
};

const toRow = (r: RawRow): GuideRow => ({
  guide: toProps(r.g),
  authorId: String(r.authorId),
  authorName: r.authorName ? String(r.authorName) : "Traveller",
  tripId: String(r.tripId),
  tripName: str(r.tripName),
  cityName: str(r.cityName),
  mentions: (r.mentions ?? []).filter((x): x is string => typeof x === "string"),
  role: r.role ?? null,
});

/** Guides (:User)-[:WROTE]->(:Guide)-[:FOR]->(:Trip), their mentions and reports. */
export function guidesRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  const rows = async (name: string, params: Record<string, unknown>) =>
    (await db.query<RawRow>(q(name), { userId: null, ...params }, read)).map(toRow);

  async function setMentions(id: string, ids: string[]): Promise<void> {
    await db.query(q("guides/mentions-clear"), { id });
    if (ids.length) await db.query(q("guides/mentions-add"), { id, ids });
  }

  return {
    async get(id: string, userId: string | null): Promise<GuideRow | null> {
      return (await rows("guides/get", { id, userId }))[0] ?? null;
    },
    /** Every guide on a trip (drafts too: the caller decides what to show). */
    byTrip(tripId: string, userId: string, cityCode: string | null = null): Promise<GuideRow[]> {
      return rows("guides/by-trip", { tripId, userId, cityCode });
    },
    /** Reviewed public guides for these cities from other trips. */
    publicForCities(cityCodes: string[], exceptTripId: string, userId: string | null, limit = 30): Promise<GuideRow[]> {
      if (!cityCodes.length) return Promise.resolve([]);
      return rows("guides/public-for-cities", { cityCodes, tripId: exceptTripId, userId, limit });
    },
    /** Reviewed public guides written on one trip. */
    publicForTrip(tripId: string): Promise<GuideRow[]> {
      return rows("guides/public-for-trip", { tripId });
    },
    reviewQueue(userId: string): Promise<GuideRow[]> {
      return rows("guides/review-queue", { userId });
    },
    async reported(): Promise<{ id: string; count: number }[]> {
      const found = await db.query<{ id: string; n: unknown }>(q("guides/reported"), {}, read);
      return found.map((r) => ({ id: String(r.id), count: num(r.n) }));
    },
    async create(tripId: string, userId: string, props: GuideProps, mentions: string[]): Promise<void> {
      await db.query(q("guides/create"), { tripId, userId, props });
      await setMentions(props.id, mentions);
    },
    async update(id: string, props: Partial<GuideProps>, mentions?: string[]): Promise<void> {
      await db.query(q("guides/update"), { id, props });
      if (mentions) await setMentions(id, mentions);
    },
    async remove(id: string): Promise<void> {
      await db.query(q("guides/delete-reports"), { id });
      await db.query(q("guides/delete"), { id });
    },
    async places(id: string): Promise<GuidePlaceRow[]> {
      const found = await db.query<{ a: Record<string, unknown>; cityCode: string; tags: string[] | null }>(q("guides/places"), { id }, read);
      return found.map(({ a, cityCode, tags }) => {
        const summary = typeof a.summary === "string" && a.summary.trim() ? a.summary : null;
        return {
          id: String(a.id),
          title: String(a.displayName ?? a.title ?? ""),
          cityCode: String(cityCode),
          tags: [...(tags ?? [])].sort(),
          summary,
          summaryLabel: summary && a.summaryAi === true ? String(a.aiLabel ?? "Summary written by AI") : null,
        };
      });
    },
    /** Records a report; false when this person already has an open one on the guide. */
    async report(guideId: string, userId: string, reason: string): Promise<boolean> {
      const [open] = await db.query<{ n: unknown }>(q("guides/report-open"), { guideId, userId }, read);
      if (num(open?.n) > 0) return false;
      await db.query(q("guides/report-create"), { guideId, userId, reason, id: newId("gr"), now: nowIso() });
      return true;
    },
    async reports(id: string): Promise<{ reason: string; at: string; by: string }[]> {
      const found = await db.query<{ reason: string; at: string; by: string | null }>(q("guides/reports"), { id }, read);
      return found.map((r) => ({ reason: String(r.reason ?? ""), at: String(r.at ?? ""), by: r.by ? String(r.by) : "Someone" }));
    },
    async clearReports(id: string): Promise<void> {
      await db.query(q("guides/reports-clear"), { id });
    },
  };
}

export type GuidesRepository = ReturnType<typeof guidesRepository>;
