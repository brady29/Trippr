/** Gemini behind the Model: the only code that talks to @google/genai. */
export { createGeminiAdapter, type GeminiAdapterOptions } from "./adapter";
export { createGemini, geminiConfigured, geminiProject, type Gemini } from "./client";
export { meterGemini, tokensOf, type MeteredUsage } from "./meter";
