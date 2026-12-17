import type { AiUsageMetrics, DataSourcesResponse, MediaCoverage, OnlineRecommendationMetrics } from "@gadaboo/contracts";
import { onlineMetrics } from "../services/recommend/online";
import { chooseProvider } from "../ai/provider";
import type { Purpose } from "../ai/model";
import type { AnswerStats } from "../services/ai-budget";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";

/** Said on the Data page next to the sources; the per-source attribution comes from the source registry. */
const NOTES = [
  "Every place keeps the id and licence of each source record it was built from.",
  "Nothing is scraped: places come from open datasets and official downloads.",
  "Places from OpenStreetMap, when loaded, are ODbL-licensed: the data stays traceable to its source records here, and Gadaboo does not publish the catalogue as a dataset.",
  "Text from Wikivoyage is CC BY-SA 4.0 and keeps its attribution; AI-written summaries are marked as such.",
  "The usual weather shown on a route's stops is an average of 2016 to 2025 daily records from Open-Meteo (ERA5 reanalysis), CC BY 4.0.",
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
   * Photos and clips on idea cards, for the Data page: of the ideas looked up so far, how many have any. Counts only,
   * across every trip; public like the rest of the page.
   */
  app.get("/data/media", async (): Promise<MediaCoverage> => ctx.repos.media.coverage());

  /**
   * Recommendations in use, for the Data page: of the suggestions members were shown in the last 180 days, how many
   * they voted up or planned. Counts only, across every trip; public like the rest of the page.
   */
  app.get("/data/recommendations", async (): Promise<OnlineRecommendationMetrics> => {
    const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
    return onlineMetrics(await ctx.repos.recommend.onlineOutcomes(since), since.slice(0, 10));
  });

  /**
   * AI in use, for the Data page: each feature's answers over the last week, the share that came back, and what one
   * answer costs and uses on average. Counts and averages only (no prompts, no people, no daily spend). Kept for a
   * few minutes: it is many small counter reads.
   */
  let cached: { at: number; value: AiUsageMetrics } | null = null;
  app.get("/data/ai", async (): Promise<AiUsageMetrics> => {
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value;
    const stats = await ctx.ai.answers(FEATURES, DAYS);
    const value: AiUsageMetrics = { days: DAYS, provider: chooseProvider(ctx.config), features: stats.filter((s) => s.answers > 0).map(featureUsage) };
    cached = { at: Date.now(), value };
    return value;
  });
}

const DAYS = 7;
const FEATURES: readonly Purpose[] = ["assistant", "planner", "inbox", "lookup", "seed", "camera", "guide", "taste"];

const per = (total: number, n: number, digits: number) => (n ? Math.round((total / n) * 10 ** digits) / 10 ** digits : null);

export function featureUsage(s: AnswerStats) {
  return {
    feature: s.purpose,
    answers: s.answers,
    failed: s.failed,
    successRate: per(s.answers - s.failed, s.answers, 3),
    avgCostUsd: per(s.costMicros / 1_000_000, s.answers, 6),
    avgInputTokens: per(s.inputTokens, s.answers, 0),
    avgOutputTokens: per(s.outputTokens, s.answers, 0),
  };
}
