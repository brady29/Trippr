import type { GenerateContentParameters, GenerateContentResponse, GenerateContentResponseUsageMetadata, GoogleGenAI } from "@google/genai";
import type { Gemini } from "./client";

/** One Gemini call's tokens. Input is the prompt plus tool results fed back; output is the answer plus thinking. */
export interface MeteredUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export function tokensOf(meta: GenerateContentResponseUsageMetadata | undefined | null): MeteredUsage {
  return {
    inputTokens: (meta?.promptTokenCount ?? 0) + (meta?.toolUsePromptTokenCount ?? 0),
    outputTokens: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0),
    cachedTokens: meta?.cachedContentTokenCount ?? 0,
  };
}

/**
 * The same Gemini, with every generateContent and generateContentStream call reported to `record` once it ends: the
 * model and its tokens. The AI budget (services/ai-budget.ts) counts them; everything else passes straight through.
 */
export function meterGemini(gemini: Gemini, record: (model: string, usage: MeteredUsage) => Promise<void>): Gemini {
  const models = gemini.client.models;
  const wrapped: Record<string, unknown> = {
    async generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse> {
      const response = await models.generateContent(params);
      await record(params.model, tokensOf(response.usageMetadata));
      return response;
    },
    async generateContentStream(params: GenerateContentParameters): Promise<AsyncGenerator<GenerateContentResponse>> {
      const stream = await models.generateContentStream(params);
      return (async function* () {
        let meta: GenerateContentResponseUsageMetadata | undefined;
        try {
          for await (const chunk of stream) {
            // Each chunk carries the totals so far; the last one has the whole call.
            if (chunk.usageMetadata) meta = chunk.usageMetadata;
            yield chunk;
          }
        } finally {
          await record(params.model, tokensOf(meta));
        }
      })();
    },
  };
  const bound = <T extends object>(target: T, prop: string | symbol) => {
    const value = Reflect.get(target, prop, target) as unknown;
    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
  };
  const modelsProxy = new Proxy(models, { get: (target, prop) => (typeof prop === "string" && prop in wrapped ? wrapped[prop] : bound(target, prop)) });
  const client = new Proxy(gemini.client, { get: (target, prop) => (prop === "models" ? modelsProxy : bound(target, prop)) }) as GoogleGenAI;
  return { ...gemini, client };
}
