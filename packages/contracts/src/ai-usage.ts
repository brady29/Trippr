/** One AI feature's answers over the last week, for the Data page's "AI in use". Counts and averages only. */
export interface AiFeatureUsage {
  /** The Model purpose: assistant, planner, inbox, lookup, seed, camera, guide or taste. */
  feature: string;
  answers: number;
  failed: number;
  /** Answers that came back, as a share of all; null with none. */
  successRate: number | null;
  /** Mean estimated cost of one answer in US dollars (every model call it took); null with none. */
  avgCostUsd: number | null;
  avgInputTokens: number | null;
  avgOutputTokens: number | null;
}

export interface AiUsageMetrics {
  days: number;
  /** Which provider the Model runs on now: "gemini", "anthropic", or null with AI off. */
  provider: "gemini" | "anthropic" | null;
  features: AiFeatureUsage[];
}
