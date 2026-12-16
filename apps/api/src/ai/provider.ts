import type { Config } from "../config";
import { geminiConfigured } from "./gemini";

export type Provider = "gemini" | "anthropic";

type ProviderConfig = Pick<Config, "AI_PROVIDER" | "ANTHROPIC_API_KEY" | "VERTEX_PROJECT_ID" | "GOOGLE_CLOUD_PROJECT" | "VERTEX_REGION" | "GEMINI_API_KEY">;

/**
 * The AI provider behind the Model, or null when none is set up. AI_PROVIDER picks one; unset, it is Gemini when
 * Gemini is set up and otherwise Claude when ANTHROPIC_API_KEY is set.
 */
export function chooseProvider(config: ProviderConfig): Provider | null {
  if (config.AI_PROVIDER === "anthropic") return "anthropic";
  if (config.AI_PROVIDER === "gemini") return geminiConfigured(config) ? "gemini" : null;
  if (geminiConfigured(config)) return "gemini";
  return config.ANTHROPIC_API_KEY ? "anthropic" : null;
}
