import type { DataSourcesResponse, OnlineRecommendationMetrics } from "@trippr/contracts";
import { onlineMetrics } from "../services/recommend/online";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";

/** Said on the Data page next to the sources; the per-source attribution comes from the source registry. */
const NOTES = [
  "Every place keeps the id and licence of each source record it was built from.",
  "Nothing is scraped: places come from open datasets and official downloads.",
  "Places from OpenStreetMap, when loaded, are ODbL-licensed: the data stays traceable to its source records here, and Trippr does not publish the catalogue as a dataset.",
  "Text from Wikivoyage is CC BY-SA 4.0 and keeps its attribution; AI-written summaries are marked as such.",
];

export function dataRoutes(app: FastifyInstance, ctx: AppContext) {
  /**
   * The Data page's read model: sources with licences and attribution, counts, freshness and the latest quality
   * results. Public (no sign-in): it holds no trip data, and it carries the attribution the licences require.
   */
  app.get("/data/sources", async (): Promise<DataSourcesResponse> => {
    return { ...(await ctx.repos.data.sources()), notes: NOTES };
  });

  /**
   * Recommendations in use, for the Data page: of the suggestions members were shown in the last 180 days, how many
   * they voted up or planned, and how the swipe deck does (the share of yes by ranker, by why a card was there and by
   * position). Counts only, across every trip; public like the rest of the page.
   */
  app.get("/data/recommendations", async (): Promise<OnlineRecommendationMetrics> => {
    const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
    const [shown, swipes] = await Promise.all([ctx.repos.recommend.onlineOutcomes(since), ctx.repos.recommend.swipeOutcomes(since)]);
    return onlineMetrics(shown, since.slice(0, 10), swipes);
  });
}
