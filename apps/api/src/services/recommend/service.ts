import type { Suggestion, SuggestionNotice, SuggestionsParams, SuggestionsResponse } from "@gadaboo/contracts";
import type { FastifyBaseLogger } from "fastify";
import type { Repositories } from "../../repositories";
import type { Search } from "../search/service";
import { suggestForCity, type QuizTaste, type Suggested } from "./core";

export interface RecommendDeps {
  repos: Repositories;
  /** Where the stored place vectors come from (the search service's in-memory matrix). */
  search: Pick<Search, "vectorMatrix">;
  log: Pick<FastifyBaseLogger, "warn">;
  /** The trip members' taste quizzes (spec feature 6); none when not given. */
  quiz?: (tripId: string) => Promise<QuizTaste[]>;
}

export type Recommend = ReturnType<typeof createRecommend>;

/** What the panel says when it is not working from the group's taste. Plain words, and true. */
export function noticeFor(
  result: Pick<Suggested, "basis" | "likedTags" | "liked" | "candidates"> & Partial<Pick<Suggested, "known" | "unfiltered">>,
  context: { cityName: string; vectors: boolean },
): SuggestionNotice | null {
  const { cityName } = context;
  if (result.candidates === 0) {
    // Three different empty lists, and they used to share one sentence about a "catalogue" the reader never saw.
    if (result.known === 0) {
      return {
        code: "no_places",
        message: `Gadaboo has no list of places for ${cityName} yet, so there is nothing to suggest. Add your own ideas below.`,
      };
    }
    if ((result.unfiltered ?? 0) > 0) {
      return { code: "none_left", message: `Nothing in ${cityName} fits those two filters. Try "Any time" or "In or out".` };
    }
    return {
      code: "none_left",
      message: `Nothing left to suggest in ${cityName}: your group has already planned, voted on or talked about every place Gadaboo knows there.`,
    };
  }
  if (result.basis === "group_taste") return null;
  if (!context.vectors) {
    return {
      code: "no_vectors",
      message: `These are ${cityName}'s best-known places, leaning toward the kinds of thing your group likes. Matching them to the places you liked isn't available right now.`,
    };
  }
  if (result.liked > 0) {
    return {
      code: "no_taste",
      message: `Gadaboo can't yet compare the places your group liked in ${cityName} with the rest, so these are the city's best-known places and the kinds of thing your group likes.`,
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

  async function run(userId: string, stopId: string, params: SuggestionsParams, options: { record?: boolean } = {}): Promise<SuggestionsResponse | null> {
    const stop = await repos.recommend.stop(stopId);
    if (!stop) return null;
    const [rows, otherTags, matrix, quiz] = await Promise.all([
      repos.recommend.cityActivities(stop.tripId, stop.cityCode),
      repos.recommend.tagPreferences(stop.tripId, stop.cityCode),
      search.vectorMatrix(),
      // The quiz only adds to the suggestions; if it can't be read they work as before.
      deps.quiz
        ? deps.quiz(stop.tripId).catch((error: unknown) => {
            log.warn({ err: String(error) }, "could not read the members' taste quizzes");
            return [];
          })
        : [],
    ]);
    const result = suggestForCity({
      cityName: stop.cityName,
      rows,
      otherTags,
      vectorOf: (id) => (matrix ? matrix.unitVector(id) : null),
      userId,
      quiz,
      limit: params.limit,
      bestTime: params.bestTime,
      indoor: params.indoor,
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
    };
  }

  return { run };
}
