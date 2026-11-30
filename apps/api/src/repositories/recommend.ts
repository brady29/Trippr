import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { num, optNum } from "./util";

/** What the suggestions service reads from the graph. Never a vector: those come from the search matrix. */

export interface StopCity {
  tripId: string;
  routeId: string;
  cityCode: string;
  cityName: string;
}

/** One activity of the trip in the stop's city, with the group's signals on it. */
export interface CityActivity {
  id: string;
  title: string;
  /** From the data pipeline's catalogue (not one of the group's own ideas). */
  catalogue: boolean;
  /** False for a catalogue place the latest bundle dropped. */
  listed: boolean;
  category: string | null;
  rank: number | null;
  score: number | null;
  bestTime: string | null;
  indoor: boolean | null;
  /** Who voted and how (-1 or 1). */
  votes: { userId: string; value: number }[];
  planCount: number;
  commentCount: number;
  tags: string[];
}

export interface ShownOutcome {
  because: string;
  basis: string;
  /** "model" or "rules"; "rules" for suggestions shown before the learned ranking existed. */
  ranker: string;
  position: number;
  shownAt: string;
  vote: number | null;
  votedAt: string | null;
  planned: boolean;
}

/** One activity of the trip somebody voted on or planned: what the learned ranking trains on. */
export interface TripSignal {
  id: string;
  cityCode?: string | null;
  catalogue: boolean;
  category: string | null;
  rank: number | null;
  tags: string[];
  votes: { userId: string; value: number; at: string | null }[];
  planCount: number;
}

export type SwipeDir = "yes" | "no" | "must" | "skip";

/** A member's must do or skip (yes and no are votes). */
export interface SwipeMark {
  userId: string;
  activityId: string;
  dir: "must" | "skip";
}

/** One card the swipe deck may show a member: not voted on by them, with the others' net votes. */
export interface DeckCandidate {
  id: string;
  title: string;
  cityCode: string;
  catalogue: boolean;
  category: string | null;
  rank: number | null;
  score: number | null;
  tags: string[];
  votes: number;
}

export interface SwipeEvent {
  tripId: string;
  userId: string;
  activityId: string;
  dir: string;
  at: string;
  position: number | null;
  source: string | null;
  ranker: string | null;
  score: number | null;
}

export interface SwipeOutcome {
  dir: string;
  position: number | null;
  source: string;
  ranker: string;
}

export interface TagWeight {
  tag: string;
  weight: number;
}

type ActivityRow = {
  id: string;
  title: string;
  catalogue: unknown;
  listed: unknown;
  category: string | null;
  rank: unknown;
  score: unknown;
  bestTime: string | null;
  indoor: unknown;
  votes: { userId: string | null; value: unknown }[] | null;
  planCount: unknown;
  commentCount: unknown;
  tags: string[] | null;
};

