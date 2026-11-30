import type { DeckParams, DeckResponse, ModelSummary, Suggestion, SuggestionNotice, SuggestionsParams, SuggestionsResponse, SwipeBody } from "@trippr/contracts";
import type { FastifyBaseLogger } from "fastify";
import type { Repositories } from "../../repositories";
import type { Search } from "../search/service";
import { suggestForCity, type Suggested } from "./core";
import { orderDeck } from "./deck";
import { createLearner, rankerFor, type Learner, type RankerMode, type TripModel } from "./learn";
import { features, predict } from "./model";

export interface RecommendDeps {
  repos: Repositories;
  /** Where the stored place vectors come from (the search service's in-memory matrix). */
  search: Pick<Search, "vectorMatrix">;
  log: Pick<FastifyBaseLogger, "warn" | "info">;
  /** model (default), rules, or ab: half the members each. */
  ranker?: RankerMode;
  learner?: Learner;
}

const summary = (t: TripModel): ModelSummary => ({ fitted: t.model.fitted, examples: t.model.examples, members: t.model.members });

/**
 * The group's chance of liking a place: half the member asking, half the average of the other members who have said
 * anything on this trip (all of it the asker's when nobody else has).
 */
export function groupChance(trip: Pick<TripModel, "model" | "index">, userId: string, placeId: string): number {
  const mine = predict(trip.model, features(trip.index, userId, placeId));
  const others = [...trip.index.members.keys()].filter((id) => id !== userId);
  if (!others.length) return mine;
  const rest = others.reduce((sum, id) => sum + predict(trip.model, features(trip.index, id, placeId)), 0) / others.length;
  return 0.5 * mine + 0.5 * rest;
}

export type Recommend = ReturnType<typeof createRecommend>;

/** What the panel says when it is not working from the group's taste. Plain words, and true. */
export function noticeFor(
  result: Pick<Suggested, "basis" | "likedTags" | "liked" | "candidates">,
  context: { cityName: string; vectors: boolean },
): SuggestionNotice | null {
  const { cityName } = context;
  if (result.candidates === 0) {
    return {
      code: "none_left",
      message: `Nothing left to suggest in ${cityName}: every catalogue place there is planned, voted on or filtered out.`,
    };
  }
  if (result.basis === "group_taste") return null;
  if (!context.vectors) {
    return {
      code: "no_vectors",
      message: "Place vectors are not loaded on this server, so similarity was not used. These follow the city's ranking and the tags your group likes.",
    };
  }
  if (result.liked > 0) {
    return {
      code: "no_taste",
      message: `The places your group liked in ${cityName} have no place vectors yet, so similarity was not used. These follow the city's ranking and the tags your group likes.`,
    };
  }
  const elsewhere = result.likedTags.length ? ` leaning toward what your group liked elsewhere (${result.likedTags.join(", ")})` : "";
  return {
    code: "cold_start",
    message: `Nobody has voted on, planned or commented on places in ${cityName} yet, so these are the city's top-ranked places${elsewhere}. Vote on a few and they will follow your taste.`,
  };
}

/**
 * Suggestions for one stop from the group's own signals and the stored place vectors. Free and fast by design: the vectors
 * are already in memory (shared with search), nothing is embedded and no model is called, so it needs no allowance, works
 * for the demo account and does not depend on the hosted embedder.
 */
export function createRecommend(deps: RecommendDeps) {
  const { repos, search, log } = deps;
  const mode = deps.ranker ?? "model";
  const learner = deps.learner ?? createLearner({ repos, search, log });

  async function run(userId: string, stopId: string, params: SuggestionsParams, options: { record?: boolean } = {}): Promise<SuggestionsResponse | null> {
    const stop = await repos.recommend.stop(stopId);
    if (!stop) return null;
    const [rows, otherTags, matrix] = await Promise.all([
      repos.recommend.cityActivities(stop.tripId, stop.cityCode),
      repos.recommend.tagPreferences(stop.tripId, stop.cityCode),
      search.vectorMatrix(),
    ]);
    const ranker = rankerFor(userId, mode);
    const trip = ranker === "model" ? await learner.forTrip(stop.tripId, rows) : null;
    const result = suggestForCity({
      cityName: stop.cityName,
      rows,
      otherTags,
      vectorOf: (id) => (matrix ? matrix.unitVector(id) : null),
      userId,
      limit: params.limit,
      bestTime: params.bestTime,
      indoor: params.indoor,
      relevanceOf: trip ? (id) => groupChance(trip, userId, id) : undefined,
    });

    const cards = result.picks.length ? await repos.activities.list(stop.tripId, userId, { ids: result.picks.map((p) => p.row.id) }) : [];
    const byId = new Map(cards.map((a) => [a.id, a]));
    const suggestions: Suggestion[] = [];
    for (const pick of result.picks) {
      const activity = byId.get(pick.row.id);
      if (!activity) {
        log.warn({ activityId: pick.row.id }, "a suggested place could not be read");
        continue;
      }
      const anchor = pick.reason.anchor;
      suggestions.push({
        activity,
        reason: pick.reason.text,
        because: pick.reason.because,
        anchor: anchor
          ? { activityId: anchor.id, title: anchor.title, voters: anchor.voters, planned: anchor.planned, votedByYou: anchor.votedBy.includes(userId) }
          : null,
        closeness: pick.reason.closeness,
      });
    }
    // Remember what was shown, to measure how suggestions do with real groups. Never holds up the answer.
    if (options.record && suggestions.length) {
      repos.recommend
        .recordShown({
          tripId: stop.tripId,
          stopId,
          userId,
          basis: result.basis,
          ranker,
          rows: suggestions.map((s, i) => ({ activityId: s.activity.id, position: i + 1, because: s.because })),
          now: new Date().toISOString(),
        })
        .catch((error: unknown) => log.warn({ err: String(error) }, "could not record shown suggestions"));
    }
    return {
      stopId,
      cityCode: stop.cityCode,
      cityName: stop.cityName,
      basis: result.basis,
      notice: noticeFor(result, { cityName: stop.cityName, vectors: matrix !== null }),
      signals: { liked: result.liked, disliked: result.disliked, members: result.members },
      likedTags: result.likedTags,
      suggestions,
      ranker,
      model: trip ? summary(trip) : null,
    };
  }

  /** The next swipe cards for one member: the trip's (or one city's) ideas they have not voted on, best first. */
  async function deck(userId: string, tripId: string, params: DeckParams): Promise<DeckResponse> {
    const candidates = await repos.recommend.deckCandidates(tripId, userId, params.city ?? null);
    const ranker = rankerFor(userId, mode);
    const trip = ranker === "model" && candidates.length ? await learner.forTrip(tripId, candidates) : null;
    const skipped = new Set((trip?.swipes ?? []).filter((s) => s.dir === "skip" && s.userId === userId).map((s) => s.activityId));
    const picks = orderDeck({ candidates, userId, ranker, model: trip?.model, index: trip?.index, skipped, limit: params.limit });
    const cards = picks.length ? await repos.activities.list(tripId, userId, { ids: picks.map((p) => p.id) }) : [];
    const byId = new Map(cards.map((a) => [a.id, a]));
    return {
      ranker,
      model: trip ? summary(trip) : null,
      cards: picks.flatMap((p) => {
        const activity = byId.get(p.id);
        return activity ? [{ activity, position: p.position, source: p.source, score: p.score }] : [];
      }),
    };
  }

  /** Remember a swipe (or forget it, on undo), to train on and to measure the deck with. */
  async function swipe(userId: string, activityId: string, body: SwipeBody | null) {
    if (!body) return repos.recommend.removeSwipe(userId, activityId);
    await repos.recommend.recordSwipe({
      userId,
      activityId,
      dir: body.dir,
      position: body.position ?? null,
      source: body.source ?? null,
      ranker: body.ranker ?? null,
      score: body.score ?? null,
      now: new Date().toISOString(),
    });
  }

  return { run, deck, swipe };
}