export function recommendRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };

  return {
    /** Remember which suggestions a member was shown at a stop (the first showing keeps its position and time). */
    async recordShown(input: { tripId: string; stopId: string; userId: string; basis: string; ranker: string; rows: { activityId: string; position: number; because: string }[]; now: string }) {
      if (!input.rows.length) return;
      await db.query(q("recommend/shown-add"), input);
    },

    /** Remember a member's swipe (the latest direction per activity wins). */
    async recordSwipe(input: { userId: string; activityId: string; dir: SwipeDir; position: number | null; source: string | null; ranker: string | null; score: number | null; now: string }) {
      await db.query(q("recommend/swipe-set"), input);
    },

    /** Forget a member's swipe on an activity (undo). */
    async removeSwipe(userId: string, activityId: string) {
      await db.query(q("recommend/swipe-delete"), { userId, activityId });
    },

    /** Every activity of the trip someone voted on or planned, with each vote and its time. */
    async tripSignals(tripId: string): Promise<TripSignal[]> {
      type Row = { id: string; cityCode?: string | null; catalogue: unknown; category: string | null; rank: unknown; tags: string[] | null; votes: { userId: string | null; value: unknown; at: unknown }[] | null; planCount: unknown };
      const rows = await db.query<Row>(q("recommend/trip-signals"), { tripId }, read);
      return rows.map((r) => ({
        id: r.id,
        cityCode: r.cityCode ?? null,
        catalogue: r.catalogue === true,
        category: r.category ?? null,
        rank: optNum(r.rank),
        tags: [...(r.tags ?? [])],
        votes: (r.votes ?? [])
          .filter((v) => v && v.userId != null && v.value != null && num(v.value) !== 0)
          .map((v) => ({ userId: String(v.userId), value: Math.sign(num(v.value)), at: v.at == null ? null : String(v.at) })),
        planCount: num(r.planCount),
      }));
    },

    /** The trip's must dos and skips. */
    async tripSwipes(tripId: string): Promise<SwipeMark[]> {
      const rows = await db.query<{ userId: string; activityId: string; dir: string }>(q("recommend/trip-swipes"), { tripId }, read);
      return rows.filter((r) => r.dir === "must" || r.dir === "skip").map((r) => ({ userId: String(r.userId), activityId: String(r.activityId), dir: r.dir as "must" | "skip" }));
    },

    /** The cards the deck may show a member: visible, listed, not voted on by them; in one city or the whole trip. */
    async deckCandidates(tripId: string, userId: string, cityCode: string | null): Promise<DeckCandidate[]> {
      type Row = { id: string; title: string; cityCode: string; catalogue: unknown; category: string | null; rank: unknown; score: unknown; tags: string[] | null; votes: unknown };
      const rows = await db.query<Row>(q("recommend/deck-candidates"), { tripId, userId, cityCode }, read);
      return rows.map((r) => ({
        id: r.id,
        title: r.title,
        cityCode: r.cityCode,
        catalogue: r.catalogue === true,
        category: r.category ?? null,
        rank: optNum(r.rank),
        score: optNum(r.score),
        tags: [...(r.tags ?? [])],
        votes: num(r.votes),
      }));
    },

    /** Every visible, listed activity of every trip (or one), by trip: what the photo-embedding job covers. */
    async photoTargets(tripId: string | null = null): Promise<{ tripId: string; activityIds: string[] }[]> {
      const rows = await db.query<{ tripId: string; activityIds: string[] | null }>(q("recommend/photo-targets"), { tripId }, read);
      return rows.map((r) => ({ tripId: String(r.tripId), activityIds: [...(r.activityIds ?? [])].map(String) }));
    },

    /** Every swipe since `since` with its trip, member and time: the BigQuery export's swipes table. */
    async swipeEvents(since: string): Promise<SwipeEvent[]> {
      type Row = { tripId: unknown; userId: unknown; activityId: unknown; dir: unknown; at: unknown; position: unknown; source: unknown; ranker: unknown; score: unknown };
      const rows = await db.query<Row>(q("recommend/swipe-events"), { since }, read);
      return rows.map((r) => ({
        tripId: String(r.tripId),
        userId: String(r.userId),
        activityId: String(r.activityId),
        dir: String(r.dir ?? "skip"),
        at: String(r.at),
        position: optNum(r.position),
        source: r.source == null ? null : String(r.source),
        ranker: r.ranker == null ? null : String(r.ranker),
        score: optNum(r.score),
      }));
    },

    /** Every swipe since `since`, for the Data page: direction, position, why the card was there, which ranker. */
    async swipeOutcomes(since: string): Promise<SwipeOutcome[]> {
      const rows = await db.query<{ dir: unknown; position: unknown; source: unknown; ranker: unknown }>(q("recommend/swipe-outcomes"), { since }, read);
      return rows.map((r) => ({
        dir: String(r.dir ?? "skip"),
        position: optNum(r.position),
        source: String(r.source ?? "unknown"),
        ranker: String(r.ranker ?? "unknown"),
      }));
    },

    /** Each shown suggestion since `since`, with the member's vote on it and whether it's planned at that stop. */
    async onlineOutcomes(since: string): Promise<ShownOutcome[]> {
      const rows = await db.query<ShownOutcome>(q("recommend/online-outcomes"), { since }, read);
      return rows.map((r) => ({
        because: String(r.because ?? "rank"),
        basis: String(r.basis ?? "catalogue_rank"),
        ranker: String(r.ranker ?? "rules"),
        position: num(r.position),
        shownAt: String(r.shownAt),
        vote: r.vote == null ? null : num(r.vote),
        votedAt: r.votedAt == null ? null : String(r.votedAt),
        planned: r.planned === true,
      }));
    },

    /** The stop's trip and city, or null when there is no such stop. */
    async stop(stopId: string): Promise<StopCity | null> {
      const [row] = await db.query<StopCity>(q("recommend/stop"), { stopId }, read);
      return row ? { tripId: row.tripId, routeId: row.routeId, cityCode: row.cityCode, cityName: row.cityName } : null;
    },

    /** Every visible activity of the trip in a city with its votes, plans and comments. */
    async cityActivities(tripId: string, cityCode: string): Promise<CityActivity[]> {
      const rows = await db.query<ActivityRow>(q("recommend/city-activities"), { tripId, cityCode }, read);
      return rows.map((r) => ({
        id: r.id,
        title: r.title,
        catalogue: r.catalogue === true,
        listed: r.listed !== false,
        category: r.category ?? null,
        rank: optNum(r.rank),
        score: optNum(r.score),
        bestTime: r.bestTime ?? null,
        indoor: typeof r.indoor === "boolean" ? r.indoor : null,
        votes: (r.votes ?? [])
          .filter((v) => v && v.userId != null && v.value != null)
          .map((v) => ({ userId: String(v.userId), value: Math.sign(num(v.value)) })),
        planCount: num(r.planCount),
        commentCount: num(r.commentCount),
        tags: [...(r.tags ?? [])],
      }));
    },

    /** The colour tags the group liked in the trip's other cities (net votes, plus one for each planned place with the tag). */
    async tagPreferences(tripId: string, cityCode: string): Promise<TagWeight[]> {
      const [votes, plans] = await Promise.all([
        db.query<{ tag: string; weight: unknown }>(q("recommend/tag-votes"), { tripId, cityCode }, read),
        db.query<{ tag: string; places: unknown }>(q("recommend/tag-plans"), { tripId, cityCode }, read),
      ]);
      const totals = new Map<string, number>();
      for (const v of votes) totals.set(v.tag, (totals.get(v.tag) ?? 0) + num(v.weight));
      for (const p of plans) totals.set(p.tag, (totals.get(p.tag) ?? 0) + num(p.places));
      return [...totals].map(([tag, weight]) => ({ tag, weight })).sort((a, b) => b.weight - a.weight || a.tag.localeCompare(b.tag));
    },
  };
}

export type RecommendRepository = ReturnType<typeof recommendRepository>;
